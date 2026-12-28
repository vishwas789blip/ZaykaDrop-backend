import axios from "axios";
import getBuffer from "../config/datauri";
import { isValidUUID } from "../config/db";
import { AuthenticatedRequest } from "../middleware/isAuth";
import tryCatch from "../middleware/tryCatch";
import {
  claimRiderUnavailable,
  createRider,
  existsDuplicateRiderContact,
  findRiderByUserId,
  setRiderAvailableById,
  updateRiderAvailabilityAndLocation,
  updateRiderLocationByUserId,
} from "../models/rider";

const http = axios.create({ timeout: 5000 });
const uploadHttp = axios.create({ timeout: 15000 });

const ALLOWED_RIDER_STATUSES = new Set(["picked_up", "delivered"]);

const isValidCoord = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

const computeRiderAmount = (order: any): number => {
  const stored = Number(order?.riderAmount);
  if (Number.isFinite(stored) && stored > 0) return stored;
  const dist = Number(order?.distance);
  const safeDist = Number.isFinite(dist) && dist >= 0 ? dist : 3;
  return Math.max(45, Math.ceil(safeDist) * 18);
};

const getIstDayKey = (date: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);

const getUpstreamError = (err: unknown): { status: number; message: string } => {
  if (axios.isAxiosError(err)) {
    const code = err.response?.status;
    if (code && code >= 400 && code < 500) {
      const msg = (err.response?.data as { message?: string } | undefined)?.message;
      return { status: code, message: msg || "Request failed" };
    }
    return { status: 502, message: "Upstream service unavailable" };
  }
  return { status: 500, message: "Internal server error" };
};

export const addRiderProfile = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const file = req.file;
  if (!file) {
    return res.status(400).json({ message: "Profile picture is required" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { phoneNumber, aadharNumber, drivingLicenseNumber, vehicleNumber, location: rawLoc } = req.body;

  if (
    !phoneNumber ||
    !aadharNumber ||
    typeof drivingLicenseNumber !== "string" ||
    !drivingLicenseNumber.trim() ||
    typeof vehicleNumber !== "string" ||
    !vehicleNumber.trim() ||
    typeof rawLoc !== "string"
  ) {
    return res.status(400).json({ message: "All fields are required" });
  }

  const trimmedPhone = String(phoneNumber).trim();
  const trimmedAadhar = String(aadharNumber).trim();
  const trimmedDL = drivingLicenseNumber.trim();
  const trimmedVehicle = vehicleNumber.trim();

  if (!/^\d{10}$/.test(trimmedPhone)) {
    return res.status(400).json({ message: "Phone number must be 10 digits" });
  }
  if (!/^\d{12}$/.test(trimmedAadhar)) {
    return res.status(400).json({ message: "Aadhar number must be 12 digits" });
  }

  let location: any;
  try {
    location = JSON.parse(rawLoc);
  } catch {
    return res.status(400).json({ message: "Invalid location format" });
  }

  if (
    !location ||
    typeof location !== "object" ||
    typeof location.latitude !== "number" ||
    typeof location.longitude !== "number" ||
    !isValidCoord(location.latitude, location.longitude)
  ) {
    return res.status(400).json({ message: "Invalid location coordinates" });
  }

  const existingRider = await findRiderByUserId(user._id);
  if (existingRider) {
    return res.status(400).json({ message: "Rider profile already exists" });
  }

  const duplicate = await existsDuplicateRiderContact(trimmedPhone, trimmedAadhar, trimmedDL);
  if (duplicate) {
    return res.status(409).json({
      message: "Phone number, Aadhar, or driving license already registered",
    });
  }

  const fileBuffer = getBuffer(file);
  if (!fileBuffer?.content) {
    return res.status(500).json({ message: "Failed to process image" });
  }

  let uploadResult;
  try {
    const { data } = await uploadHttp.post(
      `${process.env.UTILS_SERVICE}/api/upload`,
      { buffer: fileBuffer.content },
      { headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" } }
    );
    uploadResult = data;
  } catch (err) {
    console.error("Rider profile upload error:", err);
    return res.status(502).json({ message: "Image upload service failed" });
  }

  if (!uploadResult?.url || typeof uploadResult.url !== "string") {
    return res.status(502).json({ message: "Image upload failed" });
  }

  try {
    const riderProfile = await createRider({
      userId: user._id,
      picture: uploadResult.url,
      phoneNumber: trimmedPhone,
      aadharNumber: trimmedAadhar,
      drivingLicenseNumber: trimmedDL,
      vehicleNumber: trimmedVehicle,
      latitude: location.latitude,
      longitude: location.longitude,
      isAvailable: false,
      isVerified: true,
    });

    return res.status(201).json({ message: "Rider profile created successfully", riderProfile });
  } catch (err: any) {
    if (err?.code === "23505") {
      return res.status(409).json({
        message: "Phone number, Aadhar, driving license, or user already registered",
      });
    }
    throw err;
  }
});

export const fetchMyProfile = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const account = await findRiderByUserId(user._id);
  if (!account) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  return res.status(200).json({ message: "Rider profile fetched successfully", account });
});

export const toggleAvailability = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { isAvailable, latitude, longitude } = req.body;
  if (
    typeof isAvailable !== "boolean" ||
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !isValidCoord(latitude, longitude)
  ) {
    return res.status(400).json({ message: "Invalid request body" });
  }

  const existing = await findRiderByUserId(user._id);
  if (!existing) {
    return res.status(404).json({ message: "Rider profile not found" });
  }
  if (!existing.isVerified) {
    return res.status(403).json({ message: "Rider profile is not verified" });
  }

  const riderProfile = await updateRiderAvailabilityAndLocation(
    user._id,
    isAvailable,
    latitude,
    longitude
  );

  return res.status(200).json({
    message: isAvailable ? "Rider availability updated successfully" : "Rider is now unavailable",
    riderProfile,
  });
});

export const acceptOrder = tryCatch(async (req: AuthenticatedRequest, res) => {
  const riderUserId = req.user?._id;
  const { orderId } = req.params;

  if (!riderUserId) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  if (!orderId || typeof orderId !== "string" || !isValidUUID(orderId)) {
    return res.status(400).json({ message: "Valid orderId is required" });
  }

  const riderProfile = await findRiderByUserId(riderUserId);
  if (!riderProfile) {
    return res.status(404).json({ message: "Rider profile not found" });
  }
  if (!riderProfile.isVerified) {
    return res.status(403).json({ message: "Rider profile is not verified" });
  }

  // Atomically claim the rider BEFORE assigning the order to prevent double-accept races
  const claimed = await claimRiderUnavailable(riderUserId);
  if (!claimed) {
    return res.status(409).json({ message: "Rider is currently unavailable or on an active delivery" });
  }

  try {
    const { data } = await http.put(
      `${process.env.RESTAURANT_SERVICE}/api/order/assign/rider`,
      {
        orderId,
        riderId: riderProfile._id,
        riderUserId: riderProfile.userId,
        ridername: req.user?.name || `Rider (${riderProfile.phoneNumber})`,
        riderPhone: riderProfile.phoneNumber,
        riderLocation: riderProfile.location?.coordinates
          ? {
              latitude: riderProfile.location.coordinates[1],
              longitude: riderProfile.location.coordinates[0],
            }
          : undefined,
      },
      { headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" } }
    );

    if (!data?.success) {
      await setRiderAvailableById(riderProfile._id);
      return res.status(409).json({ message: "Order could not be assigned" });
    }

    return res.json({ message: "Order accepted successfully" });
  } catch (error) {
    try {
      await setRiderAvailableById(riderProfile._id);
    } catch (compensateErr) {
      console.error("Failed to release rider after failed accept:", compensateErr);
    }
    const upstream = getUpstreamError(error);
    return res.status(upstream.status).json({ message: upstream.message });
  }
});

export const fetchCurrentOrders = tryCatch(async (req: AuthenticatedRequest, res) => {
  const riderUserId = req.user?._id;
  if (!riderUserId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const riderProfile = await findRiderByUserId(riderUserId);
  if (!riderProfile) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  try {
    const { data } = await http.get(
      `${process.env.RESTAURANT_SERVICE}/api/order/current/rider`,
      {
        params: { riderId: riderProfile._id },
        headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" },
      }
    );
    const orders = (data.orders || []).map((order: any) => ({
      ...order,
      riderAmount: computeRiderAmount(order),
    }));
    res.json({ message: "Current orders fetched successfully", orders });
  } catch (error) {
    const upstream = getUpstreamError(error);
    res.status(upstream.status).json({ message: "Failed to fetch current orders" });
  }
});

export const updateOrderStatusRider = tryCatch(async (req: AuthenticatedRequest, res) => {
  const riderUserId = req.user?._id;
  if (!riderUserId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const rider = await findRiderByUserId(riderUserId);
  if (!rider) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  const { orderId } = req.params;
  if (!orderId || typeof orderId !== "string" || !isValidUUID(orderId)) {
    return res.status(400).json({ message: "Valid orderId is required" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { status } = req.body;
  if (typeof status !== "string" || !ALLOWED_RIDER_STATUSES.has(status)) {
    return res.status(400).json({ message: "Status must be 'picked_up' or 'delivered'" });
  }

  try {
    const { data } = await http.put(
      `${process.env.RESTAURANT_SERVICE}/api/order/update/status/rider`,
      { orderId, status, riderId: rider._id },
      { headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" } }
    );

    return res.json({ message: "Order status updated successfully", order: data.order });
  } catch (error) {
    const upstream = getUpstreamError(error);
    return res.status(upstream.status).json({ message: upstream.message });
  }
});

export const setRiderAvailable = tryCatch(async (req, res) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { riderId } = req.body;
  if (typeof riderId !== "string" || !isValidUUID(riderId)) {
    return res.status(400).json({ message: "Valid riderId is required" });
  }

  const rider = await setRiderAvailableById(riderId);
  if (!rider) {
    return res.status(404).json({ message: "Rider not found" });
  }

  return res.status(200).json({ message: "Rider set to available", rider });
});

export const updateLocation = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { latitude, longitude } = req.body;
  if (
    typeof latitude !== "number" ||
    typeof longitude !== "number" ||
    !isValidCoord(latitude, longitude)
  ) {
    return res.status(400).json({ message: "Valid latitude and longitude are required" });
  }

  const rider = await updateRiderLocationByUserId(user._id, latitude, longitude);
  if (!rider) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  return res.status(200).json({ message: "Location updated", location: rider.location });
});

export const fetchOrderHistory = tryCatch(async (req: AuthenticatedRequest, res) => {
  const riderUserId = req.user?._id;
  if (!riderUserId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const riderProfile = await findRiderByUserId(riderUserId);
  if (!riderProfile) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  try {
    const { data } = await http.get(
      `${process.env.RESTAURANT_SERVICE}/api/order/history/rider`,
      {
        params: { riderId: riderProfile._id },
        headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" },
      }
    );
    const orders = (data.orders || []).map((order: any) => ({
      ...order,
      riderAmount: computeRiderAmount(order),
    }));
    return res.json({ message: "Order history fetched successfully", orders });
  } catch (error) {
    const upstream = getUpstreamError(error);
    return res.status(upstream.status).json({ message: "Failed to fetch order history" });
  }
});

export const getEarnings = tryCatch(async (req: AuthenticatedRequest, res) => {
  const riderUserId = req.user?._id;
  if (!riderUserId) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const riderProfile = await findRiderByUserId(riderUserId);
  if (!riderProfile) {
    return res.status(404).json({ message: "Rider profile not found" });
  }

  try {
    const { data } = await http.get(
      `${process.env.RESTAURANT_SERVICE}/api/order/history/rider`,
      {
        params: { riderId: riderProfile._id },
        headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" },
      }
    );

    const orders: any[] = data.orders || [];
    const todayKey = getIstDayKey(new Date());

    let totalEarnings = 0;
    let todayEarnings = 0;
    let todayTrips = 0;

    for (const order of orders) {
      const amount = computeRiderAmount(order);
      totalEarnings += amount;

      const rawDate = order.updatedAt || order.createdAt;
      if (rawDate) {
        const orderDate = new Date(rawDate);
        if (Number.isFinite(orderDate.getTime()) && getIstDayKey(orderDate) === todayKey) {
          todayEarnings += amount;
          todayTrips += 1;
        }
      }
    }

    return res.json({
      todayEarnings,
      todayTrips,
      totalEarnings,
      totalTrips: orders.length,
    });
  } catch (error) {
    const upstream = getUpstreamError(error);
    return res.status(upstream.status).json({ message: "Failed to compute earnings" });
  }
});
