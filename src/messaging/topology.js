import { env } from "../config/env.js";

const p = env.queuePrefix ? `${env.queuePrefix}.` : "";

export const EXCHANGES = {
  events: `${p}ayomama.events`, // topic: domain events + commands, routed by key
  retry: `${p}ayomama.retry`, // direct: returns delayed messages to their own queue
};

// Retry delays (ms): attempt 1 -> 5s, 2 -> 30s, 3 -> 5min. After that: dead-letter queue.
export const RETRY_TIERS = [5_000, 30_000, 300_000];
export const MAX_ATTEMPTS = RETRY_TIERS.length + 1;

/**
 * Every consumer queue. `keys` are topic binding keys.
 * `priority` queues are consumed first-come with a higher x-max-priority.
 */
export const QUEUES = {
  notificationsDispatch: { name: `${p}notifications.dispatch`, keys: ["notification.requested"] },
  deliveryPush: { name: `${p}delivery.push`, keys: ["delivery.push"] },
  deliveryEmail: { name: `${p}delivery.email`, keys: ["delivery.email"] },
  deliverySms: { name: `${p}delivery.sms`, keys: ["delivery.sms"] },
  emergencyDispatch: { name: `${p}emergency.dispatch`, keys: ["emergency.alert.requested", "emergency.delivery.*"], priority: true },
  remindersDue: { name: `${p}reminders.due`, keys: ["reminder.due"] },
};

export const retryQueueName = (queue, tier) => `${queue}.retry.${tier + 1}`;
export const deadLetterQueueName = (queue) => `${queue}.dlq`;

export async function assertTopology(channel) {
  await channel.assertExchange(EXCHANGES.events, "topic", { durable: true });
  await channel.assertExchange(EXCHANGES.retry, "direct", { durable: true });

  for (const queue of Object.values(QUEUES)) {
    await channel.assertQueue(queue.name, {
      durable: true,
      ...(queue.priority ? { arguments: { "x-max-priority": 9 } } : {}),
    });
    for (const key of queue.keys) await channel.bindQueue(queue.name, EXCHANGES.events, key);

    // Delay queues: no consumers; expired messages are dead-lettered back to the main queue.
    await channel.bindQueue(queue.name, EXCHANGES.retry, queue.name);
    for (let tier = 0; tier < RETRY_TIERS.length; tier += 1) {
      await channel.assertQueue(retryQueueName(queue.name, tier), {
        durable: true,
        arguments: {
          "x-message-ttl": RETRY_TIERS[tier],
          "x-dead-letter-exchange": EXCHANGES.retry,
          "x-dead-letter-routing-key": queue.name,
        },
      });
    }
    await channel.assertQueue(deadLetterQueueName(queue.name), { durable: true });
  }
}
