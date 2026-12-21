import Account from "../../models/Account.js";
import Appointment from "../../models/Appointment.js";
import Baby from "../../models/Baby.js";
import MotherProfile from "../../models/MotherProfile.js";
import Pregnancy from "../../models/Pregnancy.js";
import Vital from "../../models/Vital.js";
import { babyAgeWeeks, babyDisplayName, gestationalWeek } from "./pregnancy.js";
import { formatVital } from "./vitalsFormat.js";
import { serializeAppointment } from "./motherSummary.js";

/**
 * What a care-team worker may see of ONE pregnancy, strictly limited to the scopes the mother
 * granted. Journal, meals, emergency contacts, phone/address and other pregnancies are never included.
 */
export async function buildSharedOverview(grant) {
  const scopes = new Set(grant.grantedScopes);
  const out = { grantId: grant._id, isLead: grant.isLead, scopes: [...scopes], expiresAt: grant.expiresAt };

  if (scopes.has("profile")) {
    const profile = await MotherProfile.findOne({ account: grant.mother }).select("fullName").lean();
    const account = await Account.findById(grant.mother).select("language").lean();
    out.mother = { fullName: profile?.fullName || "", language: account?.language || "en" };
  }

  if (scopes.has("pregnancy")) {
    const [pregnancy, babies] = await Promise.all([
      Pregnancy.findOne({ _id: grant.pregnancy, mother: grant.mother, deletedAt: null }).lean(),
      Baby.find({ pregnancy: grant.pregnancy, deletedAt: null }).sort({ createdAt: 1 }).lean(),
    ]);
    if (pregnancy) {
      out.pregnancy = {
        id: pregnancy._id, stage: pregnancy.stage, dueDate: pregnancy.dueDate, lastPeriodDate: pregnancy.lastPeriodDate,
        gestationalWeek: gestationalWeek(pregnancy),
        babies: babies.map((b) => ({ id: b._id, displayName: babyDisplayName(b), status: b.status, birthDate: b.birthDate, ageWeeks: babyAgeWeeks(b) })),
      };
    }
  }

  if (scopes.has("vitals")) {
    const vitals = await Vital.find({ mother: grant.mother, deletedAt: null }).sort({ measuredAt: -1 }).limit(10).lean();
    out.vitals = vitals.map((v) => ({
      id: v._id, measuredAt: v.measuredAt, systolic: v.systolic, diastolic: v.diastolic, weightKg: v.weightKg,
      temperatureC: v.temperatureC, hemoglobinGdl: v.hemoglobinGdl, display: formatVital(v), source: v.source,
    }));
  }

  if (scopes.has("visits")) {
    const visits = await Appointment.find({ ownerMotherAccount: grant.mother, pregnancy: grant.pregnancy, deletedAt: null, status: "scheduled", scheduledFor: { $gte: new Date() } })
      .sort({ scheduledFor: 1 }).limit(5).lean();
    out.upcomingVisits = visits.map(serializeAppointment);
  }
  return out;
}
