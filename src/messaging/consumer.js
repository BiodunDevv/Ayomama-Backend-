import ProcessedMessage from "../models/ProcessedMessage.js";
import { getConnection } from "./connection.js";
import { EXCHANGES, MAX_ATTEMPTS, RETRY_TIERS, deadLetterQueueName, retryQueueName } from "./topology.js";

export class PermanentError extends Error {} // do not retry: straight to the DLQ

/**
 * Consume `queue` with `handler(payload, { messageId, attempt, type })`.
 * - at-least-once from the broker + (consumer, messageId) dedupe => effectively once
 * - transient failures retry on 5s / 30s / 5min delay queues, then go to `<queue>.dlq`
 */
export async function startConsumer(queue, handler, { prefetch = 10, name = queue } = {}) {
  const connection = await getConnection();
  const channel = await connection.createChannel();
  await channel.prefetch(prefetch);

  let inFlight = 0;
  const { consumerTag } = await channel.consume(queue, async (msg) => {
    if (!msg) return;
    inFlight += 1;
    try {
      await process(msg);
    } catch (_closed) {
      // channel went away mid-message (shutdown / connection loss): the broker redelivers the unacked message
    } finally {
      inFlight -= 1;
    }
  });

  async function process(msg) {
    const messageId = msg.properties.messageId || `${queue}:${msg.fields.deliveryTag}`;
    const attempt = Number(msg.properties.headers?.["x-attempt"] || 1);

    try {
      if (await ProcessedMessage.exists({ consumer: name, messageId })) {
        return channel.ack(msg);
      }
      const payload = JSON.parse(msg.content.toString("utf8"));
      await handler(payload, { messageId, attempt, type: msg.fields.routingKey });
      await ProcessedMessage.updateOne({ consumer: name, messageId }, { $setOnInsert: { processedAt: new Date() } }, { upsert: true });
      channel.ack(msg);
    } catch (error) {
      const permanent = error instanceof PermanentError || error instanceof SyntaxError;
      const options = {
        persistent: true,
        contentType: msg.properties.contentType,
        messageId,
        priority: msg.properties.priority,
        headers: { ...msg.properties.headers, "x-attempt": attempt + 1, "x-last-error": String(error.message).slice(0, 300) },
      };
      try {
        if (permanent || attempt >= MAX_ATTEMPTS) {
          channel.sendToQueue(deadLetterQueueName(queue), msg.content, options);
          console.error(`[consumer:${name}] dead-lettered ${messageId}: ${error.message}`);
        } else {
          const tier = Math.min(attempt - 1, RETRY_TIERS.length - 1);
          channel.sendToQueue(retryQueueName(queue, tier), msg.content, options);
        }
        channel.ack(msg);
      } catch (_publishError) {
        channel.nack(msg, false, true); // could not reroute: let the broker redeliver
      }
    }
  }

  return async function stop() {
    await channel.cancel(consumerTag).catch(() => {});
    const deadline = Date.now() + 10_000; // let running handlers finish and ack before closing
    while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    await channel.close().catch(() => {});
  };
}

export { EXCHANGES };
