import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import User from "../models/user.js";
import axios from "axios";
import jwt from "jsonwebtoken";
import tryCatch from "../middleware/tryCatch.js";
import { AuthenticatedRequest } from "../middleware/isAuth.js";
import { oauth2client } from "../config/googleConfig.js";

const allowedRoles = ["customer", "rider", "seller"] as const;
type Role = (typeof allowedRoles)[number];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- Helper: sign JWT ----------
const generateToken = (user: any) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is missing");
  }
  return jwt.sign(
    { user: { _id: user._id, name: user.name, email: user.email, role: user.role } },
    secret,
    { algorithm: "HS256", expiresIn: "7d" }
  );
};

// ---------- Helper: shape user response ----------
const shapeUser = (user: any) => ({
  id: user._id,
  name: user.name,
  email: user.email,
  image: user.image || null,
  role: user.role ?? null,
});

// =========================================================
// NORMAL EMAIL/PASSWORD SIGNUP
// =========================================================
export const RegisterUser = tryCatch(async (req: Request, res: Response) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { name, email, password } = req.body;

  if (typeof name !== "string" || typeof email !== "string" || typeof password !== "string") {
    return res.status(400).json({ message: "Name, email and password are required" });
  }

  const trimmedName = name.trim();
  const normalizedEmail = email.trim().toLowerCase();

  if (!trimmedName || trimmedName.length > 100) {
    return res.status(400).json({ message: "Name must be between 1 and 100 characters" });
  }
  if (!EMAIL_RE.test(normalizedEmail) || normalizedEmail.length > 254) {
    return res.status(400).json({ message: "Please provide a valid email address" });
  }
  if (password.length < 6 || password.length > 72) {
    return res.status(400).json({ message: "Password must be between 6 and 72 characters" });
  }

  const existingUser = await User.findOne({ email: normalizedEmail });
  if (existingUser) {
    return res.status(409).json({ message: "User already exists, please login" });
  }

  const hashedPassword = await bcrypt.hash(password, 10);

  let user;
  try {
    user = await User.create({
      name: trimmedName,
      email: normalizedEmail,
      password: hashedPassword,
    });
  } catch (err: any) {
    if (err?.code === 11000) {
      return res.status(409).json({ message: "User already exists, please login" });
    }
    throw err;
  }

  const token = generateToken(user);

  res.status(201).json({
    message: "Signup successful",
    token,
    user: shapeUser(user),
    needsRoleSelection: !user.role,
  });
});

// =========================================================
// NORMAL EMAIL/PASSWORD LOGIN
// =========================================================
export const LoginWithPassword = tryCatch(async (req: Request, res: Response) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { email, password } = req.body;

  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
    return res.status(400).json({ message: "Email and password are required" });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const user = await User.findOne({ email: normalizedEmail }).select("+password");

  if (!user || !user.password) {
    return res.status(401).json({ message: "Invalid email or password" });
  }

  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    return res.status(401).json({ message: "Invalid email or password" });
  }

  const token = generateToken(user);

  res.status(200).json({
    message: "Login successful",
    token,
    user: shapeUser(user),
    needsRoleSelection: !user.role,
  });
});

// =========================================================
// GOOGLE OAUTH — SIGNUP + LOGIN (unified)
// =========================================================
export const GoogleAuth = tryCatch(async (req: Request, res: Response) => {
  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { code } = req.body;

  if (typeof code !== "string" || !code.trim()) {
    return res.status(400).json({ message: "Authorization code is required" });
  }

  let accessToken: string | null | undefined;
  try {
    const googleRes = await oauth2client.getToken(code.trim());
    accessToken = googleRes.tokens.access_token;
  } catch (err) {
    console.error("Google token exchange failed:", (err as Error)?.message);
    return res.status(401).json({ message: "Invalid or expired Google authorization code" });
  }

  if (!accessToken) {
    return res.status(401).json({ message: "Failed to obtain Google access token" });
  }

  let userInfo: any;
  try {
    const userRes = await axios.get("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 5000,
    });
    userInfo = userRes.data;
  } catch (err) {
    console.error("Google userinfo fetch failed:", (err as Error)?.message);
    return res.status(502).json({ message: "Failed to fetch Google profile" });
  }

  const { email, name, picture, verified_email } = userInfo || {};
  if (!email || typeof email !== "string") {
    return res.status(400).json({ message: "Google account did not provide an email" });
  }
  if (verified_email !== true) {
    return res.status(401).json({ message: "Google account email is not verified" });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const displayName =
    typeof name === "string" && name.trim()
      ? name.trim().slice(0, 100)
      : normalizedEmail.split("@")[0] || "User";

  let user = await User.findOne({ email: normalizedEmail });
  let isNewUser = false;

  if (!user) {
    try {
      user = await User.create({
        email: normalizedEmail,
        name: displayName,
        ...(typeof picture === "string" && picture ? { image: picture } : {}),
      });
      isNewUser = true;
    } catch (err: any) {
      if (err?.code === 11000) {
        user = await User.findOne({ email: normalizedEmail });
        if (!user) throw err;
      } else {
        throw err;
      }
    }
  } else if (!user.image && typeof picture === "string" && picture) {
    user.image = picture;
    await user.save();
  }

  const token = generateToken(user);

  res.status(isNewUser ? 201 : 200).json({
    message: isNewUser ? "Signup successful" : "Login successful",
    token,
    user: shapeUser(user),
    needsRoleSelection: !user.role,
  });
});

// =========================================================
// ADD ROLE (one-time selection only)
// =========================================================
export const addUserRole = tryCatch(async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?._id) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Request body is required" });
  }
  const { role } = req.body as { role?: Role };

  if (!role || !allowedRoles.includes(role)) {
    return res.status(400).json({ message: "Invalid role" });
  }

  const existing = await User.findById(req.user._id);
  if (!existing) {
    return res.status(404).json({ message: "User not found" });
  }
  if (existing.role !== null) {
    return res.status(409).json({ message: "Role has already been assigned" });
  }

  const user = await User.findOneAndUpdate(
    { _id: req.user._id, role: null },
    { role },
    { new: true }
  );

  if (!user) {
    return res.status(409).json({ message: "Role has already been assigned" });
  }

  const token = generateToken(user);

  res.json({ user: shapeUser(user), token });
});

// =========================================================
// PROFILE
// =========================================================
export const myProfile = tryCatch(async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user?._id) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const user = await User.findById(req.user._id);

  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }

  res.json(shapeUser(user));
});
