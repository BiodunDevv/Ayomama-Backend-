import { z } from "zod";
import { CARE_SCOPES } from "../../models/CareGrant.js";
import { objectId, pagination, phone } from "./common.js";

const iso = z.string().datetime();
const patientParams = z.object({ patientId: objectId });
const nonEmpty = (b) => Object.keys(b).length > 0;
const RISK = z.enum(["safe", "monitor", "urgent"]);
const scopes = z.array(z.enum(CARE_SCOPES)).min(1).max(CARE_SCOPES.length);

// ---- patients ----
export const createPatientSchema = z.object({
  body: z.object({
    name: z.string().trim().min(1).max(120), pregnancyStage: z.string().trim().max(60).optional(),
    patientVisitDate: iso.optional(), antinentalVisitDate: iso.optional(), contact: phone,
  }),
});
export const listPatientsSchema = z.object({
  query: pagination.extend({
    query: z.string().trim().min(1).max(60).optional(), stage: z.string().trim().max(60).optional(),
    risk: z.enum(["safe", "monitor", "urgent", "unassessed"]).optional(), sort: z.enum(["name", "recent", "risk"]).default("name"),
  }),
});
export const patientIdSchema = z.object({ params: patientParams });
export const patchPatientSchema = z.object({
  params: patientParams,
  body: z.object({
    name: z.string().trim().min(1).max(120), contact: phone, pregnancyStage: z.string().trim().max(60),
    antinentalVisitDate: iso.nullable(), patientVisitDate: iso.nullable(), careGrantId: objectId.nullable(),
  }).partial().refine(nonEmpty, { message: "Nothing to update" }),
});
export const archiveSchema = z.object({ params: patientParams, body: z.object({ reason: z.string().trim().max(300).optional() }).optional() });

// ---- health logs ----
const vitalsFields = {
  temperature: z.number().min(25).max(45), weight: z.number().min(1).max(400), bloodLevel: z.number().min(1).max(30),
  bloodPressure: z.string().trim().regex(/^\d{2,3}\/\d{2,3}$/, "Use systolic/diastolic, e.g. 120/80"),
};
export const addHealthLogSchema = z.object({
  params: patientParams,
  body: z.object({
    pregnancyStage: z.string().trim().max(60).optional(), visitDate: iso.optional(), riskStatus: RISK,
    medicalHistory: z.string().trim().max(4000).optional(), ...Object.fromEntries(Object.entries(vitalsFields).map(([k, v]) => [k, v.optional()])),
  }),
});
export const listLogsSchema = z.object({ params: patientParams, query: pagination.extend({ risk: RISK.optional(), from: iso.optional(), to: iso.optional() }) });
export const logIdSchema = z.object({ params: z.object({ patientId: objectId, logId: objectId }) });
export const correctLogSchema = z.object({
  params: z.object({ patientId: objectId, logId: objectId }),
  body: z.object({ riskStatus: RISK, medicalHistory: z.string().trim().max(4000), visitDate: iso, pregnancyStage: z.string().trim().max(60), ...vitalsFields }).partial().refine(nonEmpty, { message: "Nothing to correct" }),
});
export const archiveLogSchema = z.object({ params: z.object({ patientId: objectId, logId: objectId }), body: z.object({ reason: z.string().trim().max(300).optional() }).optional() });

// ---- worker visits ----
const visitFields = {
  visitDate: iso, status: z.enum(["planned", "completed"]), visitType: z.enum(["anc", "postnatal", "emergency", "other"]),
  notes: z.string().trim().max(2000), contact: phone, antinentalVisitDate: iso,
};
export const createVisitForPatientSchema = z.object({ params: patientParams, body: z.object(visitFields).partial() });
export const createVisitSchema = z.object({ body: z.object(visitFields).partial().extend({ patientId: objectId }) });
export const visitIdSchema = z.object({ params: z.object({ visitId: objectId }) });
export const patchVisitSchema = z.object({ params: z.object({ visitId: objectId }), body: z.object({ ...visitFields }).omit({ status: true }).partial().refine(nonEmpty, { message: "Nothing to update" }) });
export const visitStatusSchema = z.object({
  params: z.object({ visitId: objectId }),
  body: z.object({ status: z.enum(["planned", "completed", "cancelled"]), reason: z.string().trim().max(300).optional(), visitDate: iso.optional() }),
});
export const listVisitsSchema = z.object({
  query: pagination.extend({ status: z.enum(["planned", "completed", "cancelled"]).optional(), patientId: objectId.optional(), from: iso.optional(), to: iso.optional(), order: z.enum(["asc", "desc"]).default("asc") }),
});

// ---- care team ----
export const createCareCodeSchema = z.object({ body: z.object({ scopes: scopes.optional() }).optional().default({}) });
export const careIdSchema = z.object({ params: z.object({ id: objectId }) });
export const approveSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({ grantedScopes: scopes.optional(), isLead: z.boolean().optional(), expiresAt: iso.nullable().optional() }).default({})
    .refine((b) => !b.expiresAt || new Date(b.expiresAt) > new Date(), { message: "expiresAt must be in the future", path: ["expiresAt"] }),
});
export const updateMemberSchema = z.object({
  params: z.object({ id: objectId }),
  body: z.object({ grantedScopes: scopes, isLead: z.boolean(), expiresAt: iso.nullable() }).partial().refine(nonEmpty, { message: "Nothing to update" })
    .refine((b) => !b.expiresAt || new Date(b.expiresAt) > new Date(), { message: "expiresAt must be in the future", path: ["expiresAt"] }),
});
export const careTeamQuerySchema = z.object({ query: z.object({ pregnancyId: objectId.optional() }) });
export const redeemSchema = z.object({
  body: z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,12}$/, "Invalid code"), patientId: objectId.optional(), scopes: scopes.optional() }),
});
export const grantIdSchema = z.object({ params: z.object({ grantId: objectId }) });
