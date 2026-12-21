import express from "express";
import { getIO } from "../socket.js";

const router = express.Router();

router.post("/emit", (req, res) => {
  const internalKey = process.env.INTERNAL_SERVICE_KEY;
  if (!internalKey || req.headers["x-internal-key"] !== internalKey) {
    return res.status(403).json({ message: "Forbidden" });
  }

  const { event, room, payload } = req.body;

  if (!event || !room) {
    return res.status(400).json({ message: "event and room are required" });
  }

  const io = getIO();

  console.log(`Emitting event "${event}" to room "${room}"`);

  io.to(room).emit(event, payload ?? {});

  return res.status(200).json({ message: "Event emitted" });
});

export default router;