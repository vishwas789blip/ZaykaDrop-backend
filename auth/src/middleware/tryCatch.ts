import { Request, Response, RequestHandler, NextFunction } from "express";

const tryCatch = (handler: RequestHandler): RequestHandler => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res, next);
    } catch (err) {
      console.error("Auth request error:", err);
      if (res.headersSent) {
        return next(err);
      }
      res.status(500).json({ message: "Internal server error" });
    }
  };
};

export default tryCatch;
