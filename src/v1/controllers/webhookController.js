import twilio from "twilio";
import EmergencyAlert from "../../models/EmergencyAlert.js";
import NotificationDelivery from "../../models/NotificationDelivery.js";
import { env } from "../../config/env.js";
import { settleAlert } from "../../workers/handlers/emergency.js";

const FINAL = { delivered: "delivered", undelivered: "failed", failed: "failed" };

/** POST /webhooks/twilio/sms-status — Twilio's delivery receipts. Only here does an SMS become "delivered". */
export async function twilioSmsStatus(req, res) {
  if (!env.publicApiUrl || !env.twilioAuthToken) return res.status(503).json({ title: "Delivery receipts are not configured" });
  const url = `${env.publicApiUrl}/webhooks/twilio/sms-status`;
  const valid = twilio.validateRequest(env.twilioAuthToken, req.get("X-Twilio-Signature") || "", url, req.body || {});
  if (!valid) return res.status(403).json({ title: "Invalid signature" });

  const { MessageSid: sid, MessageStatus: raw, ErrorCode: errorCode } = req.body;
  const status = FINAL[raw];
  if (!sid || !status) return res.status(204).end(); // intermediate states (queued, sent...) change nothing

  const reason = status === "failed" ? `twilio_${errorCode || raw}` : "";
  // Never downgrade a delivered message because of an out-of-order receipt.
  const alert = await EmergencyAlert.findOneAndUpdate(
    { "recipients.channels": { $elemMatch: { providerRef: sid, status: { $ne: "delivered" } } } },
    { $set: { "recipients.$[].channels.$[c].status": status, "recipients.$[].channels.$[c].reason": reason, "recipients.$[].channels.$[c].updatedAt": new Date() } },
    { arrayFilters: [{ "c.providerRef": sid, "c.status": { $ne: "delivered" } }], new: true },
  );
  if (alert) await settleAlert(alert._id, { late: true });
  await NotificationDelivery.updateOne({ providerRef: sid, status: { $ne: "delivered" } }, { $set: { status, reason } });
  return res.status(204).end();
}
