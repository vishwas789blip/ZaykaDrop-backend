import crypto from "crypto";
import express from "express";
import { getIO } from "../socket.js";

const router = express.Router();

const RESERVED_EVENTS = new Set([
  "connect",
  "connect_error",
  "disconnect",
  "disconnecting",
  "newListener",
  "removeListener",
]);

const isValidInternalKey = (provided: unknown): boolean => {
  const expected = process.env.INTERNAL_SERVICE_KEY;
  if (!expected || typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

router.post("/emit", (req, res) => {
  if (!isValidInternalKey(req.headers["x-internal-key"])) {
    return res.status(403).json({ message: "Forbidden" });
  }

  if (!req.body || typeof req.body !== "object") {
    return res.status(400).json({ message: "Invalid request body" });
  }

  const { event, room, payload } = req.body;

  if (typeof event !== "string" || !event.trim() || RESERVED_EVENTS.has(event)) {
    return res.status(400).json({ message: "Valid event name is required" });
  }
  if (typeof room !== "string" || !room.trim()) {
    return res.status(400).json({ message: "Valid room is required" });
  }

  const io = getIO();
  io.to(room).emit(event, payload ?? {});

  return res.status(200).json({ message: "Event emitted" });
});

export default router;
