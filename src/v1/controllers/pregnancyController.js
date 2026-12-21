import Baby from "../../models/Baby.js";
import Pregnancy from "../../models/Pregnancy.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { babyAgeWeeks, babyDisplayName, ensureActivePregnancy, gestationalWeek } from "../services/pregnancy.js";

const serializePregnancy = (p) => ({
  id: p._id, stage: p.stage, dueDate: p.dueDate, lastPeriodDate: p.lastPeriodDate, antenatalProvider: p.antenatalProvider,
  outcome: p.outcome, endedAt: p.endedAt, gestationalWeek: gestationalWeek(p), createdAt: p.createdAt,
});
const serializeBaby = (b) => ({
  id: b._id, pregnancyId: b.pregnancy, legalName: b.legalName, preferredName: b.preferredName, displayName: babyDisplayName(b),
  gender: b.gender, status: b.status, birthDate: b.birthDate, birthWeightGrams: b.birthWeightGrams, birthHospital: b.birthHospital, ageWeeks: babyAgeWeeks(b),
});

async function ownedPregnancy(req, res) {
  const pregnancy = await Pregnancy.findOne({ _id: req.validated.params.id, mother: req.account._id, deletedAt: null });
  if (!pregnancy) notFound(res, req, "Pregnancy not found");
  return pregnancy;
}

export async function listPregnancies(req, res) {
  await ensureActivePregnancy(req.account._id);
  const docs = await Pregnancy.find({ mother: req.account._id, deletedAt: null }).sort({ createdAt: -1 }).lean();
  return sendSuccess(res, { message: "Pregnancies loaded.", data: docs.map(serializePregnancy) });
}

export async function createPregnancy(req, res) {
  await ensureActivePregnancy(req.account._id); // so the "already active" check sees migrated data
  try {
    const p = await Pregnancy.create({ mother: req.account._id, stage: "pregnant", ...req.validated.body });
    return sendSuccess(res, { status: 201, message: "Pregnancy created.", data: serializePregnancy(p) });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return sendProblem(res, req, {
      type: "/problems/conflict", title: "A pregnancy is already active", status: 409,
      detail: "End or archive the current pregnancy before starting a new one.", errors: [{ field: "stage", code: "active_pregnancy_exists" }],
    });
  }
}

export async function getPregnancy(req, res) {
  const p = await ownedPregnancy(req, res);
  if (!p) return;
  const babies = await Baby.find({ pregnancy: p._id, deletedAt: null }).sort({ createdAt: 1 }).lean();
  return sendSuccess(res, { message: "Pregnancy loaded.", data: { ...serializePregnancy(p), babies: babies.map(serializeBaby) } });
}

export async function patchPregnancy(req, res) {
  const p = await ownedPregnancy(req, res);
  if (!p) return;
  const { stage, ...fields } = req.validated.body;
  if (p.stage === "ended" && (stage || Object.keys(fields).length)) {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Pregnancy has ended", status: 409, detail: "An ended pregnancy is read-only.", errors: [{ field: "stage", code: "ended" }] });
  }
  p.set(fields);
  if (stage === "ended") { p.stage = "ended"; p.endedAt = new Date(); }
  await p.save();
  return sendSuccess(res, { message: "Pregnancy updated.", data: serializePregnancy(p) });
}

export async function listBabies(req, res) {
  const p = await ownedPregnancy(req, res);
  if (!p) return;
  const babies = await Baby.find({ pregnancy: p._id, deletedAt: null }).sort({ createdAt: 1 }).lean();
  return sendSuccess(res, { message: "Babies loaded.", data: babies.map(serializeBaby) });
}

export async function createBaby(req, res) {
  const p = await ownedPregnancy(req, res);
  if (!p) return;
  const baby = await Baby.create({ pregnancy: p._id, mother: req.account._id, ...req.validated.body, birthDate: req.validated.body.birthDate || null });
  return sendSuccess(res, { status: 201, message: "Baby added.", data: serializeBaby(baby) });
}

async function ownedBaby(req, res) {
  const baby = await Baby.findOne({ _id: req.validated.params.babyId, pregnancy: req.validated.params.id, mother: req.account._id, deletedAt: null });
  if (!baby) notFound(res, req, "Baby not found", "babyId");
  return baby;
}

export async function patchBaby(req, res) {
  const baby = await ownedBaby(req, res);
  if (!baby) return;
  baby.set({ ...req.validated.body, ...("birthDate" in req.validated.body ? { birthDate: req.validated.body.birthDate || null } : {}) });
  await baby.save();
  return sendSuccess(res, { message: "Baby updated.", data: serializeBaby(baby) });
}

export async function deleteBaby(req, res) {
  const baby = await ownedBaby(req, res);
  if (!baby) return;
  baby.deletedAt = new Date();
  baby.deletedBy = req.account._id;
  baby.deleteReason = req.validated.body?.reason || "";
  await baby.save();
  return sendSuccess(res, { message: "Baby removed.", data: { id: baby._id } });
}
