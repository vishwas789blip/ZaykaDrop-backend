import dotenv from "dotenv";
dotenv.config();

import dns from "dns";
dns.setDefaultResultOrder("ipv4first");

import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import resturentRoutes from "./routes/Restaurant.js";
import MenuRoutes from "./routes/MenuItems.js";
import cartRoutes from "./routes/cart.js";
import addressRoutes from "./routes/address.js";
import orderRoutes from "./routes/order.js";
import connectDB, { closePool } from "./config/db.js";
import { closeRabbitMQ, isRabbitMQReady, startRabbitMQWithRetry } from "./config/rabbitmq.js";

for (const key of ["JWT_SECRET", "INTERNAL_SERVICE_KEY"]) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const rawClientUrl = process.env.CLIENT_URL?.trim();
const isWildcard = !rawClientUrl || rawClientUrl === "*";
const allowedOrigins = isWildcard
  ? "*"
  : rawClientUrl.split(",").map((s) => s.trim()).filter(Boolean);

const app = express();

app.use(
  cors({
    origin: allowedOrigins,
    credentials: !isWildcard,
  })
);

app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "restaurant-service",
    rabbitmq: isRabbitMQReady() ? "connected" : "reconnecting",
    timestamp: new Date().toISOString(),
  });
});

const PORT = process.env.PORT || 5001;

app.use("/api/restaurant", resturentRoutes);
app.use("/api/menu", MenuRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/address", addressRoutes);
app.use("/api/order", orderRoutes);

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  if (err?.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ message: "Image must be 5 MB or smaller" });
  }
  if (typeof err?.message === "string" && err.message.includes("Only JPEG, PNG, and WebP")) {
    return res.status(400).json({ message: err.message });
  }
  console.error("Unhandled restaurant error:", err);
  return res.status(500).json({ message: "Internal server error" });
});

let server: ReturnType<typeof app.listen> | null = null;
let isShuttingDown = false;

const startServer = async () => {
  try {
    await connectDB();
    server = app.listen(PORT, () => {
      console.log(`Restaurant service is running on port ${PORT}`);
    });
    startRabbitMQWithRetry();
  } catch (error) {
    console.error("Failed to start restaurant service:", error);
    process.exit(1);
  }
};

const handleGracefulShutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down restaurant service...`);

  const forceTimer = setTimeout(() => process.exit(1), 10000);
  forceTimer.unref();

  await closeRabbitMQ();

  if (server) {
    server.close(async () => {
      try {
        await closePool();
        console.log("PostgreSQL pool closed cleanly.");
      } catch (err) {
        console.error("Error closing PostgreSQL pool:", err);
      }
      process.exit(0);
    });
  } else {
    try {
      await closePool();
    } catch {
      // ignore
    }
    process.exit(0);
  }
};

process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));

startServer();
