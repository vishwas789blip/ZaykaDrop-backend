import express from "express";
import { isAuth, isInternal, isRider } from "../middleware/isAuth";
import uploadFile from "../middleware/multer";
import {
  fetchMyProfile,
  toggleAvailability,
  addRiderProfile,
  acceptOrder,
  updateOrderStatusRider,
  fetchCurrentOrders,
  setRiderAvailable,
  updateLocation,
  fetchOrderHistory,
  getEarnings,
} from "../controller/rider";

const router = express.Router();

router.post("/new", isAuth, isRider, uploadFile, addRiderProfile);
router.get("/myprofile", isAuth, isRider, fetchMyProfile);
router.patch("/toggle-availability", isAuth, isRider, toggleAvailability);
router.patch("/location", isAuth, isRider, updateLocation);
router.get("/earnings", isAuth, isRider, getEarnings);
router.post("/accept/:orderId", isAuth, isRider, acceptOrder);
router.get("/order/current-orders", isAuth, isRider, fetchCurrentOrders);
router.get("/order/history", isAuth, isRider, fetchOrderHistory);
router.put("/order/update-status/:orderId", isAuth, isRider, updateOrderStatusRider);
router.put("/set-available", isInternal, setRiderAvailable);

export default router;
