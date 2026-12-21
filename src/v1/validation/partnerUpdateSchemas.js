import { z } from "zod";
import { objectId, pagination } from "./common.js";

const iso = z.string().datetime();
export const sendUpdateSchema = z.object({
  body: z.object({
    type: z.enum(["support", "appointment_suggestion", "checklist_suggestion"]).default("support"),
    message: z.string().trim().min(1).max(1000),
    idempotencyKey: z.string().trim().max(80).optional(),
    suggestion: z.object({
      scheduledFor: iso, serviceType: z.string().trim().max(120), hospitalName: z.string().trim().max(160), healthcareProvider: z.string().trim().max(120), label: z.string().trim().min(1).max(140),
    }).partial().optional(),
  }),
});
export const listUpdatesSchema = z.object({ query: pagination.extend({ status: z.enum(["sent", "accepted", "rejected"]).optional() }) });
export const updateIdSchema = z.object({ params: z.object({ id: objectId }) });
export const respondSchema = z.object({ params: z.object({ id: objectId }), body: z.object({ decision: z.enum(["accept", "reject"]) }) });
