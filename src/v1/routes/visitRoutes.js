import express from "express";
import { requireAuth } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import { createVisit, deleteVisit, getVisit, listVisits, setVisitStatus, updateVisit } from "../controllers/visitController.js";
import { createVisitSchema, listVisitsSchema, patchVisitSchema, visitIdSchema, visitStatusSchema } from "../validation/motherSchemas.js";

const router = express.Router();
router.use(requireAuth);

router.get("/", v(listVisitsSchema), listVisits);
router.post("/", v(createVisitSchema), createVisit);
router.get("/:visitId", v(visitIdSchema), getVisit);
router.patch("/:visitId", v(patchVisitSchema), updateVisit);
router.patch("/:visitId/status", v(visitStatusSchema), setVisitStatus);
router.delete("/:visitId", v(visitIdSchema), deleteVisit);

export default router;
