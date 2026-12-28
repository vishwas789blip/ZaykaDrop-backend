import amqp from "amqplib";

let connection: amqp.ChannelModel | null = null;
let channel: amqp.Channel | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelayMs = 1000;
let connecting = false;
let closing = false;

const MAX_RETRY_DELAY_MS = 30000;

const scheduleReconnect = (onReconnect?: () => Promise<void>) => {
  if (closing || reconnectTimer) return;
  const delay = retryDelayMs;
  retryDelayMs = Math.min(retryDelayMs * 2, MAX_RETRY_DELAY_MS);
  console.warn(`Rider RabbitMQ reconnecting in ${delay}ms...`);
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    try {
      await connectRabbitMQ(onReconnect);
    } catch (err) {
      console.error("Rider RabbitMQ reconnect failed:", (err as Error)?.message || err);
      scheduleReconnect(onReconnect);
    }
  }, delay);
  reconnectTimer.unref();
};

export const connectRabbitMQ = async (
  onReconnect?: () => Promise<void>
): Promise<void> => {
  if (closing || connecting) return;
  const url = process.env.RABBITMQ_URL;
  if (!url) {
    throw new Error("RABBITMQ_URL is not defined");
  }

  connecting = true;
  let newConn: amqp.ChannelModel | null = null;
  try {
    const queue = process.env.ORDER_READY_QUEUE || "order_ready_queue";
    newConn = await amqp.connect(url);

    newConn.on("error", (err) => {
      console.error("Rider RabbitMQ connection error:", err.message || err);
    });

    newConn.on("close", () => {
      channel = null;
      connection = null;
      if (!closing) {
        scheduleReconnect(onReconnect);
      }
    });

    const newChannel = await newConn.createChannel();
    newChannel.on("error", (err) => {
      console.error("Rider RabbitMQ channel error:", err.message || err);
    });
    newChannel.on("close", () => {
      channel = null;
      if (!closing && connection) {
        scheduleReconnect(onReconnect);
      }
    });

    await newChannel.assertQueue(queue, { durable: true });
    await newChannel.prefetch(10);

    connection = newConn;
    channel = newChannel;

    if (onReconnect) {
      await onReconnect();
    }

    retryDelayMs = 1000;
    console.log("RabbitMQ queue ready:", queue);
  } catch (err) {
    channel = null;
    connection = null;
    if (newConn) {
      try {
        await newConn.close();
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  } finally {
    connecting = false;
  }
};

export const startRabbitMQWithRetry = (onReconnect?: () => Promise<void>): void => {
  connectRabbitMQ(onReconnect).catch((err) => {
    console.error("Initial Rider RabbitMQ connect failed:", (err as Error)?.message || err);
    scheduleReconnect(onReconnect);
  });
};

export const isRabbitMQReady = (): boolean => channel !== null;

export const getChannel = () => {
  if (!channel) {
    throw new Error("RabbitMQ channel not initialized");
  }
  return channel;
};

export const closeRabbitMQ = async (): Promise<void> => {
  closing = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    if (channel) {
      await channel.close();
      channel = null;
    }
  } catch {
    // ignore close error
  }
  try {
    if (connection) {
      await connection.close();
      connection = null;
    }
  } catch {
    // ignore close error
  }
};
