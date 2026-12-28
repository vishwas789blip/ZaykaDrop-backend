import "dotenv/config";
import express, { NextFunction, Request, Response } from "express";
import cloudinary from "cloudinary";
import cors from "cors";
import dns from "dns";
import uploadRoutes from "./routes/cloudinary.js";

dns.setDefaultResultOrder("ipv4first");

const REQUIRED_ENV = [
  "INTERNAL_SERVICE_KEY",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
];
for (const key of REQUIRED_ENV) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

cloudinary.v2.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME as string,
  api_key: process.env.CLOUDINARY_API_KEY as string,
  api_secret: process.env.CLOUDINARY_API_SECRET as string,
});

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

app.use(express.json({ limit: "15mb" }));

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "utils-service",
    timestamp: new Date().toISOString(),
  });
});

app.use("/api", uploadRoutes);

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "Payload too large" });
  }
  console.error("Unhandled utils error:", err);
  return res.status(500).json({ message: "Internal server error" });
});

const PORT = process.env.PORT || 5003;
const server = app.listen(PORT, () => {
  console.log(`Utils service running on port ${PORT}`);
});

let isShuttingDown = false;
const handleGracefulShutdown = (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down utils service...`);
  const forceTimer = setTimeout(() => process.exit(1), 10000);
  forceTimer.unref();
  server.close(() => {
    process.exit(0);
  });
};

process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));
