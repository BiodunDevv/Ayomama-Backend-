import express from "express";
import { requireAuth } from "../../middleware/authV1.js";
import { validateRequest as v } from "../../middleware/validateRequest.js";
import { clearMessages, createMessage, deleteMessage, getSettings, listMessages, patchSettings } from "../controllers/chatController.js";
import * as S from "../validation/chatSchemas.js";

const router = express.Router();
router.use(requireAuth);

router.get("/messages", v(S.listChatSchema), listMessages);
router.post("/messages", v(S.sendChatSchema), createMessage);
router.delete("/messages", clearMessages);
router.delete("/messages/:id", v(S.chatIdSchema), deleteMessage);
router.get("/settings", getSettings);
router.patch("/settings", v(S.chatSettingsSchema), patchSettings);

export default router;
