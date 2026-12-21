import PartnerInvite from "../../models/PartnerInvite.js";
import PartnerProfile from "../../models/PartnerProfile.js";
import { emitEvent } from "../../messaging/outbox.js";
import { hashValue, randomCode } from "../../utils/authTokens.js";

// No 0/O or 1/I/L: codes get read aloud and typed from a screenshot.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const INVITE_DAYS = 7;
export const MAX_PARTNERS = 3;

/** Letters and digits only, upper case: "ayo-k7m2-9qpx" and "AYOK7M29QPX" are the same code. Old AYOMAMA1234 codes still work. */
export const canonicalCode = (raw) => String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export const displayCode = (canon) => (canon.startsWith("AYO") && canon.length === 11 ? `AYO-${canon.slice(3, 7)}-${canon.slice(7)}` : canon);
export const newCode = () => `AYO${randomCode(8, ALPHABET)}`; // 31^8 ≈ 8.5e11 possibilities (the old 4-digit codes had 9,000)

export const activeFilter = () => ({ usedAt: null, acceptedByAccount: null, revokedAt: null, expiresAt: { $gt: new Date() } });

export function findActiveInvite(raw) {
  const canon = canonicalCode(raw);
  if (!canon) return Promise.resolve(null);
  return PartnerInvite.findOne({ ...activeFilter(), $or: [{ tokenHash: hashValue(canon) }, { tokenHash: hashValue(String(raw).trim()) }, { inviteCode: canon }, { token: canon }] });
}

/** Marks an invite used in one atomic step; of two simultaneous claims only one wins. */
export const claimInvite = (id) => PartnerInvite.findOneAndUpdate({ _id: id, ...activeFilter() }, { $set: { usedAt: new Date() } }, { new: true });
export const releaseInvite = (id) => PartnerInvite.updateOne({ _id: id }, { $set: { usedAt: null, acceptedByAccount: null } });

export const maskEmail = (email) => {
  const [name, domain] = String(email || "").split("@");
  return name && domain ? `${name[0]}${"*".repeat(Math.max(2, name.length - 1))}@${domain}` : "";
};

export const linkedPartnerCount = (motherId) => PartnerProfile.countDocuments({ linkedMotherAccount: motherId });

export function notifyPartnerJoined(motherId, partnerName) {
  return emitEvent("notification.requested", {
    recipientAccountIds: [String(motherId)], category: "partner_update",
    title: "Your partner joined AYOMAMA", body: `${String(partnerName || "Your partner").split(/\s+/)[0]} accepted your invite and can now follow your pregnancy.`, data: { type: "partner_joined" },
  }, { dedupeKey: `partner-joined:${motherId}:${Date.now()}` });
}
