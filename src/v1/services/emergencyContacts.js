import Account from "../../models/Account.js";
import EmergencyContact from "../../models/EmergencyContact.js";
import MotherProfile from "../../models/MotherProfile.js";

export const MAX_CONTACTS = 10;

/** E.164 or "" . Accepts +234..., 234..., and Nigerian local 0XXXXXXXXXX. Never guesses anything else. */
export function normalizePhone(raw) {
  const v = String(raw || "").replace(/[\s()-]/g, "");
  if (/^\+[1-9]\d{6,14}$/.test(v)) return v;
  if (/^234\d{10}$/.test(v)) return `+${v}`;
  if (/^0[789]\d{9}$/.test(v)) return `+234${v.slice(1)}`;
  return "";
}

/** The channels an alert can use for this contact. */
export function contactChannels(c) {
  return [c.phone && "sms", c.email && "email", c.linkedAccount && "push"].filter(Boolean);
}

export const serializeContact = (c) => ({
  id: c._id, name: c.name, relationship: c.relationship, phone: c.phone, email: c.email, order: c.order,
  channels: contactChannels(c), informed: Boolean(c.consentedAt), createdAt: c.createdAt,
});

/** Link a contact to an app account only when their email matches exactly (enables push). */
export async function findLinkedAccount(email, ownerId) {
  if (!email) return null;
  const acct = await Account.findOne({ email, status: { $ne: "suspended" }, _id: { $ne: ownerId } }).select("_id").lean();
  return acct?._id || null;
}

/**
 * One-time, idempotent copy of the old embedded contacts. Only numbers we can normalise are copied;
 * the originals stay on the profile so nothing is lost. Returns how many could not be copied.
 */
export async function importLegacyContacts(motherId) {
  const claimed = await MotherProfile.findOneAndUpdate(
    { account: motherId, legacyContactsMigratedAt: null },
    { $set: { legacyContactsMigratedAt: new Date() } },
    { new: false },
  ).lean();
  if (!claimed) return;
  const seen = new Set();
  let order = 0;
  for (const legacy of claimed.emergencyContacts || []) {
    const phone = normalizePhone(legacy.phoneNumber);
    if (!legacy.name || !phone || seen.has(phone)) continue;
    seen.add(phone);
    await EmergencyContact.create({ owner: motherId, name: legacy.name, relationship: legacy.relationship || "", phone, order: order++ }).catch((e) => {
      if (e?.code !== 11000) throw e;
    });
  }
}

/**
 * Legacy "replace the whole list" writes (profile / dashboard PATCH, sign-up) now land in the real collection.
 * Contacts missing from the list are archived; ones with no usable phone are skipped, never invented.
 */
export async function replaceContacts(motherId, list) {
  await importLegacyContacts(motherId);
  const wanted = new Map();
  for (const item of list || []) {
    const phone = normalizePhone(item.phoneNumber ?? item.phone);
    if (item.name && phone && !wanted.has(phone)) wanted.set(phone, item);
  }
  const current = await EmergencyContact.find({ owner: motherId, deletedAt: null });
  for (const c of current) {
    if (!wanted.has(c.phone)) { c.deletedAt = new Date(); c.deletedBy = motherId; await c.save(); }
  }
  const have = new Set(current.filter((c) => !c.deletedAt).map((c) => c.phone));
  let order = have.size;
  for (const [phone, item] of wanted) {
    if (have.has(phone)) {
      await EmergencyContact.updateOne({ owner: motherId, phone, deletedAt: null }, { $set: { name: item.name, relationship: item.relationship || "" } });
    } else if (order < MAX_CONTACTS) {
      await EmergencyContact.create({ owner: motherId, name: item.name, relationship: item.relationship || "", phone, order: order++ });
    }
  }
}
