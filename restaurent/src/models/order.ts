import { PoolClient } from "pg";
import { getPool, isValidUUID, withTransaction } from "../config/db.js";

export type OrderStatus =
  | "placed"
  | "accepted"
  | "preparing"
  | "ready_for_rider"
  | "rider_assigned"
  | "picked_up"
  | "delivered"
  | "cancelled";

export type PaymentMethod = "COD" | "Razorpay" | "Stripe";
export type PaymentStatus = "pending" | "paid" | "failed";

export interface IOrderItem {
  itemId: string;
  name: string;
  price: number;
  quantity: number;
}

export interface IOrder {
  _id: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  riderId: string | null;
  riderPhone: string | number | null;
  riderName: string | null;
  distance: number;
  riderAmount: number;
  items: IOrderItem[];
  subtotal: number;
  deliveryFee: number;
  platformFee: number;
  totalAmount: number;
  addressId: string;
  deliveryAddress: {
    formattedAddress: string;
    mobile: number;
    latitude: number;
    longitude: number;
  };
  pickupAddress?: {
    formattedAddress: string;
    latitude: number;
    longitude: number;
  };
  riderLocation?: {
    latitude: number;
    longitude: number;
  };
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  expiredAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export const computeDistanceKm = (
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number => {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(Math.max(0, Math.min(1, a))), Math.sqrt(Math.max(0, 1 - a)));
  return Number(Math.max(0.5, R * c).toFixed(2));
};

export const computeRiderAmount = (distanceKm: number, storedAmount?: number): number => {
  if (typeof storedAmount === "number" && Number.isFinite(storedAmount) && storedAmount > 0) {
    return storedAmount;
  }
  const safeDistance = Number.isFinite(distanceKm) && distanceKm >= 0 ? distanceKm : 3;
  return Math.max(45, Math.ceil(safeDistance) * 18);
};

const roundMoney = (val: number): number => Math.round(val * 100) / 100;

const mapOrderRow = (row: any, items: IOrderItem[]): IOrder => {
  const order: IOrder = {
    _id: row.id,
    userId: row.user_id,
    restaurantId: row.restaurant_id,
    restaurantName: row.restaurant_name,
    riderId: row.rider_id ?? null,
    riderPhone: row.rider_phone ?? null,
    riderName: row.rider_name ?? null,
    distance: Number(row.distance),
    riderAmount: Number(row.rider_amount),
    items,
    subtotal: Number(row.subtotal),
    deliveryFee: Number(row.delivery_fee),
    platformFee: Number(row.platform_fee),
    totalAmount: Number(row.total_amount),
    addressId: row.address_id,
    deliveryAddress: {
      formattedAddress: row.delivery_formatted_address,
      mobile: Number(row.delivery_mobile),
      latitude: Number(row.delivery_latitude),
      longitude: Number(row.delivery_longitude),
    },
    status: row.status,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    expiredAt: row.expired_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (row.pickup_formatted_address !== null && row.pickup_formatted_address !== undefined) {
    order.pickupAddress = {
      formattedAddress: row.pickup_formatted_address,
      latitude: Number(row.pickup_latitude ?? 0),
      longitude: Number(row.pickup_longitude ?? 0),
    };
  }

  if (
    row.rider_latitude !== null &&
    row.rider_longitude !== null &&
    row.rider_latitude !== undefined &&
    row.rider_longitude !== undefined
  ) {
    order.riderLocation = {
      latitude: Number(row.rider_latitude),
      longitude: Number(row.rider_longitude),
    };
  }

  return order;
};

const hydrateOrderItems = async (
  orderRows: any[],
  client?: PoolClient
): Promise<IOrder[]> => {
  if (orderRows.length === 0) return [];

  const orderIds = orderRows.map((r) => r.id);
  const runner = client ?? getPool();
  const { rows: itemRows } = await runner.query(
    `SELECT order_id, item_id, name, price, quantity
     FROM order_items
     WHERE order_id = ANY($1::uuid[])`,
    [orderIds]
  );

  const itemsByOrderId = new Map<string, IOrderItem[]>();
  for (const item of itemRows) {
    const list = itemsByOrderId.get(item.order_id) ?? [];
    list.push({
      itemId: item.item_id,
      name: item.name,
      price: Number(item.price),
      quantity: Number(item.quantity),
    });
    itemsByOrderId.set(item.order_id, list);
  }

  return orderRows.map((row) =>
    mapOrderRow(row, itemsByOrderId.get(row.id) ?? [])
  );
};

export type CreateOrderResult =
  | { status: "ok"; order: IOrder }
  | { status: "empty_cart" }
  | { status: "multi_restaurant" }
  | { status: "item_unavailable"; itemName: string }
  | { status: "restaurant_not_found" }
  | { status: "restaurant_closed" }
  | { status: "restaurant_unverified" };

export const createOrderFromCartAtomic = async (data: {
  userId: string;
  addressId: string;
  deliveryAddress: {
    formattedAddress: string;
    mobile: number;
    latitude: number;
    longitude: number;
  };
  paymentMethod: PaymentMethod;
}): Promise<CreateOrderResult> => {
  return withTransaction(async (client) => {
    const { rows: cartRows } = await client.query(
      `SELECT
         c.id AS cart_id,
         c.restaurant_id AS cart_restaurant_id,
         c.quantity AS cart_quantity,
         m.id AS menu_id,
         m.name AS menu_name,
         m.price AS menu_price,
         m.is_available AS menu_is_available,
         r.id AS rest_id,
         r.name AS rest_name,
         r.is_open AS rest_is_open,
         r.is_verified AS rest_is_verified,
         r.latitude AS rest_latitude,
         r.longitude AS rest_longitude,
         r.formatted_address AS rest_formatted_address
       FROM carts c
       INNER JOIN menu_items m ON m.id = c.item_id
       INNER JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = $1
       FOR UPDATE OF c`,
      [data.userId]
    );

    if (cartRows.length === 0) {
      return { status: "empty_cart" };
    }

    const restaurantId = cartRows[0].rest_id as string;
    if (!cartRows.every((r) => r.cart_restaurant_id === restaurantId)) {
      return { status: "multi_restaurant" };
    }

    const restRow = cartRows[0];
    if (!restRow.rest_id) {
      return { status: "restaurant_not_found" };
    }
    if (!restRow.rest_is_verified) {
      return { status: "restaurant_unverified" };
    }
    if (!restRow.rest_is_open) {
      return { status: "restaurant_closed" };
    }

    let subtotal = 0;
    const orderItems: IOrderItem[] = [];
    for (const row of cartRows) {
      if (!row.menu_is_available) {
        return { status: "item_unavailable", itemName: row.menu_name };
      }
      const price = Number(row.menu_price);
      const quantity = Number(row.cart_quantity);
      subtotal += price * quantity;
      orderItems.push({
        itemId: row.menu_id,
        name: row.menu_name,
        price,
        quantity,
      });
    }

    subtotal = roundMoney(subtotal);
    const deliveryFee = subtotal < 250 ? 49 : 0;
    const platformFee = 7;
    const totalAmount = roundMoney(subtotal + deliveryFee + platformFee);

    const restLat = Number(restRow.rest_latitude);
    const restLng = Number(restRow.rest_longitude);
    const distance = computeDistanceKm(
      restLat,
      restLng,
      data.deliveryAddress.latitude,
      data.deliveryAddress.longitude
    );
    const riderAmount = computeRiderAmount(distance);
    const expiredAt =
      data.paymentMethod !== "COD"
        ? new Date(Date.now() + 10 * 60 * 1000)
        : null;

    const { rows } = await client.query(
      `INSERT INTO orders (
        user_id, restaurant_id, restaurant_name, rider_id, distance, rider_amount,
        subtotal, delivery_fee, platform_fee, total_amount, address_id,
        delivery_formatted_address, delivery_mobile, delivery_latitude, delivery_longitude,
        pickup_formatted_address, pickup_latitude, pickup_longitude,
        status, payment_method, payment_status, expired_at
      ) VALUES (
        $1, $2, $3, NULL, $4, $5,
        $6, $7, $8, $9, $10,
        $11, $12, $13, $14,
        $15, $16, $17,
        'placed', $18, 'pending', $19
      )
      RETURNING *`,
      [
        data.userId,
        restaurantId,
        restRow.rest_name,
        distance,
        riderAmount,
        subtotal,
        deliveryFee,
        platformFee,
        totalAmount,
        data.addressId,
        data.deliveryAddress.formattedAddress,
        data.deliveryAddress.mobile,
        data.deliveryAddress.latitude,
        data.deliveryAddress.longitude,
        restRow.rest_formatted_address || restRow.rest_name,
        restLat,
        restLng,
        data.paymentMethod,
        expiredAt,
      ]
    );

    const createdRow = rows[0];
    for (const item of orderItems) {
      await client.query(
        `INSERT INTO order_items (order_id, item_id, name, price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [createdRow.id, item.itemId, item.name, item.price, item.quantity]
      );
    }

    await client.query(`DELETE FROM carts WHERE user_id = $1`, [data.userId]);

    return { status: "ok", order: mapOrderRow(createdRow, orderItems) };
  });
};

export const findOrderById = async (id: string): Promise<IOrder | null> => {
  if (!isValidUUID(id)) return null;
  const { rows } = await getPool().query(
    `SELECT * FROM orders
     WHERE id = $1
       AND (expired_at IS NULL OR expired_at > NOW() OR payment_status = 'paid' OR payment_method = 'COD')
     LIMIT 1`,
    [id]
  );
  const hydrated = await hydrateOrderItems(rows);
  return hydrated[0] ?? null;
};

export const findOrdersByRestaurant = async (
  restaurantId: string,
  statuses?: string[],
  limit?: number
): Promise<IOrder[]> => {
  if (!isValidUUID(restaurantId)) return [];

  const params: any[] = [restaurantId];
  let statusCondition = "";
  let limitClause = "";

  if (statuses && statuses.length > 0) {
    params.push(statuses);
    statusCondition = `AND status = ANY($${params.length}::text[])`;
  }

  if (limit && limit > 0) {
    params.push(limit);
    limitClause = `LIMIT $${params.length}`;
  }

  const { rows } = await getPool().query(
    `SELECT * FROM orders
     WHERE restaurant_id = $1
       AND (payment_status = 'paid' OR payment_method = 'COD')
       ${statusCondition}
     ORDER BY created_at DESC
     ${limitClause}`,
    params
  );

  return hydrateOrderItems(rows);
};

export const findConfirmedOrdersByUser = async (userId: string): Promise<IOrder[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM orders
     WHERE user_id = $1 AND (payment_status = 'paid' OR payment_method = 'COD')
     ORDER BY created_at DESC`,
    [userId]
  );
  return hydrateOrderItems(rows);
};

export const updateOrderStatusTransition = async (
  id: string,
  expectedCurrentStatus: OrderStatus,
  nextStatus: OrderStatus
): Promise<IOrder | null> => {
  if (!isValidUUID(id)) return null;
  const { rows } = await getPool().query(
    `UPDATE orders
     SET status = $1, updated_at = NOW()
     WHERE id = $2 AND status = $3
     RETURNING *`,
    [nextStatus, id, expectedCurrentStatus]
  );
  const hydrated = await hydrateOrderItems(rows);
  return hydrated[0] ?? null;
};

export const updateOrderStatusForRiderAtomic = async (
  id: string,
  riderId: string,
  expectedStatus: "rider_assigned" | "picked_up",
  nextStatus: "picked_up" | "delivered"
): Promise<IOrder | null> => {
  if (!isValidUUID(id)) return null;
  const markCodPaid = nextStatus === "delivered";
  const { rows } = await getPool().query(
    `UPDATE orders
     SET
       status = $1,
       payment_status = CASE WHEN $5::boolean AND payment_method = 'COD' THEN 'paid' ELSE payment_status END,
       updated_at = NOW()
     WHERE id = $2 AND rider_id = $3 AND status = $4
     RETURNING *`,
    [nextStatus, id, riderId, expectedStatus, markCodPaid]
  );
  const hydrated = await hydrateOrderItems(rows);
  return hydrated[0] ?? null;
};

export const assignRiderAtomic = async (data: {
  orderId: string;
  riderId: string;
  riderPhone?: string | number | null;
  riderName?: string | null;
  riderLocation?: { latitude: number; longitude: number } | undefined;
}): Promise<IOrder | null> => {
  if (!isValidUUID(data.orderId)) return null;

  const { rows } = await getPool().query(
    `UPDATE orders
     SET
       rider_id = $1,
       rider_phone = $2,
       rider_name = $3,
       rider_latitude = COALESCE($4, rider_latitude),
       rider_longitude = COALESCE($5, rider_longitude),
       status = 'rider_assigned',
       updated_at = NOW()
     WHERE id = $6
       AND rider_id IS NULL
       AND status = 'ready_for_rider'
     RETURNING *`,
    [
      data.riderId,
      data.riderPhone !== undefined && data.riderPhone !== null
        ? String(data.riderPhone)
        : null,
      data.riderName ?? null,
      data.riderLocation?.latitude ?? null,
      data.riderLocation?.longitude ?? null,
      data.orderId,
    ]
  );

  const hydrated = await hydrateOrderItems(rows);
  return hydrated[0] ?? null;
};

export const findCurrentOrdersForRider = async (
  riderId: string
): Promise<IOrder[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM orders
     WHERE rider_id = $1
       AND status IN ('rider_assigned', 'picked_up')
     ORDER BY updated_at DESC`,
    [riderId]
  );
  return hydrateOrderItems(rows);
};

export const findRiderOrderHistory = async (
  riderId: string
): Promise<IOrder[]> => {
  const { rows } = await getPool().query(
    `SELECT * FROM orders
     WHERE rider_id = $1
       AND status = 'delivered'
     ORDER BY updated_at DESC`,
    [riderId]
  );
  return hydrateOrderItems(rows);
};

export const markOrderPaidAtomic = async (
  orderId: string
): Promise<IOrder | null> => {
  if (!isValidUUID(orderId)) return null;
  const { rows } = await getPool().query(
    `UPDATE orders
     SET payment_status = 'paid', expired_at = NULL, updated_at = NOW()
     WHERE id = $1
       AND payment_status = 'pending'
       AND (expired_at IS NULL OR expired_at > NOW())
     RETURNING *`,
    [orderId]
  );
  const hydrated = await hydrateOrderItems(rows);
  return hydrated[0] ?? null;
};
