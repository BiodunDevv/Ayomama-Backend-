import HealthWorkerProfile from "../../models/HealthWorkerProfile.js";
import Patient from "../../models/patient.js";
import { notFound } from "./access.js";

/** The signed-in worker's profile, or a 404 response (returns null). */
export async function workerProfile(req, res) {
  const profile = await HealthWorkerProfile.findOne({ account: req.account._id });
  if (!profile) notFound(res, req, "Health worker profile not found", "account");
  return profile;
}

/** A patient only if it belongs to this worker and is active; otherwise a 404 (never reveals existence). */
export async function ownedPatient(req, res, hw, patientId) {
  const patient = await Patient.findOne({ _id: patientId, linkedHealthWorker: hw._id, deletedAt: null });
  if (!patient) notFound(res, req, "Patient not found", "patientId");
  return patient;
}

export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
