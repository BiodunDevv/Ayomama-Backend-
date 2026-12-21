import PartnerProfile from "../../models/PartnerProfile.js";
import { buildMotherSummary } from "../services/motherSummary.js";

export async function getLinkedMotherAccountId(account) {
  if (account.role === "mother") return account._id;
  if (account.role !== "partner") return null;

  const partnerProfile = await PartnerProfile.findOne({ account: account._id }).lean();
  return partnerProfile?.linkedMotherAccount || null;
}

/** Kept for existing callers (notification feed, dashboard). Delegates to the honest projection. */
export async function buildMotherContext(account) {
  const motherAccountId = await getLinkedMotherAccountId(account);
  return motherAccountId ? buildMotherSummary(motherAccountId) : null;
}
