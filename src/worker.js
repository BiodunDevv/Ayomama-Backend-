import { env } from "./config/env.js";
import connectDB from "./utils/db.js";
import mongoose from "mongoose";
import { closeConnection } from "./messaging/connection.js";
import { startOutboxRelay } from "./messaging/relay.js";
import { startConsumer } from "./messaging/consumer.js";
import { QUEUES } from "./messaging/topology.js";
import { startScheduler } from "./workers/scheduler.js";
import { handleEmergencyAlert } from "./workers/handlers/emergency.js";
import { handleReminderDue } from "./workers/handlers/reminders.js";
import { handleNotificationRequested, makeDeliveryHandler } from "./workers/handlers/notifications.js";

/** Starts the relay and every consumer. Returns a stop() that drains cleanly. */
export async function startWorker() {
  const stops = [];
  stops.push(await startOutboxRelay());
  stops.push(await startConsumer(QUEUES.notificationsDispatch.name, handleNotificationRequested));
  stops.push(await startConsumer(QUEUES.deliveryPush.name, makeDeliveryHandler("push")));
  stops.push(await startConsumer(QUEUES.deliveryEmail.name, makeDeliveryHandler("email")));
  stops.push(await startConsumer(QUEUES.deliverySms.name, makeDeliveryHandler("sms")));
  stops.push(await startConsumer(QUEUES.remindersDue.name, handleReminderDue));
  stops.push(await startConsumer(QUEUES.emergencyDispatch.name, handleEmergencyAlert, { prefetch: 5 }));

  stops.push(startScheduler()); // dose reminders + push receipts

  return async function stop() {
    for (const stopFn of stops.reverse()) await stopFn();
    await closeConnection();
  };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  (async () => {
    await connectDB();
    const stop = await startWorker();
    console.log(`[worker] started (${env.nodeEnv})`);
    const shutdown = async (signal) => {
      console.log(`[worker] ${signal} received, draining`);
      await stop();
      await mongoose.disconnect();
      process.exit(0);
    };
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));
  })().catch((error) => {
    console.error("[worker] failed to start:", error.message);
    process.exit(1);
  });
}
