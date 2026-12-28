import dotenv from "dotenv";
dotenv.config();

import dns from "dns";
dns.setDefaultResultOrder("ipv4first");

import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import mongoose from "mongoose";
import connectDB from "./config/db.js";
import authRoute from "./routes/auth.js";

const REQUIRED_ENV = ["MONGO_URI", "JWT_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
for (const key of REQUIRED_ENV) {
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
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? "ok" : "degraded",
    service: "auth-service",
    db: dbReady ? "connected" : "disconnected",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/auth", authRoute);

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  console.error("Unhandled auth error:", err);
  return res.status(500).json({ message: "Internal server error" });
});

const PORT = process.env.PORT || 5000;
let server: ReturnType<typeof app.listen> | null = null;
let isShuttingDown = false;

const startServer = async () => {
  try {
    await connectDB();
    server = app.listen(PORT, () => {
      console.log(`auth service is running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start auth service:", error);
    process.exit(1);
  }
};

const handleGracefulShutdown = (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down auth service...`);

  const forceTimer = setTimeout(() => process.exit(1), 10000);
  forceTimer.unref();

  if (server) {
    server.close(async () => {
      try {
        await mongoose.disconnect();
        console.log("MongoDB connection closed cleanly.");
      } catch (err) {
        console.error("Error disconnecting MongoDB:", err);
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));

startServer();
