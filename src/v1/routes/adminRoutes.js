import express from "express";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { adminLogin, adminForgotPassword, adminResetPassword } from "../controllers/authController.js";
import { adminMe, createAdmin, listAdmins, updateAccountStatus, updateAdmin } from "../controllers/adminController.js";
import * as Ops from "../controllers/adminOpsController.js";
import * as S from "../validation/communitySchemas.js";
import {
  createAdminSchema, forgotPasswordSchema, loginSchema, resetPasswordSchema, updateAccountStatusSchema, updateAdminSchema,
} from "../validation/authSchemas.js";

const router = express.Router();
const staff = [requireAuth, requireRoles("admin", "super_admin")];

const em = (req) => String(req.body?.email || "").toLowerCase();
router.post("/auth/login", rateLimit("admin-login-ip", { limit: 20, windowSec: 900 }), rateLimit("admin-login-email", { limit: 8, windowSec: 900, by: em }), validateRequest(loginSchema), adminLogin);
router.post("/auth/forgot-password", rateLimit("otp-send-ip", { limit: 10, windowSec: 3600 }), rateLimit("otp-send-email", { limit: 3, windowSec: 3600, by: em }), validateRequest(forgotPasswordSchema), adminForgotPassword);
router.post("/auth/reset-password", rateLimit("otp-try-ip", { limit: 30, windowSec: 900 }), rateLimit("otp-try-email", { limit: 15, windowSec: 900, by: em }), validateRequest(resetPasswordSchema), adminResetPassword);
router.get("/me", ...staff, adminMe);
router.post("/admins", requireAuth, requireRoles("super_admin"), validateRequest(createAdminSchema), createAdmin);
router.get("/admins", ...staff, listAdmins);
router.patch("/admins/:id", requireAuth, requireRoles("super_admin"), validateRequest(updateAdminSchema), updateAdmin);
router.patch("/accounts/:id/status", requireAuth, requireRoles("super_admin"), validateRequest(updateAccountStatusSchema), updateAccountStatus);

router.get("/overview", ...staff, Ops.overview);
router.get("/accounts", ...staff, validateRequest(S.listAccountsSchema), Ops.listAccounts);
router.get("/accounts/:id", ...staff, validateRequest(S.accountIdSchema), Ops.getAccount);
router.post("/accounts/:id/community-mute", ...staff, validateRequest(S.muteSchema), Ops.muteAccount);
router.delete("/accounts/:id/community-mute", ...staff, validateRequest(S.accountIdSchema), Ops.unmuteAccount);
router.get("/moderation/reports", ...staff, validateRequest(S.listReportsSchema), Ops.listReports);
router.post("/moderation/reports/:id/resolve", ...staff, validateRequest(S.resolveReportSchema), Ops.resolveReport);
router.patch("/moderation/content/:targetType/:id", ...staff, validateRequest(S.moderateContentSchema), Ops.setContentModeration);
router.get("/audit-events", ...staff, validateRequest(S.auditQuerySchema), Ops.listAuditEvents);

export default router;
