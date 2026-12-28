import { getChannel } from "./rabbitmq.js";

export const publishEvent = (
  queueName: string,
  type: string,
  data: any
): boolean => {
  const channel = getChannel();
  const sent = channel.sendToQueue(
    queueName,
    Buffer.from(JSON.stringify({ type, data })),
    { persistent: true }
  );
  if (!sent) {
    console.warn(`RabbitMQ write buffer full for queue ${queueName}, event=${type}`);
  }
  return sent;
};
