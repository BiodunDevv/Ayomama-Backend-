import Account from "../models/Account.js";
import ChatMessageV1 from "../models/ChatMessageV1.js";
import MedicationReminder from "../models/MedicationReminder.js";
import NotificationDelivery from "../models/NotificationDelivery.js";
import NotificationToken from "../models/NotificationToken.js";
import { emitEvent } from "../messaging/outbox.js";
import { publishDueBlogs } from "../v1/services/blog.js";
import { getTimeZone, nextDoseAfter } from "../v1/services/dates.js";

const STALE_DOSE_MS = 2 * 3600_000; // a dose reminder that is 2h+ late (worker was down) is dropped, not sent as if it were on time
const RECEIPT_MIN_AGE_MS = 15 * 60_000;
const RECEIPT_GIVE_UP_MS = 24 * 3600_000;
const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";

// The reminder's own zone wins; otherwise the mother's notification zone.
async function zoneOf(r, cache) {
  if (r.timeZone) return r.timeZone;
  if (!cache.has(String(r.mother))) cache.set(String(r.mother), await getTimeZone(r.mother));
  return cache.get(String(r.mother));
}

/** Computes nextDoseAt for reminders that are new or were edited (their schedule was reset to null). */
export async function scheduleMissing(now = new Date()) {
  const tzCache = new Map();
  let count = 0;
  for (;;) {
    const r = await MedicationReminder.findOneAndUpdate(
      {
        enabled: true, deletedAt: null, timeOfDay: { $ne: "" },
        $or: [
          { scheduledAt: null }, // new or edited
          // self-heal: a worker died between claiming a dose and writing the next one (finished reminders are not retried)
          { nextDoseAt: null, scheduledAt: { $lt: new Date(now - 10 * 60_000) }, $or: [{ endDate: null }, { endDate: { $gte: now } }] },
        ],
      },
      { $set: { scheduledAt: now } }, // claim first so concurrent workers don't double-work
      { new: true },
    ).lean();
    if (!r) break;
    const next = nextDoseAfter(r, await zoneOf(r, tzCache), now);
    await MedicationReminder.updateOne({ _id: r._id, scheduledAt: now }, { $set: { nextDoseAt: next } });
    count += 1;
  }
  return count;
}

/** Fires every dose that is due. Atomic claim + dedupeKey: running it twice or on two workers sends once. */
export async function fireDueDoses(now = new Date()) {
  const tzCache = new Map();
  let fired = 0;
  for (;;) {
    const r = await MedicationReminder.findOneAndUpdate(
      { enabled: true, deletedAt: null, nextDoseAt: { $ne: null, $lte: now } },
      { $set: { nextDoseAt: null, scheduledAt: now } }, // placeholder, replaced below; stops a second claimer
      { new: false, sort: { nextDoseAt: 1 } },
    ).lean();
    if (!r) break;
    const due = new Date(r.nextDoseAt);
    const next = nextDoseAfter(r, await zoneOf(r, tzCache), now);
    await MedicationReminder.updateOne({ _id: r._id, scheduledAt: now }, { $set: { nextDoseAt: next } });
    if (now - due > STALE_DOSE_MS) continue;
    await emitEvent("notification.requested", {
      recipientAccountIds: [String(r.mother)], category: "medication", title: "Medication reminder",
      body: `It's time for your ${r.timeOfDay} reminder.`, // generic on purpose: drug names stay out of lock screens
      data: { type: "medication_dose", reminderId: String(r._id), scheduledFor: due.toISOString() },
    }, { dedupeKey: `dose:${r._id}:${due.toISOString()}` });
    fired += 1;
  }
  return fired;
}

let receiptFetch = (ids) => fetch(EXPO_RECEIPTS_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ ids }), signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
export function setReceiptFetcher(fn) { receiptFetch = fn; } // tests only

/** Expo tells us hours later whether a push really reached the device. Only then does a push become `delivered`. */
export async function pollPushReceipts(now = new Date()) {
  const deliveries = await NotificationDelivery.find({
    channel: "push", status: "accepted", "tickets.0": { $exists: true },
    lastAttemptAt: { $lte: new Date(now - RECEIPT_MIN_AGE_MS) },
  }).limit(500).lean();
  if (!deliveries.length) return 0;

  let receipts;
  try {
    receipts = (await receiptFetch([...new Set(deliveries.flatMap((d) => d.tickets.map((t) => t.id)))]))?.data || {};
  } catch (_error) {
    return 0; // try again next tick
  }
  let settled = 0;
  for (const d of deliveries) {
    const rs = d.tickets.map((t) => ({ ticket: t, receipt: receipts[t.id] }));
    if (rs.some((x) => !x.receipt)) {
      if (now - d.lastAttemptAt > RECEIPT_GIVE_UP_MS) { await NotificationDelivery.updateOne({ _id: d._id, status: "accepted" }, { $set: { status: "unknown", reason: "no_receipt_after_24h" } }); settled += 1; }
      continue;
    }
    for (const { ticket, receipt } of rs) {
      if (receipt.status !== "ok" && receipt.details?.error === "DeviceNotRegistered") await NotificationToken.updateOne({ expoPushToken: ticket.token }, { $set: { enabled: false } });
    }
    const anyOk = rs.some((x) => x.receipt.status === "ok");
    const reason = anyOk ? "" : String(rs[0].receipt.details?.error || rs[0].receipt.message || "push_error").slice(0, 100);
    await NotificationDelivery.updateOne({ _id: d._id, status: "accepted" }, { $set: { status: anyOk ? "delivered" : "failed", reason, receiptCheckedAt: now } });
    settled += 1;
  }
  return settled;
}

/** Deletes chat history older than each user's retention choice (default 365 days; null = keep). */
export async function purgeExpiredChats(now = new Date()) {
  let deleted = 0;
  for (const days of [7, 30, 90, 365]) {
    const owners = await Account.find(days === 365 ? { $or: [{ chatRetentionDays: 365 }, { chatRetentionDays: { $exists: false } }] } : { chatRetentionDays: days }).select("_id").lean();
    for (let i = 0; i < owners.length; i += 1000) {
      const r = await ChatMessageV1.deleteMany({ account: { $in: owners.slice(i, i + 1000).map((o) => o._id) }, createdAt: { $lt: new Date(now - days * 86_400_000) } });
      deleted += r.deletedCount;
    }
  }
  return deleted;
}

/** One loop for all periodic work. Safe to run on several workers: every step claims atomically. */
export function startScheduler({ intervalMs = 30_000, receiptEveryMs = 5 * 60_000 } = {}) {
  let running = false;
  let lastReceipts = 0;
  let lastPurge = 0;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await scheduleMissing();
      await fireDueDoses();
      await publishDueBlogs();
      if (Date.now() - lastPurge >= 24 * 3600_000) { lastPurge = Date.now(); await purgeExpiredChats(); }
      if (Date.now() - lastReceipts >= receiptEveryMs) { lastReceipts = Date.now(); await pollPushReceipts(); }
    } catch (error) {
      console.error("[scheduler] tick failed:", error.message);
    } finally { running = false; }
  };
  const timer = setInterval(tick, intervalMs);
  tick();
  return async function stop() {
    clearInterval(timer);
    while (running) await new Promise((r) => setTimeout(r, 20));
  };
}
