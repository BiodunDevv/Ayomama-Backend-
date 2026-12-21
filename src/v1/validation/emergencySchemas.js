import { z } from "zod";
import { objectId, pagination, phone } from "./common.js";

const name = z.string().trim().min(1).max(120);
const contactFields = {
  name, relationship: z.string().trim().max(60), phone: phone.or(z.literal("")), email: z.string().trim().toLowerCase().email().max(200).or(z.literal("")),
  order: z.number().int().min(0).max(100), contactInformed: z.boolean(),
};
export const createContactSchema = z.object({ body: z.object({ ...contactFields }).partial().required({ name: true }) });
export const updateContactSchema = z.object({ params: z.object({ id: objectId }), body: z.object(contactFields).partial().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }) });
export const contactIdSchema = z.object({ params: z.object({ id: objectId }) });

export const createAlertSchema = z.object({
  body: z.object({
    confirmed: z.literal(true, { errorMap: () => ({ message: "The alert must be explicitly confirmed" }) }),
    idempotencyKey: z.string().trim().max(80).optional(),
    message: z.string().trim().max(300).optional(),
    location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracyMeters: z.number().min(0).max(100000).optional() }).optional(),
    contactIds: z.array(objectId).min(1).max(10).optional(),
  }),
});
export const listAlertsSchema = z.object({ query: pagination });
export const alertIdSchema = z.object({ params: z.object({ id: objectId }) });
export const hospitalsSchema = z.object({
  query: z.object({ latitude: z.coerce.number().min(-90).max(90), longitude: z.coerce.number().min(-180).max(180), radiusKm: z.coerce.number().min(1).max(25).default(5) }),
});
