// Channel providers behind one interface so the worker (and tests) can swap them.
// Every send returns { status: "accepted" | "skipped" | "failed", providerRef?, reason? }
// "accepted" = the provider took the message. It is NOT proof of delivery.
import NotificationToken from "../models/NotificationToken.js";
import Account from "../models/Account.js";
import MotherProfile from "../models/MotherProfile.js";
import PartnerProfile from "../models/PartnerProfile.js";
import HealthWorkerProfile from "../models/HealthWorkerProfile.js";
import { sendSMS } from "../services/smsService.js";
import { sendBrevoEmail } from "../utils/brevo.js";
import { renderEmail } from "./emailTemplate.js";

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export class TransientProviderError extends Error {}

async function pushProvider({ account, title, body, data }) {
  const tokens = await NotificationToken.find({ account, enabled: true }).lean();
  if (!tokens.length) return { status: "skipped", reason: "no_registered_device" };

  const messages = tokens.map((t) => ({ to: t.expoPushToken, sound: "default", title, body, data: data || {} }));
  let response;
  try {
    response = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new TransientProviderError(`expo unreachable: ${error.message}`);
  }
  if (response.status >= 500 || response.status === 429) throw new TransientProviderError(`expo ${response.status}`);
  if (!response.ok) return { status: "failed", reason: `expo_http_${response.status}` };

  const tickets = (await response.json())?.data || [];
  const ok = [];
  const okTickets = [];
  for (let i = 0; i < tickets.length; i += 1) {
    if (tickets[i]?.status === "ok") { ok.push(tickets[i].id); okTickets.push({ id: tickets[i].id, token: tokens[i].expoPushToken }); }
    else if (tickets[i]?.details?.error === "DeviceNotRegistered") {
      await NotificationToken.updateOne({ _id: tokens[i]._id }, { $set: { enabled: false } });
    }
  }
  return ok.length
    ? { status: "accepted", providerRef: ok.join(","), tickets: okTickets }
    : { status: "failed", reason: "no_valid_device" };
}

async function emailTo({ to, title, body, category }) {
  try {
    const mail = renderEmail({ title, body, category });
    await sendBrevoEmail({ to, subject: mail.subject, htmlContent: mail.html, textContent: mail.text });
  } catch (error) {
    const code = error.response?.status;
    if (!code || code >= 500 || code === 429) throw new TransientProviderError(`brevo ${code || error.message}`);
    return { status: "failed", reason: `brevo_http_${code}` };
  }
  return { status: "accepted" };
}

async function emailProvider({ account, title, body, category }) {
  const acct = await Account.findById(account).select("email language").lean();
  if (!acct?.email) return { status: "skipped", reason: "no_email" };
  return emailTo({ to: acct.email, title, body, category });
}

async function resolvePhone(accountId) {
  const filter = { account: accountId };
  const profile =
    (await MotherProfile.findOne(filter).select("phoneNumber").lean()) ||
    (await PartnerProfile.findOne(filter).select("phoneNumber").lean()) ||
    (await HealthWorkerProfile.findOne(filter).select("phoneNumber").lean());
  const raw = String(profile?.phoneNumber || "").replace(/[\s()-]/g, "");
  return /^\+[1-9]\d{6,14}$/.test(raw) ? raw : "";
}

async function smsTo({ to, text }) {
  try {
    const message = await sendSMS(to, text.slice(0, 600));
    return { status: "accepted", providerRef: message.sid };
  } catch (error) {
    const code = error.status;
    if (code && code >= 400 && code < 500 && code !== 429) return { status: "failed", reason: `twilio_${error.code || code}` };
    throw new TransientProviderError(`twilio ${error.message}`);
  }
}

async function smsProvider({ account, title, body }) {
  const to = await resolvePhone(account);
  if (!to) return { status: "skipped", reason: "no_valid_phone" };
  return smsTo({ to, text: `${title}: ${body}` });
}

// `smsTo` / `emailTo` send to a raw number/address (emergency contacts who may not have an account).
let providers = { push: pushProvider, email: emailProvider, sms: smsProvider, smsTo, emailTo };
export const getProviders = () => providers;
export function setProviders(overrides) { providers = { ...providers, ...overrides }; }
