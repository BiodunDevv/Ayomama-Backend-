import Account from "../../models/Account.js";
import Baby from "../../models/Baby.js";
import MotherProfile from "../../models/MotherProfile.js";
import Pregnancy from "../../models/Pregnancy.js";

const ACTIVE = { stage: { $in: ["pregnant", "postpartum"] }, archivedAt: null, deletedAt: null };
const DAY = 86_400_000;

export const findActivePregnancy = (mother) => Pregnancy.findOne({ mother, ...ACTIVE });

/**
 * Returns the mother's active pregnancy (or null if she only has ended ones), creating it from her legacy profile fields the first
 * time (originals on MotherProfile are left untouched). Race-safe via the unique active index.
 */
export async function ensureActivePregnancy(mother) {
  const existing = await findActivePregnancy(mother);
  if (existing) return existing;
  // Auto-create only for a mother with NO pregnancy history; after one has ended she starts the next explicitly.
  if (await Pregnancy.exists({ mother, deletedAt: null })) return null;

  const [profile, account] = await Promise.all([
    MotherProfile.findOne({ account: mother }).lean(),
    Account.findById(mother).select("motherType").lean(),
  ]);
  const postpartum = account?.motherType === "postpartum";

  let pregnancy;
  try {
    pregnancy = await Pregnancy.create({
      mother,
      stage: postpartum ? "postpartum" : "pregnant",
      dueDate: profile?.dueDate || null,
      lastPeriodDate: profile?.lastPeriodDate || null,
      antenatalProvider: profile?.antenatalProvider || "",
      ...(postpartum ? { outcome: "live_birth" } : {}),
    });
  } catch (error) {
    if (error?.code === 11000) return findActivePregnancy(mother);
    throw error;
  }

  const hasBabyData = profile && (profile.babyName || profile.babyNickname || profile.babyBirthDate);
  if (hasBabyData) {
    await Baby.create({
      pregnancy: pregnancy._id,
      mother,
      legalName: profile.babyName || "",
      preferredName: profile.babyNickname || "",
      gender: ["female", "male", "other", "unknown"].includes(profile.babyGender) ? profile.babyGender : "",
      status: profile.babyBirthDate ? "born" : "expected",
      birthDate: profile.babyBirthDate || null,
      birthWeightGrams: null, // legacy value is free text ("3.2kg"); do not guess a conversion
      birthHospital: profile.babyBirthHospital || "",
    });
  }
  return pregnancy;
}

/** Completed gestational weeks, or null when no usable date exists (never a made-up default). */
export function gestationalWeek(pregnancy, now = new Date()) {
  if (!pregnancy || pregnancy.stage !== "pregnant") return null;
  if (pregnancy.lastPeriodDate) {
    return Math.min(42, Math.max(0, Math.floor((now - new Date(pregnancy.lastPeriodDate)) / (7 * DAY))));
  }
  if (pregnancy.dueDate) {
    const weeksLeft = Math.ceil((new Date(pregnancy.dueDate) - now) / (7 * DAY));
    return Math.min(42, Math.max(0, 40 - weeksLeft));
  }
  return null;
}

export function babyAgeWeeks(baby, now = new Date()) {
  if (!baby?.birthDate) return null;
  return Math.max(0, Math.floor((now - new Date(baby.birthDate)) / (7 * DAY)));
}

export const babyDisplayName = (baby) => baby.preferredName || baby.legalName || "";

/** Keeps the legacy profile route and the Pregnancy/Baby model from drifting apart. */
export async function syncProfileToPregnancy(mother, payload) {
  const touches = ["dueDate", "lastPeriodDate", "babyName", "babyNickname", "babyBirthDate", "babyBirthHospital"].some((k) => k in payload);
  if (!touches) return;

  const pregnancy = await ensureActivePregnancy(mother);
  if (!pregnancy) return; // no active pregnancy to update
  const set = {};
  if ("dueDate" in payload) set.dueDate = payload.dueDate || null;
  if ("lastPeriodDate" in payload) set.lastPeriodDate = payload.lastPeriodDate || null;
  if (Object.keys(set).length) await Pregnancy.updateOne({ _id: pregnancy._id }, { $set: set });

  const babySet = {};
  if ("babyName" in payload) babySet.legalName = payload.babyName || "";
  if ("babyNickname" in payload) babySet.preferredName = payload.babyNickname || "";
  if ("babyBirthDate" in payload) {
    babySet.birthDate = payload.babyBirthDate || null;
    babySet.status = payload.babyBirthDate ? "born" : "expected";
  }
  if ("babyBirthHospital" in payload) babySet.birthHospital = payload.babyBirthHospital || "";
  if (Object.keys(babySet).length) {
    const baby = await Baby.findOne({ pregnancy: pregnancy._id, deletedAt: null }).sort({ createdAt: 1 });
    if (baby) await Baby.updateOne({ _id: baby._id }, { $set: babySet });
    else await Baby.create({ pregnancy: pregnancy._id, mother, ...babySet });
  }
}
