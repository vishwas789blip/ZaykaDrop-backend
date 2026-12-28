import axios from "axios";
import jwt from "jsonwebtoken";
import { AuthenticatedRequest, IUser } from "../middleware/isAuth.js";
import tryCatch from "../middleware/tryCatch.js";
import {
  createRestaurant,
  findNearbyRestaurants,
  findRestaurantById,
  findRestaurantByOwnerId,
  updateRestaurantByOwner,
  updateRestaurantStatusByOwner,
} from "../models/Restaurant.js";
import getBuffer from "../config/datauri.js";

const isValidCoords = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

export const addRestaurant = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    const user = req.user;
    if (!user?._id) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const existingRestaurant = await findRestaurantByOwnerId(user._id);
    if (existingRestaurant) {
      return res.status(400).json({
        message: "Restaurant already exists for this user",
      });
    }

    if (!req.body || typeof req.body !== "object") {
      return res.status(400).json({ message: "Request body is required" });
    }

    const { name, description, latitude, longitude, formattedAddress, phone } = req.body;

    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof description !== "string" ||
      !description.trim() ||
      typeof phone !== "string" ||
      !phone.trim() ||
      typeof formattedAddress !== "string" ||
      !formattedAddress.trim()
    ) {
      return res.status(400).json({ message: "All fields are required" });
    }

    const parsedLat = Number(latitude);
    const parsedLng = Number(longitude);
    if (
      latitude === undefined ||
      longitude === undefined ||
      latitude === "" ||
      longitude === "" ||
      !isValidCoords(parsedLat, parsedLng)
    ) {
      return res.status(400).json({ message: "Valid coordinates are required" });
    }

    const trimmedPhone = phone.trim();
    if (!/^\d{10}$/.test(trimmedPhone)) {
      return res.status(400).json({ message: "Invalid phone number" });
    }

    const file = req.file;
    if (!file) {
      return res.status(400).json({ message: "Image is required" });
    }

    const fileBuffer = getBuffer(file);
    if (!fileBuffer?.content) {
      return res.status(500).json({ message: "Failed to process image" });
    }

    let uploadResult;
    try {
      const { data } = await axios.post(
        `${process.env.UTILS_SERVICE}/api/upload`,
        {
          buffer: fileBuffer.content,
        },
        {
          headers: { "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "" },
          timeout: 15000,
        }
      );
      uploadResult = data;
    } catch (err) {
      console.error("Upload service error:", err);
      return res.status(502).json({ message: "Image upload service failed" });
    }

    if (!uploadResult?.url || typeof uploadResult.url !== "string") {
      return res.status(502).json({ message: "Image upload failed" });
    }

    const newRestaurant = await createRestaurant({
      name: name.trim(),
      description: description.trim(),
      phone: trimmedPhone,
      image: uploadResult.url,
      ownerId: user._id,
      latitude: parsedLat,
      longitude: parsedLng,
      formattedAddress: formattedAddress.trim(),
      isVerified: false,
    });

    return res.status(201).json({
      message: "Restaurant created successfully",
      restaurant: newRestaurant,
    });
  }
);

export const fetchMyRestaurant = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Please login" });
    }

    const foundRestaurant = await findRestaurantByOwnerId(req.user._id);
    if (!foundRestaurant) {
      return res.status(404).json({ message: "Restaurant not found" });
    }

    if (!req.user.restaurantId) {
      const secret = process.env.JWT_SECRET;
      if (!secret) {
        return res.status(500).json({ message: "Internal server error" });
      }
      const updatedUser: IUser & { restaurantId: string } = {
        ...req.user,
        restaurantId: foundRestaurant._id.toString(),
      };

      const token = jwt.sign({ user: updatedUser }, secret, {
        algorithm: "HS256",
        expiresIn: "7d",
      });

      return res.status(200).json({
        message: "Restaurant fetched successfully with session upgrade",
        restaurant: foundRestaurant,
        token,
      });
    }

    return res.status(200).json({
      message: "Restaurant fetched successfully",
      restaurant: foundRestaurant,
    });
  }
);

export const updateStatusRestaurant = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Please login" });
    }

    if (!req.body || typeof req.body !== "object") {
      return res.status(400).json({ message: "Request body is required" });
    }

    const { status } = req.body;
    if (typeof status !== "boolean") {
      return res.status(400).json({ message: "Status must be a boolean" });
    }

    const restaurant = await updateRestaurantStatusByOwner(req.user._id, status);
    if (!restaurant) {
      return res.status(404).json({ message: "Restaurant not found" });
    }

    return res.json({
      message: "Restaurant status updated successfully",
      restaurant,
    });
  }
);

export const updateRestaurant = tryCatch(
  async (req: AuthenticatedRequest, res) => {
    if (!req.user) {
      return res.status(401).json({ message: "Please login" });
    }

    if (!req.body || typeof req.body !== "object") {
      return res.status(400).json({ message: "Request body is required" });
    }

    const { name, description, phone } = req.body;

    if (phone !== undefined && (typeof phone !== "string" || !/^\d{10}$/.test(phone.trim()))) {
      return res.status(400).json({ message: "Invalid phone number" });
    }

    const updates: { name?: string; description?: string; phone?: string } = {};
    if (typeof name === "string" && name.trim()) updates.name = name.trim();
    if (typeof description === "string") updates.description = description.trim();
    if (typeof phone === "string" && phone.trim()) updates.phone = phone.trim();

    const restaurant = await updateRestaurantByOwner(req.user._id, updates);
    if (!restaurant) {
      return res.status(404).json({ message: "Restaurant not found" });
    }

    return res.json({
      message: "Restaurant profile updated successfully",
      restaurant,
    });
  }
);

export const getNearByRestaurant = tryCatch(async (req, res) => {
  const { latitude, longitude, radius = 5000, search = "" } = req.query;

  const parsedLat = Number(latitude);
  const parsedLng = Number(longitude);
  const parsedRadius = Number(radius);
  if (
    latitude === undefined ||
    longitude === undefined ||
    latitude === "" ||
    longitude === "" ||
    !isValidCoords(parsedLat, parsedLng)
  ) {
    return res.status(400).json({
      message: "Latitude and longitude are required",
    });
  }

  const safeRadius =
    Number.isFinite(parsedRadius) && parsedRadius > 0
      ? Math.min(parsedRadius, 50000)
      : 5000;

  const restaurants = await findNearbyRestaurants(
    parsedLat,
    parsedLng,
    safeRadius,
    typeof search === "string" ? search.trim() : ""
  );

  res.json({ success: true, count: restaurants.length, restaurants });
});

export const fetchSingleRestaurant = tryCatch(async (req, res) => {
  const id = req.params.id as string;
  if (!id) {
    return res.status(400).json({ message: "Restaurant id is required" });
  }

  const restaurant = await findRestaurantById(id);
  if (!restaurant) {
    return res.status(404).json({ message: "Restaurant not found" });
  }

  res.json({ restaurant });
});
