import { Request, Response, NextFunction } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import { IUser } from "../models/user.js";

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

    const userId = decodedValue?.user?._id || decodedValue?.user?.id;
    if (!decodedValue?.user || typeof userId !== "string" || !userId) {
      res.status(401).json({ message: "Invalid token" });
      return;
    }

    req.user = decodedValue.user;
    next();
  } catch (error: any) {
    if (error?.name === "TokenExpiredError") {
      res.status(401).json({ message: "Session expired, please login again", code: "TOKEN_EXPIRED" });
      return;
    }
    res.status(401).json({ message: "Unauthorized, invalid token" });
  }
};
