import express from "express";
import {
  forgotPassword,
  login,
  listSessions,
  logout,
  logoutAll,
  me,
  refresh,
  registerHealthWorker,
  registerMother,
  registerPartner,
  resetPassword,
  revokeSession,
  verifyResetOtp,
} from "../controllers/authController.js";
import { listHealthProfessionals as listHealthProfessionalsController } from "../controllers/healthProfessionalController.js";
import { requireAuth } from "../../middleware/authV1.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import {
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  registerHealthWorkerSchema,
  registerMotherSchema,
  registerPartnerSchema,
  resetPasswordSchema,
  otpSchema,
  sessionIdSchema,
} from "../validation/authSchemas.js";

const router = express.Router();

const emailOf = (req) => String(req.body?.email || "").toLowerCase();
const signupLimit = rateLimit("register", { limit: 10, windowSec: 3600, detail: "Too many sign-ups from this network. Please try again later." });
// Both the address and the email are counted: one guesser can't hammer one account, one account can't be hit from many places for free.
const loginLimit = [rateLimit("login-ip", { limit: 40, windowSec: 900 }), rateLimit("login-email", { limit: 12, windowSec: 900, by: emailOf })];
const otpSendLimit = [rateLimit("otp-send-ip", { limit: 10, windowSec: 3600 }), rateLimit("otp-send-email", { limit: 3, windowSec: 3600, by: emailOf })];
const otpTryLimit = [rateLimit("otp-try-ip", { limit: 30, windowSec: 900 }), rateLimit("otp-try-email", { limit: 15, windowSec: 900, by: emailOf })];

router.post("/register/mother", signupLimit, validateRequest(registerMotherSchema), registerMother);
router.post("/register/partner", signupLimit, validateRequest(registerPartnerSchema), registerPartner);
router.post("/register/health-worker", signupLimit, validateRequest(registerHealthWorkerSchema), registerHealthWorker);
router.post("/login", ...loginLimit, validateRequest(loginSchema), login);
router.post("/refresh", rateLimit("refresh", { limit: 60, windowSec: 900 }), validateRequest(refreshSchema), refresh);
router.post("/logout", requireAuth, logout);
router.post("/logout-all", requireAuth, logoutAll);
router.get("/sessions", requireAuth, listSessions);
router.delete("/sessions/:id", requireAuth, validateRequest(sessionIdSchema), revokeSession);
router.post("/forgot-password", ...otpSendLimit, validateRequest(forgotPasswordSchema), forgotPassword);
router.post("/verify-reset-otp", ...otpTryLimit, validateRequest(otpSchema), verifyResetOtp);
router.post("/reset-password", ...otpTryLimit, validateRequest(resetPasswordSchema), resetPassword);
router.get("/me", requireAuth, me);
router.get("/health-professionals", requireAuth, listHealthProfessionalsController);

export default router;
