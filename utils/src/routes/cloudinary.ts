import crypto from "crypto";
import express from "express";
import cloudinary from "cloudinary";

const router = express.Router();

const DATA_URI_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

const isValidInternalKey = (provided: unknown): boolean => {
  const expected = process.env.INTERNAL_SERVICE_KEY;
  if (!expected || typeof provided !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

router.post("/upload", async (req, res) => {
  if (!isValidInternalKey(req.headers["x-internal-key"])) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

  try {
    if (!req.body || typeof req.body !== "object") {
      res.status(400).json({ error: "Invalid request body" });
      return;
    }

    const { buffer } = req.body;
    if (!buffer || typeof buffer !== "string" || !DATA_URI_IMAGE_RE.test(buffer)) {
      res.status(400).json({ error: "Valid base64 image data URI is required" });
      return;
    }

    const result = await cloudinary.v2.uploader.upload(buffer, {
      folder: "zaykadrop",
      resource_type: "image",
      timeout: 15000,
    });

    res.json({ url: result.secure_url });
  } catch (error) {
    console.error("Cloudinary upload error:", error);
    res.status(500).json({ error: "Upload failed" });
  }
});

export default router;
