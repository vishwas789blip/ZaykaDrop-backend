import express from "express";
import { isAuth, isInternal, isSeller } from "../middleware/isAuth.js";
import {
  createOrder,
  fetchOrderForPayment,
  fetchRestaurantOrders,
  fetchSingleOrder,
  getMyOrders,
  updateOrderStatus,
  assignRiderToOrder,
  getCurrentOrdersForRider,
  getRiderOrderHistory,
  updateOrderStatusRider,
  markOrderPaid,
} from "../controller/order.js";

const router = express.Router();

router.post("/new", isAuth, createOrder);
router.post("/mark-paid", isInternal, markOrderPaid);
router.get("/payment/:id", isInternal, fetchOrderForPayment);
router.get("/my", isAuth, getMyOrders);
router.get("/single/:id", isAuth, fetchSingleOrder);
router.put("/assign/rider", isInternal, assignRiderToOrder);
router.get("/current/rider", isInternal, getCurrentOrdersForRider);
router.get("/history/rider", isInternal, getRiderOrderHistory);
router.put("/update/status/rider", isInternal, updateOrderStatusRider);
router.get("/:restaurantId", isAuth, isSeller, fetchRestaurantOrders);
router.put("/:orderId", isAuth, isSeller, updateOrderStatus);

export default router;
