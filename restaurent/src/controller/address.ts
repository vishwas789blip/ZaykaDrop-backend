import { AuthenticatedRequest } from "../middleware/isAuth.js";
import { tryCatch } from "../middleware/tryCatch.js";
import {
  createAddress,
  deleteAddressByIdAndUser,
  findAddressesByUser,
} from "../models/address.js";

export const addAddress = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Please login" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }

  const { phone, formattedAddress, latitude, longitude, pincode } = req.body;

  if (
    typeof formattedAddress !== "string" ||
    !formattedAddress.trim() ||
    phone === undefined ||
    phone === null ||
    pincode === undefined ||
    pincode === null ||
    latitude === undefined ||
    longitude === undefined ||
    latitude === "" ||
    longitude === ""
  ) {
    return res.status(400).json({ message: "All address fields are required" });
  }

  const trimmedPhone = String(phone).trim();
  if (!/^\d{10}$/.test(trimmedPhone)) {
    return res.status(400).json({
      message: "Mobile number must be a valid 10-digit sequence",
    });
  }

  const trimmedPincode = String(pincode).trim();
  if (!/^\d{4,10}$/.test(trimmedPincode)) {
    return res.status(400).json({ message: "Valid pincode is required" });
  }

  const parsedLat = Number(latitude);
  const parsedLng = Number(longitude);
  if (
    !Number.isFinite(parsedLat) ||
    !Number.isFinite(parsedLng) ||
    parsedLat < -90 ||
    parsedLat > 90 ||
    parsedLng < -180 ||
    parsedLng > 180
  ) {
    return res.status(400).json({ message: "Valid coordinates are required" });
  }

  const newAddress = await createAddress({
    userId: user._id.toString(),
    phone: Number(trimmedPhone),
    formattedAddress: formattedAddress.trim(),
    latitude: parsedLat,
    longitude: parsedLng,
    pincode: trimmedPincode,
  });

  res.status(201).json({
    message: "Address added successfully",
    address: newAddress,
  });
});

export const deleteAddress = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Please login" });
  }

  const id = req.params.id as string;
  if (!id) {
    return res.status(400).json({ message: "id is required" });
  }

  const deleted = await deleteAddressByIdAndUser(id, user._id.toString());
  if (!deleted) {
    return res.status(404).json({ message: "Address not found" });
  }

  return res.json({ message: "Address deleted successfully" });
});

export const getMyAddresses = tryCatch(async (req: AuthenticatedRequest, res) => {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ message: "Please login" });
  }

  const addresses = await findAddressesByUser(user._id.toString());
  return res.json({ addresses });
});
