import { z } from "zod";
import { NOTIFICATION_CATEGORIES } from "../../models/NotificationPreference.js";
import { objectId, pagination } from "./common.js";

const category = z.enum(NOTIFICATION_CATEGORIES);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm");
const tz = z.string().refine((v) => { try { new Intl.DateTimeFormat("en", { timeZone: v }); return true; } catch { return false; } }, "Unknown time zone");
const id = z.object({ id: objectId });

export const listNotificationsSchema = z.object({ query: pagination.extend({ filter: z.enum(["all", "unread"]).default("all"), category: category.optional() }) });
export const setReadSchema = z.object({ params: id, body: z.object({ read: z.boolean().default(true) }).default({}) });
export const readAllSchema = z.object({ body: z.object({ category: category.optional() }).default({}) });
export const notificationIdSchema = z.object({ params: id });
export const patchPreferencesSchema = z.object({
  body: z.object({
    categories: z.partialRecord(category, z.object({ push: z.boolean(), email: z.boolean(), sms: z.boolean() }).partial().strict()).optional(),
    quietHours: z.object({ enabled: z.boolean(), start: hhmm, end: hhmm }).partial().optional(),
    timeZone: tz.optional(),
  }).strict().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
});
export const patchTokenSchema = z.object({ params: id, body: z.object({ enabled: z.boolean() }) });
