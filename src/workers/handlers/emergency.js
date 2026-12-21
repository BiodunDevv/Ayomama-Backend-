import mongoose from "mongoose";
import EmergencyAlert from "../../models/EmergencyAlert.js";
import EmergencyContact from "../../models/EmergencyContact.js";
import MotherProfile from "../../models/MotherProfile.js";
import { PermanentError } from "../../messaging/consumer.js";
import { emitEvent } from "../../messaging/outbox.js";
import { MAX_ATTEMPTS } from "../../messaging/topology.js";
import { getProviders, TransientProviderError } from "../providers.js";

const OK = new Set(["accepted", "delivered"]);

/** completed = every contact has a channel the provider accepted/confirmed; failed = none do. */
export function computeAlertStatus(alert) {
  const reached = alert.recipients.map((r) => r.channels.some((c) => OK.has(c.status)));
  if (reached.every(Boolean)) return "completed";
  return reached.some(Boolean) ? "partial_failure" : "failed";
}

const mapsLink = (l) => (l?.latitude != null && l?.longitude != null ? `https://maps.google.com/?q=${l.latitude},${l.longitude}` : "");

function buildMessage(name, phone, alert) {
  const who = name || "Someone you know";
  const lines = [`${who} needs help urgently and asked AYOMAMA to alert you.`];
  if (alert.message) lines.push(`Message: ${alert.message}`);
  if (mapsLink(alert.location)) lines.push(`Location: ${mapsLink(alert.location)}`);
  lines.push(phone ? `Please call ${who} now on ${phone}.` : `Please contact ${who} now.`);
  return lines.join(" ");
}

const setChannel = (alertId, recipientId, channel, patch) =>
  EmergencyAlert.updateOne(
    { _id: alertId },
    { $set: Object.fromEntries(Object.entries({ ...patch, updatedAt: new Date() }).map(([k, v]) => [`recipients.$[r].channels.$[c].${k}`, v])) },
    { arrayFilters: [{ "r._id": recipientId }, { "c.channel": channel, "c.status": "queued" }] },
  );

/** emergency.alert.requested { alertId } */
export async function handleEmergencyAlert(payload, { attempt }) {
  if (!mongoose.isValidObjectId(payload?.alertId)) throw new PermanentError("invalid alertId");
  const alert = await EmergencyAlert.findById(payload.alertId);
  if (!alert) throw new PermanentError("alert not found");
  if (["cancelled"].includes(alert.status)) return;

  if (alert.status === "queued") await EmergencyAlert.updateOne({ _id: alert._id, status: "queued" }, { $set: { status: "in_progress" } });
  const profile = await MotherProfile.findOne({ account: alert.sender }).select("fullName phoneNumber").lean();
  const text = buildMessage(profile?.fullName, profile?.phoneNumber, alert);
  const providers = getProviders();
  const lastAttempt = attempt >= MAX_ATTEMPTS;
  let transient = false;

  for (const recipient of alert.recipients) {
    const contact = await EmergencyContact.findById(recipient.contact).lean(); // current details, even if just edited
    for (const ch of recipient.channels) {
      if (ch.status !== "queued") continue; // already settled on an earlier attempt: never send twice
      let result;
      try {
        if (ch.channel === "sms") result = contact?.phone ? await providers.smsTo({ to: contact.phone, text }) : { status: "skipped", reason: "no_phone" };
        else if (ch.channel === "email") result = contact?.email ? await providers.emailTo({ to: contact.email, title: "A request for help", body: text, category: "emergency" }) : { status: "skipped", reason: "no_email" };
        else result = contact?.linkedAccount ? await providers.push({ account: contact.linkedAccount, title: "Urgent: a request for help", body: text, data: { type: "emergency_alert", alertId: String(alert._id) } }) : { status: "skipped", reason: "no_app_account" };
      } catch (error) {
        if (!(error instanceof TransientProviderError)) throw error;
        if (lastAttempt) result = { status: "failed", reason: `gave_up_after_${attempt}_attempts: ${error.message}`.slice(0, 200) };
        else { transient = true; await setChannel(alert._id, recipient._id, ch.channel, { attempts: attempt, reason: error.message.slice(0, 200) }); continue; }
      }
      await setChannel(alert._id, recipient._id, ch.channel, { status: result.status, reason: result.reason || "", providerRef: result.providerRef || "", attempts: attempt });
    }
  }
  if (transient) throw new TransientProviderError("some emergency channels will be retried"); // consumer retries; settled channels are skipped

  await settleAlert(alert._id);
}

/** Computes the final status once and tells the mother the truth about it. Safe to call repeatedly. */
export async function settleAlert(alertId, { late = false } = {}) {
  const alert = await EmergencyAlert.findById(alertId);
  if (!alert || alert.recipients.some((r) => r.channels.some((c) => c.status === "queued"))) return;
  const status = computeAlertStatus(alert);
  if (alert.status === status && alert.settledAt) return;
  const previous = alert.status;
  const updated = await EmergencyAlert.findOneAndUpdate({ _id: alert._id, status: previous }, { $set: { status, settledAt: alert.settledAt || new Date() } }, { new: true });
  if (!updated) return;

  const total = alert.recipients.length;
  const reached = alert.recipients.filter((r) => r.channels.some((c) => OK.has(c.status))).length;
  const body = status === "completed"
    ? `Your alert was handed to ${reached} of ${total} contact${total === 1 ? "" : "s"}. Messages are accepted by the network but not yet confirmed as read.`
    : status === "partial_failure"
      ? `We could only reach ${reached} of ${total} contacts. Call the others directly now or call emergency services.`
      : "We could not reach any of your contacts. Call them directly now or call emergency services.";
  await emitEvent("notification.requested",
    { recipientAccountIds: [String(alert.sender)], category: "emergency", title: status === "completed" ? "Emergency alert sent" : "Emergency alert needs attention", body, data: { type: "emergency_alert_result", alertId: String(alert._id), status } },
    { dedupeKey: `emergency-result:${alert._id}:${status}${late ? ":late" : ""}`, priority: 9 });
}
