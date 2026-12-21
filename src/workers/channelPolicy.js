import { NOTIFICATION_CATEGORIES } from "../models/NotificationPreference.js";

export const DEFAULTS = {
  emergency: { push: true, email: true, sms: true },
  care_team: { push: true, email: true, sms: false },
  partner_update: { push: true, email: false, sms: false },
  visit: { push: true, email: false, sms: false },
  medication: { push: true, email: false, sms: false },
  community: { push: true, email: false, sms: false },
  account_security: { push: true, email: true, sms: false },
  education: { push: false, email: false, sms: false },
};

// Categories a user cannot fully switch off: at least these channels always stay on.
export const MANDATORY = {
  emergency: ["push"],
  account_security: ["email"],
};

function inQuietHours(quiet, timeZone, now) {
  if (!quiet?.enabled) return false;
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone }).format(now);
  const [h, m] = parts.split(":").map(Number);
  const cur = h * 60 + m;
  const toMin = (v) => { const [a, b] = v.split(":").map(Number); return a * 60 + b; };
  const start = toMin(quiet.start);
  const end = toMin(quiet.end);
  return start <= end ? cur >= start && cur < end : cur >= start || cur < end;
}

/**
 * Pure function: which channels should carry a notification of `category`.
 * `prefs` is a NotificationPreference (or null). `requested` optionally narrows the set.
 * Quiet hours silence push for non-mandatory categories only.
 */
export function resolveChannels(prefs, category, { requested, now = new Date() } = {}) {
  if (!NOTIFICATION_CATEGORIES.includes(category)) throw new Error(`Unknown notification category: ${category}`);

  const stored = prefs?.categories?.get?.(category) ?? prefs?.categories?.[category];
  const base = { ...DEFAULTS[category], ...(stored ? { push: stored.push ?? DEFAULTS[category].push, email: stored.email ?? DEFAULTS[category].email, sms: stored.sms ?? DEFAULTS[category].sms } : {}) };

  for (const channel of MANDATORY[category] || []) base[channel] = true;

  const mandatory = new Set(MANDATORY[category] || []);
  if (prefs && inQuietHours(prefs.quietHours, prefs.timeZone || "Africa/Lagos", now) && !mandatory.has("push")) {
    base.push = false;
  }

  return ["push", "email", "sms"].filter((channel) => base[channel] && (!requested || requested.includes(channel)));
}
