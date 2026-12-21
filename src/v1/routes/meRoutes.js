import express from "express";
import { rateLimit } from "../../middleware/rateLimit.js";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import {
  changePasswordSchema,
  notificationTokenSchema,
  patchLanguageSchema,
  patchMotherTypeSchema,
  patchOnboardingSchema,
  patchProfileSchema,
} from "../validation/authSchemas.js";
import {
  changePassword,
  createNotificationToken,
  deleteNotificationToken,
  patchLanguage,
  patchMotherType,
  patchOnboarding,
  patchProfile,
} from "../controllers/meController.js";

import {
  createChecklistItem, deleteChecklistItem, journal, listChecklist, meals, patchChecklistItem, reminders, vitals,
} from "../controllers/motherDataController.js";
import {
  createBaby, createPregnancy, deleteBaby, getPregnancy, listBabies, listPregnancies, patchBaby, patchPregnancy,
} from "../controllers/pregnancyController.js";
import * as S from "../validation/motherSchemas.js";
import * as W from "../validation/workerSchemas.js";
import * as N from "../validation/notificationSchemas.js";
import { deleteNotification, getPreferences, listNotifications, listTokens, patchPreferences, patchToken, readAll, setRead, unreadCount } from "../controllers/notificationController.js";
import * as PU from "../validation/partnerUpdateSchemas.js";
import { listPartnerUpdates, respondToUpdate, sendPartnerUpdate, withdrawPartnerUpdate } from "../controllers/partnerUpdateController.js";
import * as E from "../validation/emergencySchemas.js";
import { createContact, deleteContact, listContacts, updateContact } from "../controllers/emergencyContactController.js";
import {
  approveCareRequest, createCareCode, declineCareRequest, listCareRequests, listCareTeam, revokeAllCareMembers, revokeCareMember, updateCareMember,
} from "../controllers/careTeamController.js";

const router = express.Router();

router.use(requireAuth);
router.patch("/profile", validateRequest(patchProfileSchema), patchProfile);
router.patch("/password", rateLimit("change-password", { limit: 10, windowSec: 3600, by: (req) => String(req.account._id) }), validateRequest(changePasswordSchema), changePassword);
router.patch("/language", validateRequest(patchLanguageSchema), patchLanguage);
router.patch("/mother-type", validateRequest(patchMotherTypeSchema), patchMotherType);
router.get("/notifications", validateRequest(N.listNotificationsSchema), listNotifications);
router.get("/notifications/unread-count", unreadCount);
router.post("/notifications/read-all", validateRequest(N.readAllSchema), readAll);
router.patch("/notifications/:id/read", validateRequest(N.setReadSchema), setRead);
router.delete("/notifications/:id", validateRequest(N.notificationIdSchema), deleteNotification);
router.get("/notification-preferences", getPreferences);
router.patch("/notification-preferences", validateRequest(N.patchPreferencesSchema), patchPreferences);
router.get("/notification-tokens", listTokens);
router.patch("/notification-tokens/:id", validateRequest(N.patchTokenSchema), patchToken);
router.post("/notification-tokens", validateRequest(notificationTokenSchema), createNotificationToken);
router.delete("/notification-tokens/:id", deleteNotificationToken);
router.patch("/onboarding", validateRequest(patchOnboardingSchema), patchOnboarding);

// ---- pregnancy & babies (mother only) ----
const motherOnly = requireRoles("mother");
router.get("/pregnancies", motherOnly, listPregnancies);
router.post("/pregnancies", motherOnly, validateRequest(S.createPregnancySchema), createPregnancy);
router.get("/pregnancies/:id", motherOnly, validateRequest(S.pregnancyIdSchema), getPregnancy);
router.patch("/pregnancies/:id", motherOnly, validateRequest(S.patchPregnancySchema), patchPregnancy);
router.get("/pregnancies/:id/babies", motherOnly, validateRequest(S.pregnancyIdSchema), listBabies);
router.post("/pregnancies/:id/babies", motherOnly, validateRequest(S.createBabySchema), createBaby);
router.patch("/pregnancies/:id/babies/:babyId", motherOnly, validateRequest(S.patchBabySchema), patchBaby);
router.delete("/pregnancies/:id/babies/:babyId", motherOnly, validateRequest(S.deleteBabySchema), deleteBaby);

// ---- partner check-ins ----
router.post("/partner-updates", requireRoles("partner"), validateRequest(PU.sendUpdateSchema), sendPartnerUpdate);
router.get("/partner-updates", validateRequest(PU.listUpdatesSchema), listPartnerUpdates);
router.delete("/partner-updates/:id", requireRoles("partner"), validateRequest(PU.updateIdSchema), withdrawPartnerUpdate);
router.post("/partner-updates/:id/respond", motherOnly, validateRequest(PU.respondSchema), respondToUpdate);

// ---- emergency contacts ----
router.get("/emergency-contacts", motherOnly, listContacts);
router.post("/emergency-contacts", motherOnly, validateRequest(E.createContactSchema), createContact);
router.patch("/emergency-contacts/:id", motherOnly, validateRequest(E.updateContactSchema), updateContact);
router.delete("/emergency-contacts/:id", motherOnly, validateRequest(E.contactIdSchema), deleteContact);

// ---- care team: mother approves who may see her pregnancy ----
router.post("/care-codes", motherOnly, validateRequest(W.createCareCodeSchema), createCareCode);
router.get("/care-requests", motherOnly, listCareRequests);
router.post("/care-requests/:id/approve", motherOnly, validateRequest(W.approveSchema), approveCareRequest);
router.post("/care-requests/:id/decline", motherOnly, validateRequest(W.careIdSchema), declineCareRequest);
router.get("/care-team", motherOnly, validateRequest(W.careTeamQuerySchema), listCareTeam);
router.delete("/care-team", motherOnly, validateRequest(W.careTeamQuerySchema), revokeAllCareMembers);
router.patch("/care-team/:id", motherOnly, validateRequest(W.updateMemberSchema), updateCareMember);
router.delete("/care-team/:id", motherOnly, validateRequest(W.careIdSchema), revokeCareMember);

// ---- checklist (partner can read) ----
router.get("/checklist-items", validateRequest(S.checklistListSchema), listChecklist);
router.post("/checklist-items", validateRequest(S.createChecklistSchema), createChecklistItem);
router.patch("/checklist-items/:id", validateRequest(S.patchChecklistSchema), patchChecklistItem);
router.delete("/checklist-items/:id", validateRequest(S.itemIdSchema), deleteChecklistItem);

// ---- medication reminders (partner can read) ----
router.get("/medication-reminders", validateRequest(S.listRemindersSchema), reminders.list);
router.post("/medication-reminders", validateRequest(S.createReminderSchema), reminders.create);
router.get("/medication-reminders/:id", validateRequest(S.itemIdSchema), reminders.get);
router.patch("/medication-reminders/:id", validateRequest(S.patchReminderSchema), reminders.update);
router.delete("/medication-reminders/:id", validateRequest(S.itemIdSchema), reminders.remove);

// ---- private to the mother: vitals, meals, journal ----
router.get("/vitals", validateRequest(S.listVitalsSchema), vitals.list);
router.post("/vitals", validateRequest(S.createVitalSchema), vitals.create);
router.get("/vitals/:id", validateRequest(S.itemIdSchema), vitals.get);
router.patch("/vitals/:id", validateRequest(S.patchVitalSchema), vitals.update);
router.delete("/vitals/:id", validateRequest(S.itemIdSchema), vitals.remove);

router.get("/meals", validateRequest(S.listMealsSchema), meals.list);
router.post("/meals", validateRequest(S.createMealSchema), meals.create);
router.get("/meals/:id", validateRequest(S.itemIdSchema), meals.get);
router.patch("/meals/:id", validateRequest(S.patchMealSchema), meals.update);
router.delete("/meals/:id", validateRequest(S.itemIdSchema), meals.remove);

router.get("/journal-entries", validateRequest(S.listSchema), journal.list);
router.post("/journal-entries", validateRequest(S.createJournalSchema), journal.create);
router.get("/journal-entries/:id", validateRequest(S.itemIdSchema), journal.get);
router.patch("/journal-entries/:id", validateRequest(S.patchJournalSchema), journal.update);
router.delete("/journal-entries/:id", validateRequest(S.itemIdSchema), journal.remove);

export default router;
