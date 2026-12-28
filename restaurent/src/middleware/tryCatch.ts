import { Response, NextFunction } from "express";
import { AuthenticatedRequest } from "./isAuth.js";

type AsyncHandler = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => Promise<any>;

const tryCatch = (handler: AsyncHandler) => {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      console.error("Restaurant request error:", err);
      if (res.headersSent) {
        return next(err);
      }
      res.status(500).json({ message: "Internal server error" });
    }
  };
};

export default tryCatch;
export { tryCatch };
