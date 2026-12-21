import twilio from "twilio";
import { env } from "../config/env.js";

let client = null;

function getClient() {
  if (!client) {
    if (!env.twilioAccountSid || !env.twilioAuthToken) {
      throw new Error("Twilio credentials are not configured.");
    }
    client = twilio(env.twilioAccountSid, env.twilioAuthToken);
  }
  return client;
}

/**
 * Sends an SMS to the given E.164 number and returns the provider message
 * (sid, status). Throws if the number is missing or the provider rejects it.
 * A returned message only means the provider ACCEPTED it, not that it was delivered.
 */
export async function sendSMS(phoneNumber, bodyMessage) {
  const to = String(phoneNumber || "").trim();
  if (!/^\+[1-9]\d{6,14}$/.test(to)) {
    throw new Error("SMS recipient must be an E.164 phone number.");
  }

  const message = await getClient().messages.create({
    body: bodyMessage,
    from: env.twilioPhoneNumber,
    to,
    ...(env.publicApiUrl ? { statusCallback: `${env.publicApiUrl}/webhooks/twilio/sms-status` } : {}),
  });

  return { sid: message.sid, status: message.status };
}
