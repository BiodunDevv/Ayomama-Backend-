import mongoose from "mongoose";
import Notification from "../../models/Notification.js";
import NotificationPreference, { NOTIFICATION_CATEGORIES } from "../../models/NotificationPreference.js";
import NotificationToken from "../../models/NotificationToken.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { DEFAULTS, MANDATORY } from "../../workers/channelPolicy.js";
import { paginationMeta } from "../validation/common.js";

const ICONS = { emergency: "alert", care_team: "people", partner_update: "heart", visit: "calendar", medication: "medical", community: "chatbubbles", account_security: "lock-closed", education: "book" };

// `items` / `message` / `type` keep the shape the current app screen reads; the rest is the real model.
export const serializeNotification = (n) => ({
  id: n._id, category: n.category, type: n.data?.type || n.category, icon: ICONS[n.category] || "notifications",
  title: n.title, message: n.body, body: n.body, data: n.data || {}, read: Boolean(n.readAt), readAt: n.readAt, createdAt: n.createdAt,
});

const mine = (req) => ({ account: req.account._id, deletedAt: null });

export async function listNotifications(req, res) {
  const { page, limit, filter, category } = req.validated.query;
  const where = { ...mine(req), ...(filter === "unread" ? { readAt: null } : {}), ...(category ? { category } : {}) };
  const [docs, total, unreadCount] = await Promise.all([
    Notification.find(where).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Notification.countDocuments(where),
    Notification.countDocuments({ ...mine(req), readAt: null }),
  ]);
  return sendSuccess(res, {
    message: "Notifications loaded successfully.",
    data: { items: docs.map(serializeNotification), unreadCount, notificationsEnabled: await anyPushToken(req.account._id) },
    meta: paginationMeta({ page, limit, total }),
  });
}

const anyPushToken = async (account) => Boolean(await NotificationToken.exists({ account, enabled: true }));

export async function unreadCount(req, res) {
  return sendSuccess(res, { message: "Unread count loaded.", data: { unreadCount: await Notification.countDocuments({ ...mine(req), readAt: null }) } });
}

export async function setRead(req, res) {
  const { read } = req.validated.body;
  const n = await Notification.findOneAndUpdate({ _id: req.validated.params.id, ...mine(req) }, read ? [{ $set: { readAt: { $ifNull: ["$readAt", "$$NOW"] } } }] : { $set: { readAt: null } }, { new: true });
  if (!n) return notFound(res, req, "Notification not found");
  return sendSuccess(res, { message: read ? "Marked as read." : "Marked as unread.", data: serializeNotification(n) });
}

export async function readAll(req, res) {
  const { category } = req.validated.body || {};
  const r = await Notification.updateMany({ ...mine(req), readAt: null, ...(category ? { category } : {}) }, { $set: { readAt: new Date() } });
  return sendSuccess(res, { message: "All notifications marked as read.", data: { updated: r.modifiedCount } });
}

export async function deleteNotification(req, res) {
  const n = await Notification.findOneAndUpdate({ _id: req.validated.params.id, ...mine(req) }, { $set: { deletedAt: new Date() } });
  if (!n) return notFound(res, req, "Notification not found");
  return sendSuccess(res, { message: "Notification removed.", data: { id: n._id } });
}

// ---- preferences ----
function effective(prefs) {
  return NOTIFICATION_CATEGORIES.map((category) => {
    const stored = prefs?.categories?.get?.(category) ?? prefs?.categories?.[category] ?? {};
    const channels = Object.fromEntries(["push", "email", "sms"].map((c) => [c, stored[c] ?? DEFAULTS[category][c]]));
    const locked = MANDATORY[category] || [];
    for (const c of locked) channels[c] = true;
    return { category, channels, locked };
  });
}
const serializePrefs = (prefs) => ({
  categories: effective(prefs), timeZone: prefs?.timeZone || "Africa/Lagos",
  quietHours: { enabled: prefs?.quietHours?.enabled ?? false, start: prefs?.quietHours?.start || "22:00", end: prefs?.quietHours?.end || "07:00" },
});

export async function getPreferences(req, res) {
  return sendSuccess(res, { message: "Notification preferences loaded.", data: serializePrefs(await NotificationPreference.findOne({ account: req.account._id })) });
}

export async function patchPreferences(req, res) {
  const { categories, quietHours, timeZone } = req.validated.body;
  const $set = {};
  for (const [category, channels] of Object.entries(categories || {})) {
    for (const lock of MANDATORY[category] || []) {
      if (channels[lock] === false) {
        return sendProblem(res, req, { type: "/problems/validation-error", title: "This cannot be switched off", status: 422, detail: `${lock} notifications for ${category.replace("_", " ")} are always on for your safety.`, errors: [{ field: `categories.${category}.${lock}`, code: "locked" }] });
      }
    }
    for (const [channel, on] of Object.entries(channels)) $set[`categories.${category}.${channel}`] = on;
  }
  for (const [k, v] of Object.entries(quietHours || {})) $set[`quietHours.${k}`] = v;
  if (timeZone) $set.timeZone = timeZone;
  const prefs = await NotificationPreference.findOneAndUpdate({ account: req.account._id }, { $set }, { upsert: true, new: true, setDefaultsOnInsert: true });
  return sendSuccess(res, { message: "Notification preferences saved.", data: serializePrefs(prefs) });
}

// ---- devices ----
export async function listTokens(req, res) {
  const tokens = await NotificationToken.find({ account: req.account._id }).sort({ lastSeenAt: -1 }).lean();
  return sendSuccess(res, { message: "Devices loaded.", data: tokens.map((t) => ({ id: t._id, platform: t.platform, deviceId: t.deviceId, enabled: t.enabled, lastSeenAt: t.lastSeenAt })) });
}

export async function patchToken(req, res) {
  const t = await NotificationToken.findOneAndUpdate({ _id: req.validated.params.id, account: req.account._id }, { $set: { enabled: req.validated.body.enabled } }, { new: true });
  if (!t) return notFound(res, req, "Device not found");
  return sendSuccess(res, { message: "Device updated.", data: { id: t._id, enabled: t.enabled } });
}

export { mongoose };
