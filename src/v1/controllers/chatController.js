import { groq } from "@ai-sdk/groq";
import { generateText, streamText } from "ai";
import ChatMessageV1 from "../../models/ChatMessageV1.js";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { notFound } from "../utils/access.js";
import { buildMotherContext } from "../utils/motherContext.js";
import { getProfileForAccount } from "../utils/profileResolver.js";
import { filterReply, triage } from "../services/chatSafety.js";

export const CHAT_LIMITS = { perMinute: 6, perDay: 60, historyForModel: 12, timeoutMs: 45_000 };
const CHAT_ROLES = ["mother", "partner", "health_worker"];
const KEY = "primary";

// Swappable so tests never call a real model.
let backend = { generate: (o) => generateText(o), stream: (o) => streamText(o) };
export function setChatBackend(next) { backend = { ...backend, ...next }; }

const LANGUAGES = { yo: "Yoruba", ig: "Igbo", ha: "Hausa", en: "English" };
const serialize = (m) => ({ id: m._id, role: m.role, content: m.content, createdAt: m.createdAt, ...(m.meta?.safety ? { safety: m.meta.safety } : {}) });

/** Only what the answer needs: a first name and the stage. No due date, contacts, or support circle leave the server. */
function buildSystemPrompt(account, profile, context, isFirst) {
  const firstName = String(profile?.fullName || "").trim().split(/\s+/)[0];
  const stage = account.role === "health_worker" ? "The user is a health worker looking for general information." : account.role === "partner"
    ? `The user is the partner of a pregnant or postpartum mother${context?.pregnancyWeek ? `, around week ${context.pregnancyWeek}` : ""}.`
    : context?.postpartumAgeWeeks != null ? `The user is a postpartum mother, about ${context.postpartumAgeWeeks} weeks after birth.`
    : context?.pregnancyWeek ? `The user is pregnant, around week ${context.pregnancyWeek}.` : "The user is a mother; her stage of pregnancy is not known, so don't assume one.";
  return `You are Favour, the AI assistant of AYOMAMA, a maternal health app.
Always answer in ${LANGUAGES[account.language] || "English"}. Be warm, concise, practical and safety-first.
${stage}
${firstName ? `Her name is ${firstName}.` : ""}
${isFirst ? "This is the start of the chat: introduce yourself briefly." : ""}
You are not a doctor. For anything severe, unclear or worrying, tell the user to see a health professional or go to a hospital. Never diagnose, never give drug doses, and never tell the user to skip or delay care.
Keep answers culturally appropriate and under 200 words.`;
}

async function guardRole(req, res) {
  if (CHAT_ROLES.includes(req.account.role)) return true;
  sendProblem(res, req, { type: "/problems/forbidden", title: "Forbidden", status: 403, detail: "The assistant is not available for this account type.", errors: [{ field: "role", code: "forbidden_role" }] });
  return false;
}

export async function listMessages(req, res) {
  if (!(await guardRole(req, res))) return;
  const { limit, before } = req.validated.query;
  const rows = await ChatMessageV1.find({ account: req.account._id, conversationKey: KEY, ...(before ? { _id: { $lt: before } } : {}) }).sort({ _id: -1 }).limit(limit + 1).lean();
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return sendSuccess(res, {
    message: "Chat history loaded successfully.", data: page.map(serialize),
    meta: { hasMore, nextBefore: hasMore ? String(page[0]._id) : null, retentionDays: req.account.chatRetentionDays ?? null },
  });
}

export async function clearMessages(req, res) {
  const r = await ChatMessageV1.deleteMany({ account: req.account._id, conversationKey: KEY });
  return sendSuccess(res, { message: "Chat cleared successfully.", data: { deleted: r.deletedCount } });
}

export async function deleteMessage(req, res) {
  const m = await ChatMessageV1.findOneAndDelete({ _id: req.validated.params.id, account: req.account._id });
  if (!m) return notFound(res, req, "Message not found");
  return sendSuccess(res, { message: "Message deleted.", data: { id: m._id } });
}

export async function getSettings(req, res) {
  return sendSuccess(res, { message: "Chat settings loaded.", data: { retentionDays: req.account.chatRetentionDays ?? null, limits: { perMinute: CHAT_LIMITS.perMinute, perDay: CHAT_LIMITS.perDay } } });
}
export async function patchSettings(req, res) {
  req.account.chatRetentionDays = req.validated.body.retentionDays;
  await req.account.save();
  return sendSuccess(res, { message: "Chat settings saved.", data: { retentionDays: req.account.chatRetentionDays ?? null } });
}

async function overLimit(account) {
  const now = Date.now();
  const [minute, day] = await Promise.all(
    [60_000, 86_400_000].map((ms) => ChatMessageV1.countDocuments({ account, conversationKey: KEY, role: "user", createdAt: { $gt: new Date(now - ms) } })),
  );
  if (minute >= CHAT_LIMITS.perMinute) return { retryAfter: 60, detail: "You're sending messages very quickly. Please wait a minute." };
  if (day >= CHAT_LIMITS.perDay) return { retryAfter: 3600, detail: "You've reached today's message limit for the assistant. Please try again tomorrow, or contact your health worker for urgent questions." };
  return null;
}

export async function createMessage(req, res) {
  if (!(await guardRole(req, res))) return;
  const { content } = req.validated.body;

  const limited = await overLimit(req.account._id);
  if (limited) {
    res.setHeader("Retry-After", String(limited.retryAfter));
    return sendProblem(res, req, { type: "/problems/too-many-requests", title: "Too many messages", status: 429, detail: limited.detail, errors: [{ field: "content", code: "rate_limited" }] });
  }

  const wantsStream = req.headers.accept?.includes("text/event-stream") || req.query.stream === "true";
  const user = await ChatMessageV1.create({ account: req.account._id, conversationKey: KEY, role: "user", content });

  // Emergencies and self-harm get a fixed, human-reviewed answer; the model is never asked.
  const flagged = triage(content);
  if (flagged) {
    const saved = await ChatMessageV1.create({ account: req.account._id, conversationKey: KEY, role: "assistant", content: flagged.reply, meta: { safety: flagged.level } });
    if (wantsStream) {
      res.setHeader("Content-Type", "text/event-stream"); res.setHeader("Cache-Control", "no-cache");
      res.write(`event: done\ndata: ${JSON.stringify(serialize(saved))}\n\n`);
      return res.end();
    }
    return sendSuccess(res, { message: "Chat response created successfully.", data: serialize(saved) });
  }

  const rollback = () => ChatMessageV1.deleteOne({ _id: user._id }).catch(() => {}); // a failed turn leaves no orphan question, so a retry is clean
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CHAT_LIMITS.timeoutMs);
  res.on("close", () => { if (!res.writableEnded) abort.abort(); });

  try {
    const [profile, context, history] = await Promise.all([
      getProfileForAccount(req.account), buildMotherContext(req.account),
      ChatMessageV1.find({ account: req.account._id, conversationKey: KEY, role: { $in: ["user", "assistant"] } }).sort({ _id: -1 }).limit(CHAT_LIMITS.historyForModel).lean(),
    ]);
    const options = {
      model: groq("openai/gpt-oss-120b"), temperature: 0.3, maxOutputTokens: 700, topP: 0.9, abortSignal: abort.signal,
      messages: [{ role: "system", content: buildSystemPrompt(req.account, profile, context, history.length <= 1) }, ...history.reverse().map((m) => ({ role: m.role, content: m.content }))],
    };

    if (!wantsStream) {
      const out = await backend.generate(options);
      if (!out.text?.trim()) throw new Error("empty model answer");
      const saved = await ChatMessageV1.create({ account: req.account._id, conversationKey: KEY, role: "assistant", content: filterReply(out.text) });
      return sendSuccess(res, { message: "Chat response created successfully.", data: serialize(saved) });
    }

    res.setHeader("Content-Type", "text/event-stream"); res.setHeader("Cache-Control", "no-cache"); res.setHeader("Connection", "keep-alive");
    const socketServer = (await import("../../realtime/socketServer.js")).getSocketServer();
    const room = `account:${req.account._id}`;
    let text = "";
    const result = await backend.stream(options);
    for await (const delta of result.textStream) {
      text += delta;
      socketServer?.to(room).emit("chat:chunk", { delta });
      res.write(`event: chunk\ndata: ${JSON.stringify({ delta })}\n\n`);
    }
    if (abort.signal.aborted) throw new Error("aborted");
    if (!text.trim()) throw new Error("empty model answer");
    const final = filterReply(text);
    const saved = await ChatMessageV1.create({ account: req.account._id, conversationKey: KEY, role: "assistant", content: final });
    socketServer?.to(room).emit("chat:done", serialize(saved));
    res.write(`event: done\ndata: ${JSON.stringify({ ...serialize(saved), replaced: final !== text })}\n\n`); // `replaced`: the app must show `content`, not the streamed chunks
    return res.end();
  } catch (_error) {
    await rollback();
    const problem = { type: "/problems/service-unavailable", title: "Assistant unavailable", status: 503, detail: "The assistant couldn't answer just now. Your message was not sent. Please try again.", errors: [{ field: "assistant", code: "unavailable" }] };
    if (res.headersSent) { if (!res.writableEnded && !abort.signal.aborted) { res.write(`event: error\ndata: ${JSON.stringify(problem)}\n\n`); } return res.end(); }
    return sendProblem(res, req, problem);
  } finally {
    clearTimeout(timer);
  }
}
