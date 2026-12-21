import amqp from "amqplib";

let channel: amqp.Channel | null = null;
let reconnecting = false;

export const connectRabbitMQ = async (onReconnect?: () => Promise<void>) => {
  if (!process.env.RABBITMQ_URL) {
    throw new Error("RABBITMQ_URL is not defined");
  }

  const queue = process.env.ORDER_READY_QUEUE || "order_ready_queue";
  const connection = await amqp.connect(process.env.RABBITMQ_URL);

  connection.on("error", (err) => {
    console.error("Rider RabbitMQ connection error:", err.message || err);
  });

  connection.on("close", () => {
    console.warn("Rider RabbitMQ connection closed — scheduling reconnect...");
    channel = null;
    if (reconnecting) return;
    reconnecting = true;
    setTimeout(async () => {
      reconnecting = false;
      try {
        await connectRabbitMQ(onReconnect);
        if (onReconnect) await onReconnect();
      } catch (err) {
        console.error("Rider RabbitMQ reconnect failed:", err);
      }
    }, 5000);
  });

  channel = await connection.createChannel();

  await channel.assertQueue(queue, {
    durable: true,
  });

  console.log("RabbitMQ queue ready:", queue);
};

export const getChannel = () => {
  if (!channel) {
    throw new Error("RabbitMQ channel not initialized");
  }

  return channel;
};
