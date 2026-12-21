import amqp from "amqplib";

let channel: amqp.Channel | null = null;
let reconnecting = false;

export const connectRabbitMQ = async () => {
  const url = process.env.RABBITMQ_URL;
  if (!url) {
    throw new Error("RABBITMQ_URL is not defined");
  }

  const queue = process.env.ORDER_READY_QUEUE || "order_ready_queue";
  const connection = await amqp.connect(url);

  connection.on("error", (err) => {
    console.error("Restaurant RabbitMQ connection error:", err.message || err);
  });

  connection.on("close", () => {
    console.warn("Restaurant RabbitMQ connection closed — scheduling reconnect...");
    channel = null;
    if (reconnecting) return;
    reconnecting = true;
    setTimeout(async () => {
      reconnecting = false;
      try {
        await connectRabbitMQ();
      } catch (err) {
        console.error("Restaurant RabbitMQ reconnect failed:", err);
      }
    }, 5000);
  });

  channel = await connection.createChannel();

  await channel.assertQueue(queue, {
    durable: true,
  });

  console.log("Restaurant RabbitMQ queue ready:", queue);
};

export const getChannel = () => {
  if (!channel) {
    throw new Error("RabbitMQ channel not initialized");
  }

  return channel;
};
