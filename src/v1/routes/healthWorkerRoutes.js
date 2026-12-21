import express from "express";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import { addHealthLog, createPatient, getHealthWorkerDashboardSummary, getUpcomingVisits } from "../controllers/healthWorkerController.js";
import {
  archiveHealthLog, archivePatient, correctHealthLog, getHealthLog, getPatient, listHealthLogs, listPatients, patchPatient,
} from "../controllers/patientController.js";
import {
  archiveWorkerVisit, createWorkerVisit, getWorkerVisit, listWorkerVisits, setWorkerVisitStatus, updateWorkerVisit,
} from "../controllers/workerVisitController.js";
import { getSharedOverview, leaveCareTeam, listMyCareTeams, redeemCareCode } from "../controllers/careTeamController.js";
import * as S from "../validation/workerSchemas.js";

const router = express.Router();
router.use(requireAuth);
router.use(requireRoles("health_worker"));

router.get("/dashboard", getHealthWorkerDashboardSummary);
router.get("/upcoming", getUpcomingVisits);

// patients
router.get("/patients", v(S.listPatientsSchema), listPatients);
router.post("/patients", v(S.createPatientSchema), createPatient);
router.get("/patients/:patientId", v(S.patientIdSchema), getPatient);
router.patch("/patients/:patientId", v(S.patchPatientSchema), patchPatient);
router.delete("/patients/:patientId", v(S.archiveSchema), archivePatient);

// health logs
router.get("/patients/:patientId/healthlogs", v(S.listLogsSchema), listHealthLogs);
router.post("/patients/:patientId/healthlogs", v(S.addHealthLogSchema), addHealthLog);
router.get("/patients/:patientId/healthlogs/:logId", v(S.logIdSchema), getHealthLog);
router.patch("/patients/:patientId/healthlogs/:logId", v(S.correctLogSchema), correctHealthLog);
router.delete("/patients/:patientId/healthlogs/:logId", v(S.archiveLogSchema), archiveHealthLog);

// visits
router.get("/visits", v(S.listVisitsSchema), listWorkerVisits);
router.post("/visits", v(S.createVisitSchema), createWorkerVisit);
router.post("/patients/:patientId/visits", v(S.createVisitForPatientSchema), createWorkerVisit);
router.get("/visits/:visitId", v(S.visitIdSchema), getWorkerVisit);
router.patch("/visits/:visitId", v(S.patchVisitSchema), updateWorkerVisit);
router.patch("/visits/:visitId/status", v(S.visitStatusSchema), setWorkerVisitStatus);
router.delete("/visits/:visitId", v(S.visitIdSchema), archiveWorkerVisit);

// care team (mother-approved sharing)
router.post("/care-requests", v(S.redeemSchema), redeemCareCode);
router.get("/care-team", listMyCareTeams);
router.get("/care-team/:grantId", v(S.grantIdSchema), getSharedOverview);
router.delete("/care-team/:grantId", v(S.grantIdSchema), leaveCareTeam);

export default router;
