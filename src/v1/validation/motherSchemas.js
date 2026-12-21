import { z } from "zod";
import { objectId, pagination, phone } from "./common.js";

const iso = z.string().datetime();
const idParams = z.object({ id: objectId });
const req = (shape) => z.object(shape);

// ---- pregnancy & babies ----
export const pregnancyBody = {
  dueDate: iso.nullable().optional(),
  lastPeriodDate: iso.nullable().optional(),
  antenatalProvider: z.string().trim().max(120).optional(),
};
export const createPregnancySchema = req({ body: z.object(pregnancyBody) });
export const patchPregnancySchema = req({
  params: idParams,
  body: z.object({ ...pregnancyBody, stage: z.literal("ended").optional(), outcome: z.enum(["live_birth", "loss", "other"]).optional() })
    .refine((b) => b.stage !== "ended" || b.outcome, { message: "outcome is required when ending a pregnancy", path: ["outcome"] }),
});
export const pregnancyIdSchema = req({ params: idParams });

const babyFields = {
  legalName: z.string().trim().max(120),
  preferredName: z.string().trim().max(60),
  gender: z.enum(["", "female", "male", "other", "unknown"]),
  status: z.enum(["expected", "born", "stillborn", "deceased"]),
  birthDate: iso.nullable(),
  birthWeightGrams: z.number().int().min(300).max(7000).nullable(),
  birthHospital: z.string().trim().max(160),
};
export const createBabySchema = req({
  params: idParams,
  body: z.object(babyFields).partial().refine((b) => b.status !== "born" || b.birthDate, { message: "birthDate is required for a born baby", path: ["birthDate"] }),
});
export const patchBabySchema = req({ params: z.object({ id: objectId, babyId: objectId }), body: z.object(babyFields).partial() });
export const deleteBabySchema = req({ params: z.object({ id: objectId, babyId: objectId }), body: z.object({ reason: z.string().trim().max(300).optional() }).optional() });

// ---- generic ----
export const listSchema = req({ query: pagination });
export const itemIdSchema = req({ params: idParams });

// ---- checklist ----
export const checklistListSchema = req({ query: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }) });
export const createChecklistSchema = req({ body: z.object({ label: z.string().trim().min(1).max(140), iconKey: z.string().trim().max(40).optional() }) });
export const patchChecklistSchema = req({
  params: idParams,
  body: z.object({
    label: z.string().trim().min(1).max(140).optional(), iconKey: z.string().trim().max(40).optional(),
    order: z.number().int().min(0).max(1000).optional(), completed: z.boolean().optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }).refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
});

// ---- reminders ----
const reminderFields = {
  title: z.string().trim().min(1).max(120), dosage: z.string().trim().max(120), timeLabel: z.string().trim().max(20),
  timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timeZone: z.string().max(60),
  startDate: iso.nullable(), endDate: iso.nullable(), enabled: z.boolean(),
};
const dateOrder = (b) => !b.startDate || !b.endDate || new Date(b.endDate) >= new Date(b.startDate);
export const createReminderSchema = req({
  body: z.object(reminderFields).partial({ dosage: true, timeLabel: true, timeOfDay: true, timeZone: true, startDate: true, endDate: true, enabled: true })
    .refine(dateOrder, { message: "endDate must not be before startDate", path: ["endDate"] }),
});
export const patchReminderSchema = req({
  params: idParams,
  body: z.object(reminderFields).partial().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }).refine(dateOrder, { message: "endDate must not be before startDate", path: ["endDate"] }),
});
export const listRemindersSchema = req({ query: pagination.extend({ enabled: z.enum(["true", "false"]).transform((v) => v === "true").optional() }) });

// ---- vitals ----
const vitalFields = {
  systolic: z.number().int().min(50).max(260).nullable(), diastolic: z.number().int().min(30).max(180).nullable(),
  weightKg: z.number().min(20).max(300).nullable(), temperatureC: z.number().min(30).max(43).nullable(),
  hemoglobinGdl: z.number().min(2).max(25).nullable(), measuredAt: iso, note: z.string().trim().max(500),
};
const bpPair = (b) => (b.systolic == null) === (b.diastolic == null) && (b.systolic == null || b.systolic > b.diastolic);
export const createVitalSchema = req({
  body: z.object(vitalFields).partial()
    .refine((b) => [b.systolic, b.weightKg, b.temperatureC, b.hemoglobinGdl].some((x) => x != null), { message: "Provide at least one measurement" })
    .refine(bpPair, { message: "Blood pressure needs systolic greater than diastolic", path: ["systolic"] })
    .refine((b) => !b.measuredAt || new Date(b.measuredAt) <= new Date(Date.now() + 5 * 60_000), { message: "measuredAt cannot be in the future", path: ["measuredAt"] }),
});
export const patchVitalSchema = req({ params: idParams, body: z.object(vitalFields).partial().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }) });
export const listVitalsSchema = req({ query: pagination.extend({ from: iso.optional(), to: iso.optional() }) });

// ---- meals ----
const mealFields = {
  category: z.enum(["Breakfast", "Lunch", "Dinner", "Snack"]), meal: z.string().trim().min(1).max(200), weight: z.string().trim().max(30),
  macroA: z.string().trim().max(40), macroB: z.string().trim().max(40), macroC: z.string().trim().max(40),
};
export const createMealSchema = req({ body: z.object(mealFields).partial({ category: true, weight: true, macroA: true, macroB: true, macroC: true }) });
export const patchMealSchema = req({ params: idParams, body: z.object(mealFields).partial().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }) });
export const listMealsSchema = req({ query: pagination.extend({ category: z.enum(["Breakfast", "Lunch", "Dinner", "Snack"]).optional() }) });

// ---- journal ----
export const createJournalSchema = req({ body: z.object({ body: z.string().trim().min(1).max(5000), mood: z.string().trim().max(30).optional() }) });
export const patchJournalSchema = req({ params: idParams, body: z.object({ body: z.string().trim().min(1).max(5000).optional(), mood: z.string().trim().max(30).optional() }).refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }) });

// ---- visits ----
const visitFields = {
  serviceType: z.string().trim().min(1).max(80), hospitalName: z.string().trim().min(1).max(160), healthcareProvider: z.string().trim().min(1).max(120),
  scheduledFor: iso, durationMinutes: z.number().int().min(5).max(360), notes: z.string().trim().max(2000), checklist: z.array(z.string().trim().max(140)).max(30),
};
const visitId = z.object({ visitId: objectId });
export const createVisitSchema = req({ body: z.object(visitFields).partial({ durationMinutes: true, notes: true, checklist: true }) });
export const patchVisitSchema = req({ params: visitId, body: z.object(visitFields).partial().refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }) });
export const visitIdSchema = req({ params: visitId });
export const visitStatusSchema = req({
  params: visitId,
  body: z.object({ status: z.enum(["scheduled", "completed", "cancelled"]), reason: z.string().trim().max(300).optional(), scheduledFor: iso.optional() }),
});
export const listVisitsSchema = req({
  query: pagination.extend({ status: z.enum(["scheduled", "completed", "cancelled"]).optional(), from: iso.optional(), to: iso.optional(), order: z.enum(["asc", "desc"]).default("asc") }),
});
