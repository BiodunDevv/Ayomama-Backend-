import express from "express";
import { requireAuth, requireRoles } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import { listNearbyHospitals } from "../controllers/emergencyController.js";
import { createAlert, getAlert, listAlerts } from "../controllers/emergencyAlertController.js";
import * as S from "../validation/emergencySchemas.js";

const router = express.Router();
router.use(requireAuth);

router.get("/hospitals", v(S.hospitalsSchema), listNearbyHospitals);
router.post("/alerts", requireRoles("mother"), v(S.createAlertSchema), createAlert);
router.get("/alerts", requireRoles("mother"), v(S.listAlertsSchema), listAlerts);
router.get("/alerts/:id", requireRoles("mother"), v(S.alertIdSchema), getAlert);

export default router;
