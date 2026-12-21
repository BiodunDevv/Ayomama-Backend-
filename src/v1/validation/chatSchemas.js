import { z } from "zod";
import { objectId } from "./common.js";

export const listChatSchema = z.object({ query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(50), before: objectId.optional() }) });
export const sendChatSchema = z.object({ body: z.object({ content: z.string().trim().min(1).max(2000) }) });
export const chatIdSchema = z.object({ params: z.object({ id: objectId }) });
export const chatSettingsSchema = z.object({ body: z.object({ retentionDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.null()]) }) });
