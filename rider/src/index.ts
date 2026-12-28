import express, { NextFunction, Request, Response } from "express";
import dotenv from "dotenv";
dotenv.config();

import dns from "dns";
dns.setDefaultResultOrder("ipv4first");

import cors from "cors";
import riderRoutes from "./routes/rider";
import connectDB, { closePool } from "./config/db";
import { closeRabbitMQ, isRabbitMQReady, startRabbitMQWithRetry } from "./config/rabbitmq";
import { startOrderReadyConsumer } from "./config/orderReadyConsumer";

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
    service: "rider-service",
    rabbitmq: isRabbitMQReady() ? "connected" : "reconnecting",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/rider", riderRoutes);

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
  console.error("Unhandled rider error:", err);
  return res.status(500).json({ message: "Internal server error" });
});

const PORT = process.env.PORT || 5002;
let server: ReturnType<typeof app.listen> | null = null;
let isShuttingDown = false;

const startServer = async () => {
  try {
    await connectDB();
    server = app.listen(PORT, () => {
      console.log(`Rider service running on port ${PORT}`);
    });
    startRabbitMQWithRetry(startOrderReadyConsumer);
  } catch (error) {
    console.error("Failed to start rider service:", error);
    process.exit(1);
  }
};

const handleGracefulShutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down rider service...`);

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
