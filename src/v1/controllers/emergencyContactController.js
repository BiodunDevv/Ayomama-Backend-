import EmergencyContact from "../../models/EmergencyContact.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { MAX_CONTACTS, contactChannels, findLinkedAccount, importLegacyContacts, normalizePhone, serializeContact } from "../services/emergencyContacts.js";

const invalid = (res, req, detail, field, code) =>
  sendProblem(res, req, { type: "/problems/validation-error", title: "Validation failed", status: 422, detail, errors: [{ field, code }] });
const live = (owner) => ({ owner, deletedAt: null });

export async function listContacts(req, res) {
  await importLegacyContacts(req.account._id);
  const contacts = await EmergencyContact.find(live(req.account._id)).sort({ order: 1, createdAt: 1 }).lean();
  return sendSuccess(res, { message: "Emergency contacts loaded.", data: contacts.map(serializeContact), meta: { total: contacts.length, max: MAX_CONTACTS } });
}

export async function createContact(req, res) {
  await importLegacyContacts(req.account._id);
  const b = req.validated.body;
  const phone = b.phone ? normalizePhone(b.phone) : "";
  if (b.phone && !phone) return invalid(res, req, "Enter the phone number with its country code, e.g. +2348012345678.", "phone", "invalid_phone");
  const email = b.email || "";
  if (!phone && !email) return invalid(res, req, "Add a phone number or an email so this person can be reached.", "phone", "no_reachable_channel");
  const count = await EmergencyContact.countDocuments(live(req.account._id));
  if (count >= MAX_CONTACTS) {
    return sendProblem(res, req, { type: "/problems/conflict", title: "Contact limit reached", status: 409, detail: `You can save up to ${MAX_CONTACTS} emergency contacts.`, errors: [{ field: "contacts", code: "limit_reached" }] });
  }
  try {
    const contact = await EmergencyContact.create({
      owner: req.account._id, name: b.name, relationship: b.relationship || "", phone, email,
      linkedAccount: await findLinkedAccount(email, req.account._id), order: count, consentedAt: b.contactInformed ? new Date() : null,
    });
    return sendSuccess(res, { status: 201, message: "Emergency contact saved.", data: serializeContact(contact) });
  } catch (error) {
    if (error?.code === 11000) return sendProblem(res, req, { type: "/problems/conflict", title: "Already saved", status: 409, detail: "A contact with this phone number already exists.", errors: [{ field: "phone", code: "duplicate" }] });
    throw error;
  }
}

export async function updateContact(req, res) {
  const contact = await EmergencyContact.findOne({ _id: req.validated.params.id, ...live(req.account._id) });
  if (!contact) return notFound(res, req, "Emergency contact not found");
  const b = req.validated.body;
  if (b.phone !== undefined) {
    const phone = b.phone ? normalizePhone(b.phone) : "";
    if (b.phone && !phone) return invalid(res, req, "Enter the phone number with its country code.", "phone", "invalid_phone");
    contact.phone = phone;
  }
  if (b.email !== undefined) { contact.email = b.email || ""; contact.linkedAccount = await findLinkedAccount(contact.email, req.account._id); }
  if (b.name !== undefined) contact.name = b.name;
  if (b.relationship !== undefined) contact.relationship = b.relationship;
  if (b.order !== undefined) contact.order = b.order;
  if (b.contactInformed !== undefined) contact.consentedAt = b.contactInformed ? contact.consentedAt || new Date() : null;
  if (!contactChannels(contact).length) return invalid(res, req, "A contact needs a phone number or an email so they can be reached.", "phone", "no_reachable_channel");
  try {
    await contact.save();
  } catch (error) {
    if (error?.code === 11000) return sendProblem(res, req, { type: "/problems/conflict", title: "Already saved", status: 409, detail: "A contact with this phone number already exists.", errors: [{ field: "phone", code: "duplicate" }] });
    throw error;
  }
  return sendSuccess(res, { message: "Emergency contact updated.", data: serializeContact(contact) });
}

export async function deleteContact(req, res) {
  const contact = await EmergencyContact.findOneAndUpdate(
    { _id: req.validated.params.id, ...live(req.account._id) },
    { $set: { deletedAt: new Date(), deletedBy: req.account._id } },
  );
  if (!contact) return notFound(res, req, "Emergency contact not found");
  return sendSuccess(res, { message: "Emergency contact removed.", data: { id: contact._id } });
}
