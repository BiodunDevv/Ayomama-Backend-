import ChecklistItem from "../../models/ChecklistItem.js";
import JournalEntry from "../../models/JournalEntry.js";
import Meal from "../../models/Meal.js";
import MedicationReminder from "../../models/MedicationReminder.js";
import MotherProfile from "../../models/MotherProfile.js";
import Vital from "../../models/Vital.js";
import { parseBloodPressure, parseHemoglobin, parseTemperatureC, parseWeightKg } from "./vitalsFormat.js";

// Template tasks offered to every new mother. They are editable/removable like any other item.
export const DEFAULT_CHECKLIST = [
  { key: "supplement", label: "Take iron supplement", iconKey: "ironSupplement" },
  { key: "water", label: "Drink 8 glasses of water", iconKey: "water" },
  { key: "walk", label: "30 mins walk", iconKey: "shoe" },
  { key: "clinic", label: "Schedule clinic visit", iconKey: "clinic" },
];

export function parseTimeOfDay(label) {
  const m = /^\s*(\d{1,2}):(\d{2})\s*(am|pm)?\s*$/i.exec(String(label || ""));
  if (!m) return "";
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (m[3]) {
    if (h < 1 || h > 12) return "";
    h = (h % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  }
  return h <= 23 && min <= 59 ? `${String(h).padStart(2, "0")}:${m[2]}` : "";
}

async function copyLegacy(motherId, profile) {
  const legacyChecklist = (profile.checklistItems || []).filter((i) => i.itemId && i.label);
  const checklist = legacyChecklist.length
    ? legacyChecklist.map((i, order) => ({ key: i.itemId, label: i.label, iconKey: i.iconKey || "", order, isDefault: false }))
    : DEFAULT_CHECKLIST.map((i, order) => ({ ...i, order, isDefault: true }));
  await ChecklistItem.insertMany(checklist.map((i) => ({ ...i, mother: motherId })), { ordered: false }).catch((e) => {
    if (e?.code !== 11000 && !e?.writeErrors?.every((w) => w.code === 11000)) throw e;
  });

  const reminders = (profile.medicationReminders || []).filter((r) => r.title);
  if (reminders.length) {
    await MedicationReminder.insertMany(reminders.map((r) => ({
      mother: motherId, title: r.title, dosage: r.dosage || "", timeLabel: r.timeLabel || "",
      timeOfDay: parseTimeOfDay(r.timeLabel), startDate: r.startDate || null, endDate: r.endDate || null, enabled: r.enabled !== false,
    })));
  }

  const meals = (profile.nutritionPlan || []).filter((m) => m.meal);
  if (meals.length) {
    await Meal.insertMany(meals.map((m) => ({
      mother: motherId, category: ["Breakfast", "Lunch", "Dinner"].includes(m.category) ? m.category : "Breakfast",
      meal: m.meal, weight: m.weight || "", macroA: m.macroA || "", macroB: m.macroB || "", macroC: m.macroC || "",
    })));
  }

  const entries = (profile.journalEntries || []).filter((j) => j.body);
  if (entries.length) {
    await JournalEntry.insertMany(entries.map((j) => ({ mother: motherId, body: j.body, createdAt: j._id.getTimestamp() })));
  }

  const v = profile.vitalsOverview || {};
  const bp = parseBloodPressure(v.bloodPressure);
  const vital = {
    ...(bp || {}),
    weightKg: parseWeightKg(v.weight),
    temperatureC: parseTemperatureC(v.temperature),
    hemoglobinGdl: parseHemoglobin(v.bloodLevel),
  };
  if ([vital.systolic, vital.weightKg, vital.temperatureC, vital.hemoglobinGdl].some((x) => x != null)) {
    await Vital.create({ mother: motherId, measuredAt: v.updatedAt || new Date(), source: "self", ...vital }).catch(() => null);
  }
}

/**
 * One-time, idempotent copy of the old embedded arrays into per-item collections.
 * The first caller atomically claims the migration; the originals stay on MotherProfile.
 */
export async function ensureMotherData(motherId) {
  const claimed = await MotherProfile.findOneAndUpdate(
    { account: motherId, legacyMigratedAt: null },
    { $set: { legacyMigratedAt: new Date() } },
    { new: false },
  ).lean();
  if (!claimed) return;

  try {
    await copyLegacy(motherId, claimed);
  } catch (error) {
    await MotherProfile.updateOne({ account: motherId }, { $set: { legacyMigratedAt: null } }); // let the next call retry
    throw error;
  }
}
