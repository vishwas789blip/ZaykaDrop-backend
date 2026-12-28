import axios from "axios";
import tryCatch from "../middleware/tryCatch.js";
import { AuthenticatedRequest } from "../middleware/isAuth.js";
import { publishEvent } from "../config/order.publisher.js";
import { findAddressByIdAndUser } from "../models/address.js";
import { findRestaurantById } from "../models/Restaurant.js";
import {
  assignRiderAtomic,
  computeRiderAmount,
  createOrderFromCartAtomic,
  findConfirmedOrdersByUser,
  findCurrentOrdersForRider,
  findOrderById,
  findOrdersByRestaurant,
  findRiderOrderHistory,
  markOrderPaidAtomic,
  OrderStatus,
  PaymentMethod,
  updateOrderStatusForRiderAtomic,
  updateOrderStatusTransition,
} from "../models/order.js";

const http = axios.create({ timeout: 5000 });

const ALLOWED_PAYMENT_METHODS: PaymentMethod[] = ["COD", "Razorpay", "Stripe"];
const ALLOWED_ORDER_STATUSES: ReadonlyArray<OrderStatus> = [
  "placed",
  "accepted",
  "preparing",
  "ready_for_rider",
  "rider_assigned",
  "picked_up",
  "delivered",
  "cancelled",
];

const SELLER_TRANSITIONS: Record<string, OrderStatus> = {
  accepted: "placed",
  preparing: "accepted",
  ready_for_rider: "preparing",
};

const emitRealtime = (event: string, room: string, payload: unknown) =>
  http.post(
    `${process.env.REALTIME_SERVICE}/api/v1/internal/emit`,
    { event, room, payload },
    { headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" } }
  );

// POST /new
export const createOrder = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Please login" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { addressId, paymentMethod } = req.body;

  if (typeof addressId !== "string" || !addressId.trim()) {
    return res.status(400).json({ message: "Valid addressId is required" });
  }

  if (typeof paymentMethod !== "string" || !ALLOWED_PAYMENT_METHODS.includes(paymentMethod as PaymentMethod)) {
    return res.status(400).json({ message: "Valid payment method is required" });
  }

  const address = await findAddressByIdAndUser(addressId, user._id.toString());
  if (!address) {
    return res.status(404).json({ message: "Address not found" });
  }

  const result = await createOrderFromCartAtomic({
    userId: user._id.toString(),
    addressId: address._id,
    deliveryAddress: {
      formattedAddress: address.formattedAddress,
      mobile: address.phone,
      latitude: address.location.coordinates[1],
      longitude: address.location.coordinates[0],
    },
    paymentMethod: paymentMethod as PaymentMethod,
  });

  if (result.status === "empty_cart") {
    return res.status(400).json({ message: "Cart is empty" });
  }
  if (result.status === "multi_restaurant") {
    return res.status(400).json({ message: "Cart contains items from multiple restaurants" });
  }
  if (result.status === "restaurant_not_found") {
    return res.status(404).json({ message: "Restaurant not found" });
  }
  if (result.status === "restaurant_unverified") {
    return res.status(400).json({ message: "Restaurant is not verified yet" });
  }
  if (result.status === "restaurant_closed") {
    return res.status(400).json({ message: "Sorry, restaurant is closed" });
  }
  if (result.status === "item_unavailable") {
    return res.status(400).json({ message: `"${result.itemName}" is currently unavailable` });
  }

  const order = result.order;

  // Notify restaurant immediately only for confirmed COD orders;
  // online orders emit order:new after payment succeeds in markOrderPaid.
  if (order.paymentMethod === "COD") {
    try {
      await emitRealtime("order:new", `restaurant:${order.restaurantId}`, order);
    } catch (error) {
      console.error("Failed to emit realtime new order event:", error);
    }
  }

  return res.status(201).json({
    message: "Order placed successfully!",
    orderId: order._id,
    amount: order.totalAmount,
  });
});

// FETCH FOR PAYMENT (internal)
export const fetchOrderForPayment = tryCatch(async (req, res) => {
  const id = req.params.id as string;
  if (!id) {
    return res.status(400).json({ message: "Order ID required" });
  }

  const order = await findOrderById(id);
  if (!order) {
    return res.status(404).json({ message: "Order not found" });
  }
  if (order.paymentStatus === "paid") {
    return res.status(400).json({ message: "Order already paid" });
  }

  return res.status(200).json({
    orderId: order._id,
    totalAmount: order.totalAmount,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    status: order.status,
  });
});

export const fetchRestaurantOrders = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const restaurantId = req.params.restaurantId as string;
    if (!restaurantId) {
      return res.status(400).json({ message: "Restaurant id is required" });
    }

    const restaurant = await findRestaurantById(restaurantId);
    if (!restaurant) {
      return res.status(404).json({ message: "Restaurant not found" });
    }

    if (restaurant.ownerId.toString() !== user._id.toString()) {
      return res.status(403).json({ message: "Forbidden" });
    }

    const { status, limit: limitParam } = req.query;
    const parsedLimit = limitParam ? Number(limitParam) : 0;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.floor(parsedLimit), 100)
        : 0;

    let statuses: string[] | undefined;
    if (status && typeof status === "string") {
      statuses = status
        .split(",")
        .map((s) => s.trim())
        .filter((s) => ALLOWED_ORDER_STATUSES.includes(s as OrderStatus));
      if (statuses.length === 0) {
        return res.status(400).json({ message: "Invalid status filter" });
      }
    }

    const orders = await findOrdersByRestaurant(restaurantId, statuses, limit);

    return res.json({
      success: true,
      count: orders.length,
      orders,
    });
  }
);

export const updateOrderStatus = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const orderId = req.params.orderId as string;
    if (!req.body || typeof req.body !== "object") {
      return res.status(400).json({ message: "Request body is required" });
    }
    const { status } = req.body;

    const expectedCurrent =
      typeof status === "string" ? SELLER_TRANSITIONS[status] : undefined;
    if (!expectedCurrent) {
      return res.status(400).json({ message: "Invalid order status" });
    }

    const order = await findOrderById(orderId);
    if (!order) {
      return res.status(404).json({ message: "Order not found" });
    }

    if (order.paymentMethod !== "COD" && order.paymentStatus !== "paid") {
      return res.status(400).json({ message: "Order is not paid yet" });
    }

    const restaurant = await findRestaurantById(order.restaurantId);
    if (!restaurant) {
      return res.status(404).json({ message: "Restaurant not found" });
    }

    if (restaurant.ownerId.toString() !== user._id.toString()) {
      return res
        .status(403)
        .json({ message: "You are not allowed to update this order" });
    }

    const updatedOrder = await updateOrderStatusTransition(
      order._id,
      expectedCurrent,
      status as OrderStatus
    );
    if (!updatedOrder) {
      return res.status(409).json({
        message: `Cannot transition order from '${order.status}' to '${status}'`,
      });
    }

    try {
      await emitRealtime("order_status_updated", `user:${updatedOrder.userId}`, {
        orderId: updatedOrder._id,
        status: updatedOrder.status,
      });
    } catch (error) {
      console.error("Failed to emit realtime order status update:", error);
    }

    if (status === "ready_for_rider") {
      try {
        publishEvent(
          process.env.ORDER_READY_QUEUE || "order_ready_queue",
          "order_ready_for_rider",
          {
            orderId: updatedOrder._id,
            restaurantId: updatedOrder.restaurantId,
            restaurantName: restaurant.name,
            location: {
              type: restaurant.autoLocation.type,
              coordinates: restaurant.autoLocation.coordinates,
            },
            pickupAddress:
              updatedOrder.pickupAddress?.formattedAddress ||
              restaurant.autoLocation.formattedAddress,
            dropAddress: updatedOrder.deliveryAddress?.formattedAddress,
            distance: updatedOrder.distance,
            riderAmount: computeRiderAmount(updatedOrder.distance, updatedOrder.riderAmount),
          }
        );
      } catch (error) {
        console.error("Failed to publish order_ready_for_rider event:", error);
      }
    }

    return res.status(200).json({ message: "Order status updated", order: updatedOrder });
  }
);

export const getMyOrders = tryCatch(async (req: AuthenticatedRequest, res) => {
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const orders = await findConfirmedOrdersByUser(req.user._id.toString());
  return res.json({ orders });
});

export const fetchSingleOrder = tryCatch(async (req: AuthenticatedRequest, res) => {
  if (!req.user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const order = await findOrderById(req.params.id as string);
  if (!order) {
    return res.status(404).json({ message: "Order not found" });
  }

  if (order.userId.toString() !== req.user._id.toString()) {
    return res.status(403).json({ message: "Forbidden" });
  }

  return res.json({ order });
});

export const assignRiderToOrder = tryCatch(async (req, res) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { orderId, riderId, riderPhone, ridername, riderLocation } = req.body;

  if (typeof orderId !== "string" || !orderId || typeof riderId !== "string" || !riderId) {
    return res.status(400).json({ message: "orderId and riderId are required" });
  }

  let validatedLocation: { latitude: number; longitude: number } | undefined;
  if (riderLocation && typeof riderLocation === "object") {
    const lat = Number(riderLocation.latitude);
    const lng = Number(riderLocation.longitude);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
    ) {
      validatedLocation = { latitude: lat, longitude: lng };
    }
  }

  const orderUpdate = await assignRiderAtomic({
    orderId,
    riderId,
    riderPhone,
    riderName: typeof ridername === "string" ? ridername : null,
    riderLocation: validatedLocation,
  });

  if (!orderUpdate) {
    return res.status(409).json({
      message: "Order is already assigned to another rider or is not ready",
    });
  }

  const customerPayload = {
    orderId: orderUpdate._id,
    status: "rider_assigned",
    riderId: orderUpdate.riderId,
    riderName: orderUpdate.riderName,
    riderPhone: orderUpdate.riderPhone,
    riderLocation: orderUpdate.riderLocation,
    order: orderUpdate,
  };

  const restaurantPayload = {
    orderId: orderUpdate._id,
    status: "rider_assigned",
    riderId: orderUpdate.riderId,
    riderName: orderUpdate.riderName,
    riderPhone: orderUpdate.riderPhone,
    order: orderUpdate,
  };

  const emits = [
    emitRealtime("order_status_updated", `user:${orderUpdate.userId}`, customerPayload),
    emitRealtime("order_status_updated", `restaurant:${orderUpdate.restaurantId}`, restaurantPayload),
  ];

  const results = await Promise.allSettled(emits);
  for (const r of results) {
    if (r.status === "rejected") {
      console.error("Failed to emit rider_assigned realtime event:", r.reason?.message || r.reason);
    }
  }

  return res.status(200).json({
    message: "Rider assigned successfully",
    success: true,
    order: orderUpdate,
  });
});

export const getCurrentOrdersForRider = tryCatch(async (req, res) => {
  const { riderId } = req.query;
  if (typeof riderId !== "string" || !riderId.trim()) {
    return res.status(400).json({ message: "Rider ID is required" });
  }

  const rawOrders = await findCurrentOrdersForRider(riderId);
  const orders = rawOrders.map((doc) => ({
    ...doc,
    riderAmount: computeRiderAmount(doc.distance, doc.riderAmount),
  }));

  return res.status(200).json({ orders });
});

export const getRiderOrderHistory = tryCatch(async (req, res) => {
  const { riderId } = req.query;
  if (typeof riderId !== "string" || !riderId.trim()) {
    return res.status(400).json({ message: "Rider ID is required" });
  }

  const rawOrders = await findRiderOrderHistory(riderId);
  const orders = rawOrders.map((doc) => ({
    ...doc,
    riderAmount: computeRiderAmount(doc.distance, doc.riderAmount),
  }));

  return res.status(200).json({ orders });
});

export const updateOrderStatusRider = tryCatch(async (req, res) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { orderId, riderId, status: requestedStatus } = req.body;
  if (typeof orderId !== "string" || !orderId || typeof riderId !== "string" || !riderId) {
    return res.status(400).json({ message: "orderId and riderId are required" });
  }

  const order = await findOrderById(orderId);
  if (!order) {
    return res.status(404).json({ message: "Order not found" });
  }

  if (!order.riderId || order.riderId !== riderId) {
    return res.status(403).json({ message: "Forbidden: This order is not assigned to you" });
  }

  let expectedStatus: "rider_assigned" | "picked_up";
  let nextStatus: "picked_up" | "delivered";

  if (requestedStatus === "picked_up" || (!requestedStatus && order.status === "rider_assigned")) {
    expectedStatus = "rider_assigned";
    nextStatus = "picked_up";
  } else if (requestedStatus === "delivered" || (!requestedStatus && order.status === "picked_up")) {
    expectedStatus = "picked_up";
    nextStatus = "delivered";
  } else {
    return res.status(400).json({
      message: `Cannot update order from status '${order.status}'`,
    });
  }

  const updatedOrder = await updateOrderStatusForRiderAtomic(
    order._id,
    riderId,
    expectedStatus,
    nextStatus
  );

  if (!updatedOrder) {
    return res.status(409).json({
      message: `Cannot update order from status '${order.status}' to '${nextStatus}'`,
    });
  }

  if (nextStatus === "delivered" && updatedOrder.riderId) {
    try {
      await http.put(
        `${process.env.RIDER_SERVICE}/api/rider/set-available`,
        { riderId: updatedOrder.riderId },
        { headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" } }
      );
    } catch (err) {
      console.error("Failed to restore rider availability:", err);
    }

    const emitResults = await Promise.allSettled([
      emitRealtime("order:delivered", `restaurant:${updatedOrder.restaurantId}`, {
        orderId: updatedOrder._id,
        status: "delivered",
      }),
      emitRealtime("order_status_updated", `user:${updatedOrder.userId}`, {
        orderId: updatedOrder._id,
        status: "delivered",
      }),
    ]);
    for (const r of emitResults) {
      if (r.status === "rejected") {
        console.error("Realtime notification failed:", r.reason?.message || r.reason);
      }
    }

    return res.status(200).json({
      success: true,
      message: "Order delivered successfully",
      order: updatedOrder,
    });
  }

  const emitResults = await Promise.allSettled([
    emitRealtime("order_status_updated", `restaurant:${updatedOrder.restaurantId}`, updatedOrder),
    emitRealtime("order_status_updated", `user:${updatedOrder.userId}`, {
      orderId: updatedOrder._id,
      status: "picked_up",
    }),
  ]);
  for (const r of emitResults) {
    if (r.status === "rejected") {
      console.error("Realtime notification failed:", r.reason?.message || r.reason);
    }
  }

  return res.status(200).json({
    success: true,
    message: "Order picked up successfully",
    order: updatedOrder,
  });
});

export const markOrderPaid = tryCatch(async (req, res) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { orderId } = req.body;
  if (typeof orderId !== "string" || !orderId) {
    return res.status(400).json({ message: "orderId is required" });
  }

  const order = await markOrderPaidAtomic(orderId);
  if (!order) {
    return res.status(404).json({ message: "Order not found, expired, or already paid" });
  }

  try {
    await emitRealtime("order:new", `restaurant:${order.restaurantId}`, order);
  } catch (error) {
    console.error("Failed to emit realtime new order event after payment:", error);
  }

  return res.status(200).json({ message: "Order marked as paid", order });
});
