import express from "express";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { acceptPartnerInvite, createPartnerInvite, getPartnerInvite, leaveMother, listPartnerInvites, removePartner, revokePartnerInvite } from "../controllers/partnerInviteController.js";
import { inviteAccountSchema, inviteIdSchema, inviteParamsSchema, inviteSchema } from "../validation/authSchemas.js";

const router = express.Router();
const byAccount = (req) => String(req.account?._id);

router.get("/", requireAuth, requireRoles("mother"), listPartnerInvites);
router.post("/", requireAuth, rateLimit("invite-create", { limit: 5, windowSec: 86_400, by: byAccount, detail: "You've created many invites today. Please try again tomorrow." }), validateRequest(inviteSchema), createPartnerInvite);
router.delete("/link", requireAuth, requireRoles("partner"), leaveMother);
router.delete("/partners/:accountId", requireAuth, requireRoles("mother"), validateRequest(inviteAccountSchema), removePartner);
router.delete("/:id", requireAuth, requireRoles("mother"), validateRequest(inviteIdSchema), revokePartnerInvite);
// Public lookups are throttled hard: codes are long, but nobody should be able to hammer them.
router.get("/:token", rateLimit("invite-lookup", { limit: 20, windowSec: 900 }), validateRequest(inviteParamsSchema), getPartnerInvite);
router.post("/:token/accept", requireAuth, rateLimit("invite-accept", { limit: 10, windowSec: 900, by: byAccount }), validateRequest(inviteParamsSchema), acceptPartnerInvite);

export default router;
