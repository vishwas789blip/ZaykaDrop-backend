import "dotenv/config";
import express, { NextFunction, Request, Response } from "express";
import http from "http";
import cors from "cors";
import dns from "dns";
import { closeSocket, initSocket, parseAllowedOrigins } from "./socket.js";
import internalRoute from "./routes/internal.js";

dns.setDefaultResultOrder("ipv4first");

for (const key of ["JWT_SECRET", "INTERNAL_SERVICE_KEY"]) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const { origin, isWildcard } = parseAllowedOrigins();
const app = express();

app.use(
  cors({
    origin,
    credentials: !isWildcard,
  })
);

app.use(express.json({ limit: "1mb" }));

app.use("/api/v1/internal", internalRoute);

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    service: "realtime-service",
    timestamp: new Date().toISOString(),
  });
});

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }
  console.error("Unhandled realtime error:", err);
  return res.status(500).json({ message: "Internal server error" });
});

const server = http.createServer(app);
initSocket(server);

const PORT = process.env.PORT || 5004;

server.listen(PORT, () => {
  console.log(`Realtime service running on port ${PORT}`);
});

let isShuttingDown = false;
const handleGracefulShutdown = async (signal: string) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down realtime service...`);

  const forceTimer = setTimeout(() => process.exit(1), 5000);
  forceTimer.unref();

  await closeSocket();
  server.close(() => {
    process.exit(0);
  });
};

process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));
process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));
