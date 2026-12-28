import axios from "axios";
import { getChannel } from "./rabbitmq";
import { findNearbyAvailableRiders } from "../models/rider";

const http = axios.create({ timeout: 5000 });

const isValidCoord = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

export const startOrderReadyConsumer = async () => {
  const channel = getChannel();
  const queueName = process.env.ORDER_READY_QUEUE || "order_ready_queue";

  console.log("Starting to consume from", queueName);

  await channel.consume(queueName, async (msg) => {
    if (!msg) return;

    try {
      const event = JSON.parse(msg.content.toString());

      if (!event || typeof event !== "object" || event.type !== "order_ready_for_rider") {
        channel.ack(msg);
        return;
      }

      if (!event.data || typeof event.data !== "object") {
        console.warn("Ignoring malformed order_ready_for_rider event");
        channel.ack(msg);
        return;
      }

      const {
        orderId,
        restaurantId,
        restaurantName,
        location,
        pickupAddress,
        dropAddress,
        distance,
        riderAmount,
      } = event.data;

      const coordinates = location?.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length < 2) {
        console.warn(`Missing location coordinates for order ${orderId}`);
        channel.ack(msg);
        return;
      }

      const rawLng = coordinates[0];
      const rawLat = coordinates[1];
      const lng = rawLng === null || rawLng === "" ? NaN : Number(rawLng);
      const lat = rawLat === null || rawLat === "" ? NaN : Number(rawLat);
      if (!isValidCoord(lat, lng)) {
        console.warn(`Invalid coordinates for order ${orderId}`);
        channel.ack(msg);
        return;
      }

      const riders = await findNearbyAvailableRiders(lat, lng, 5000);
      console.log(`Found ${riders.length} nearby riders for order ${orderId}`);

      if (riders.length === 0) {
        channel.ack(msg);
        return;
      }

      const results = await Promise.allSettled(
        riders.map((rider) =>
          http.post(
            `${process.env.REALTIME_SERVICE}/api/v1/internal/emit`,
            {
              event: "order:available",
              room: `user:${rider.userId}`,
              payload: {
                orderId,
                restaurantId,
                restaurantName: restaurantName || "Restaurant",
                location,
                pickupAddress,
                dropAddress,
                distance,
                riderAmount,
              },
            },
            {
              headers: {
                "x-internal-key": process.env.INTERNAL_SERVICE_KEY || "",
              },
            }
          )
        )
      );

      let failedCount = 0;
      for (const r of results) {
        if (r.status === "rejected") {
          failedCount += 1;
          console.error("Failed to notify rider:", r.reason?.message || r.reason);
        }
      }
      console.log(
        `Order ${orderId} notifications: ${riders.length - failedCount}/${riders.length} sent`
      );
      channel.ack(msg);
    } catch (error) {
      console.error("Error while processing RabbitMQ message:", (error as Error)?.message || error);
      channel.nack(msg, false, false);
    }
  });
};
