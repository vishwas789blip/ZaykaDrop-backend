import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";

export interface IUser {
  _id: string;
  name: string;
  email: string;
  image: string;
  role: "customer" | "rider" | "seller" | "admin";
  restaurantId?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: IUser | null;
}

export const isAuth = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      res.status(401).json({ message: "No token provided" });
      return;
    }

    const token = authHeader.split(" ")[1];
    if (!token) {
      res.status(401).json({ message: "No token provided" });
      return;
    }

    const secret = process.env.JWT_SECRET;
    if (!secret) {
      res.status(500).json({ message: "Internal server error" });
      return;
    }

    const decodedValue = jwt.verify(token, secret, {
      algorithms: ["HS256"],
    }) as JwtPayload;

    const userData = decodedValue?.user;
    const userId = userData?._id || userData?.id;
    if (!userData || typeof userId !== "string" || !userId) {
      res.status(401).json({ message: "Invalid token" });
      return;
    }

    req.user = {
      ...userData,
      _id: userId,
    } as IUser;
    next();
  } catch (error: any) {
    if (error?.name === "TokenExpiredError") {
      res.status(401).json({ message: "Session expired, please login again", code: "TOKEN_EXPIRED" });
      return;
    }
    res.status(401).json({ message: "Unauthorized, invalid token" });
  }
};

export const isSeller = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  const user = req.user;
  if (!user) {
    res.status(401).json({ message: "Unauthorized" });
    return;
  }
  if (user.role !== "seller") {
    res.status(403).json({ message: "Access denied: Sellers only" });
    return;
  }
  next();
};

export const isInternal = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const expected = process.env.INTERNAL_SERVICE_KEY;
  const provided = req.headers["x-internal-key"];
  if (!expected || typeof provided !== "string") {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  next();
};
