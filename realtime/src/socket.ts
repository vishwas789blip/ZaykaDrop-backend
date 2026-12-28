import { Server } from "socket.io";
import http from "http";
import jwt from "jsonwebtoken";

let io: Server | null = null;

export const parseAllowedOrigins = () => {
  const raw = process.env.CLIENT_URL?.trim();
  const isWildcard = !raw || raw === "*";
  return {
    isWildcard,
    origin: isWildcard
      ? "*"
      : raw.split(",").map((s) => s.trim()).filter(Boolean),
  };
};

const SAFE_ROOM_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export const initSocket = (server: http.Server) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is missing in environment");
  }

  const { origin, isWildcard } = parseAllowedOrigins();

  io = new Server(server, {
    cors: {
      origin,
      methods: ["GET", "POST"],
      credentials: !isWildcard,
    },
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== "string" || !token) {
        return next(new Error("Unauthorized"));
      }

      const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] }) as any;
      const userId = decoded?.user?._id || decoded?.user?.id;
      if (!decoded?.user || typeof userId !== "string" || !userId) {
        return next(new Error("Invalid token"));
      }
      socket.data.user = { ...decoded.user, _id: userId };
      next();
    } catch {
      return next(new Error("Invalid token"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    if (!user?._id) {
      socket.disconnect();
      return;
    }

    const userId: string = user._id;
    socket.join(`user:${userId}`);

    if (user.role === "rider") {
      socket.join(`rider:${userId}`);
    }

    socket.on("join_restaurant", (payload: unknown) => {
      if (!payload || typeof payload !== "object") return;
      const { restaurantId } = payload as { restaurantId?: unknown };
      if (
        user.role !== "seller" ||
        typeof restaurantId !== "string" ||
        !SAFE_ROOM_ID_RE.test(restaurantId)
      ) {
        return;
      }
      if (user.restaurantId && String(user.restaurantId) !== restaurantId) {
        return;
      }
      socket.join(`restaurant:${restaurantId}`);
    });

    socket.on("join_order_room", (room: unknown) => {
      if (typeof room !== "string") return;
      if (room.startsWith("order_") || room.startsWith("order:")) {
        const orderId = room.slice(6);
        if (SAFE_ROOM_ID_RE.test(orderId)) {
          socket.join(room);
        }
      }
    });

    socket.on("leave_order_room", (room: unknown) => {
      if (typeof room !== "string") return;
      if (room.startsWith("order_") || room.startsWith("order:")) {
        const orderId = room.slice(6);
        if (SAFE_ROOM_ID_RE.test(orderId)) {
          socket.leave(room);
        }
      }
    });

    socket.on("rider:location-update", (payload: unknown) => {
      if (user.role !== "rider" || !payload || typeof payload !== "object") return;
      const { userId: targetUserId, orderId, latitude, longitude } = payload as {
        userId?: unknown;
        orderId?: unknown;
        latitude?: unknown;
        longitude?: unknown;
      };

      if (
        typeof latitude !== "number" ||
        typeof longitude !== "number" ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return;
      }

      const validOrderId =
        typeof orderId === "string" && SAFE_ROOM_ID_RE.test(orderId) ? orderId : undefined;
      const eventPayload = validOrderId
        ? { orderId: validOrderId, latitude, longitude }
        : { latitude, longitude };

      if (validOrderId) {
        io?.to(`order_${validOrderId}`).emit("rider:location-update", eventPayload);
      } else if (typeof targetUserId === "string" && SAFE_ROOM_ID_RE.test(targetUserId)) {
        io?.to(`user:${targetUserId}`).emit("rider:location-update", eventPayload);
      }
    });
  });
};

export const getIO = () => {
  if (!io) throw new Error("Socket not initialized");
  return io;
};

export const closeSocket = (): Promise<void> => {
  return new Promise((resolve) => {
    if (!io) return resolve();
    io.close(() => resolve());
  });
};
