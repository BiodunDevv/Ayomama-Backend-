import Account from "../../models/Account.js";
import Appointment from "../../models/Appointment.js";
import Baby from "../../models/Baby.js";
import { ChecklistLog } from "../../models/ChecklistItem.js";
import ChecklistItem from "../../models/ChecklistItem.js";
import JournalEntry from "../../models/JournalEntry.js";
import Meal from "../../models/Meal.js";
import MedicationReminder from "../../models/MedicationReminder.js";
import MotherProfile from "../../models/MotherProfile.js";
import Vital from "../../models/Vital.js";
import { getTimeZone, localDay, relativeLabel } from "./dates.js";
import { ensureMotherData } from "./motherData.js";
import EmergencyContact from "../../models/EmergencyContact.js";
import { importLegacyContacts } from "./emergencyContacts.js";
import Pregnancy from "../../models/Pregnancy.js";
import { babyAgeWeeks, babyDisplayName, ensureActivePregnancy, gestationalWeek } from "./pregnancy.js";
import { latestOverview } from "./vitalsFormat.js";

// Educational CONTENT (not measurements). Kept generic and clearly flagged as such.
const DEFAULT_WELLNESS = [
  { activityId: "yoga", title: "Prenatal Yoga", meta: "15 mins session", icon: "leaf-outline", enabled: true },
  { activityId: "breathing", title: "Breathing", meta: "5 mins exercise", icon: "body-outline", enabled: true },
  { activityId: "meditation", title: "Meditation", meta: "10 mins session", icon: "moon-outline", enabled: true },
  { activityId: "sleep", title: "Sleep Stories", meta: "15 mins session", icon: "bed-outline", enabled: true },
];
const SIZE_COMPARISONS = ["a poppy seed", "a kidney bean", "a lime", "a bell pepper", "a papaya", "a pineapple", "a cabbage"];

function pregnancyDevelopment(week, name) {
  const sizeComparison = SIZE_COMPARISONS[Math.min(SIZE_COMPARISONS.length - 1, Math.floor(week / 6))];
  return {
    kind: "educational", // approximate guidance, not a measurement of this baby
    stageLabel: `Week ${week}`,
    sizeComparison,
    headline: `${name || "Your baby"} is about the size of ${sizeComparison}.`,
    milestones: ["Your baby can now hear sounds.", "Tiny fingers and toes keep growing stronger.", "Daily movement is becoming more noticeable."],
    tips: ["Hydrate often and rest when your body asks for it.", "Keep up with your clinic visits and supplements.", "Take a gentle walk or stretch if you feel comfortable."],
    updatedAt: null,
  };
}

function postpartumDevelopment(weeks) {
  return {
    kind: "educational",
    stageLabel: `Postpartum Week ${weeks}`,
    sizeComparison: "",
    headline: "Your baby is growing rapidly and your body is still recovering.",
    milestones: ["Feeding and sleep patterns are becoming more familiar.", "Your baby is gradually gaining strength and weight.", "Your own recovery still deserves rest, nutrition, and support."],
    tips: ["Prioritize rest and hydration whenever possible.", "Track feeding, diaper changes, and how you feel each day.", "Reach out for support if recovery feels physically or emotionally heavy."],
    updatedAt: null,
  };
}

function supportTips({ postpartum, name, stageLabel }) {
  const ref = name || "baby";
  if (postpartum) {
    return [`Check in on how both mum and ${ref} are coping today.`, "Create short rest windows so recovery feels more manageable.", "Help track feeds, diapers, and follow-up appointments together."];
  }
  return [
    `Ask how mum and ${ref} are feeling${stageLabel ? ` during ${stageLabel.toLowerCase()}` : ""}.`,
    "Offer to help with meals, hydration, and clinic preparation today.",
    "Make space for rest and encourage her to speak up about discomfort early.",
  ];
}

export const serializeAppointment = (a) => ({
  id: a._id, serviceType: a.serviceType, hospitalName: a.hospitalName, healthcareProvider: a.healthcareProvider,
  scheduledFor: a.scheduledFor, durationMinutes: a.durationMinutes, notes: a.notes, checklist: a.checklist,
  status: a.status, completedAt: a.completedAt, cancelledAt: a.cancelledAt,
});

// Active pregnancy, else the most recent one (so a mother between pregnancies still sees her dashboard).
async function currentPregnancy(motherId) {
  return (await ensureActivePregnancy(motherId)) || Pregnancy.findOne({ mother: motherId, deletedAt: null }).sort({ createdAt: -1 });
}

/**
 * The read-only projection behind GET /dashboard/summary. Pure reads of real records:
 * missing data stays empty/null and is never replaced by sample values.
 */
export async function buildMotherSummary(motherId) {
  await ensureMotherData(motherId);
  const [account, profile, pregnancy, timeZone] = await Promise.all([
    Account.findById(motherId).select("motherType").lean(),
    MotherProfile.findOne({ account: motherId }).lean(),
    currentPregnancy(motherId),
    getTimeZone(motherId),
  ]);
  if (!account || !profile || !pregnancy) return null;

  await importLegacyContacts(motherId);
  const contacts = await EmergencyContact.find({ owner: motherId, deletedAt: null }).sort({ order: 1, createdAt: 1 }).lean();
  const today = localDay(new Date(), timeZone);
  const [babies, items, logs, reminders, vitals, meals, journal, nextAppointment] = await Promise.all([
    Baby.find({ pregnancy: pregnancy._id, deletedAt: null }).sort({ createdAt: 1 }).lean(),
    ChecklistItem.find({ mother: motherId, deletedAt: null }).sort({ order: 1, createdAt: 1 }).lean(),
    ChecklistLog.find({ mother: motherId, date: today, completed: true }).select("item").lean(),
    MedicationReminder.find({ mother: motherId, deletedAt: null }).sort({ createdAt: 1 }).lean(),
    Vital.find({ mother: motherId, deletedAt: null }).sort({ measuredAt: -1 }).limit(30).lean(),
    Meal.find({ mother: motherId, deletedAt: null }).sort({ createdAt: 1 }).lean(),
    JournalEntry.find({ mother: motherId, deletedAt: null }).sort({ createdAt: -1 }).limit(20).lean(),
    Appointment.findOne({ ownerMotherAccount: motherId, deletedAt: null, status: "scheduled", scheduledFor: { $gte: new Date() } }).sort({ scheduledFor: 1 }).lean(),
  ]);

  const doneIds = new Set(logs.map((l) => String(l.item)));
  const postpartum = pregnancy.stage === "postpartum";
  const week = gestationalWeek(pregnancy);
  const primaryBaby = babies[0] || null;
  const displayName = (primaryBaby && babyDisplayName(primaryBaby)) || "";
  const ageWeeks = babyAgeWeeks(primaryBaby);

  let developmentSnapshot = null;
  if (postpartum && ageWeeks != null) developmentSnapshot = postpartumDevelopment(ageWeeks);
  else if (!postpartum && week != null) developmentSnapshot = pregnancyDevelopment(week, displayName);

  const checklistItems = items.map((i) => ({
    id: i._id, itemId: i.key, key: i.key, label: i.label, iconKey: i.iconKey, completed: doneIds.has(String(i._id)),
  }));

  return {
    motherAccountId: String(motherId),
    motherType: account.motherType,
    generatedAt: new Date(),
    today,
    timeZone,
    pregnancy: { id: pregnancy._id, stage: pregnancy.stage, dueDate: pregnancy.dueDate, lastPeriodDate: pregnancy.lastPeriodDate, antenatalProvider: pregnancy.antenatalProvider },
    babies: babies.map((b) => ({
      id: b._id, legalName: b.legalName, preferredName: b.preferredName, displayName: babyDisplayName(b),
      status: b.status, birthDate: b.birthDate, gender: b.gender, birthHospital: b.birthHospital, ageWeeks: babyAgeWeeks(b),
    })),
    // legacy-compatible fields consumed by the current app
    dueDate: pregnancy.dueDate,
    lastPeriodDate: pregnancy.lastPeriodDate,
    babyBirthDate: primaryBaby?.birthDate || null,
    babyBirthHospital: primaryBaby?.birthHospital || "",
    babyName: primaryBaby?.legalName || "",
    babyNickname: primaryBaby?.preferredName || "",
    babyDisplayName: displayName || "your baby",
    emergencyContacts: contacts.map((c) => ({ id: c._id, _id: c._id, name: c.name, phoneNumber: c.phone, email: c.email, relationship: c.relationship })), // managed via /me/emergency-contacts
    supportCircle: profile.supportCircle || [],
    quickSetupSelections: profile.quickSetupSelections || [],
    pregnancyWeek: week, // null when no date is known; the app must show "add your due date"
    postpartumAgeWeeks: postpartum ? ageWeeks : null,
    counts: {
      checklistDone: checklistItems.filter((i) => i.completed).length,
      checklistTotal: checklistItems.length,
      remindersEnabled: reminders.filter((r) => r.enabled).length,
    },
    checklistItems,
    medicationReminders: reminders.map((r) => ({ id: r._id, _id: r._id, title: r.title, dosage: r.dosage, timeLabel: r.timeLabel, timeOfDay: r.timeOfDay, startDate: r.startDate, endDate: r.endDate, enabled: r.enabled })),
    vitalsOverview: latestOverview(vitals),
    wellnessActivities: profile.wellnessActivities?.length ? profile.wellnessActivities : DEFAULT_WELLNESS,
    nutritionPlan: meals.map((m) => ({ id: m._id, _id: m._id, category: m.category, meal: m.meal, weight: m.weight, macroA: m.macroA, macroB: m.macroB, macroC: m.macroC })),
    journalEntries: journal.map((j) => ({ id: j._id, _id: j._id, body: j.body, mood: j.mood, meta: "", createdAt: j.createdAt, createdAtLabel: relativeLabel(j.createdAt) })),
    supportTips: supportTips({ postpartum, name: displayName, stageLabel: developmentSnapshot?.stageLabel }),
    communityHighlights: [
      ...(profile.quickSetupSelections?.includes("community") ? [`Other AYOMAMA mums are sharing ${developmentSnapshot?.stageLabel?.toLowerCase() || "their"} experiences this week.`] : []),
      ...(profile.supportCircle?.length ? [`Your support circle currently includes ${profile.supportCircle.join(", ")}.`] : []),
    ],
    developmentSnapshot,
    nextAppointment: nextAppointment ? serializeAppointment(nextAppointment) : null,
  };
}
