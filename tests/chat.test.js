import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, mum, mum2, dad, admin, M, calls, plan;
const api = async (who, method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  const ct = r.headers.get("content-type") || "";
  return { status: r.status, headers: r.headers, body: ct.includes("json") ? await r.json() : await r.text() };
};
const say = (who, content, headers) => api(who, "POST", "/chat/messages", { content }, headers);
const count = (who) => M.Chat.countDocuments({ account: who.account._id });

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  const { setChatBackend } = await import("../src/v1/controllers/chatController.js");
  calls = []; plan = { text: "Drink water and rest well.", fail: false };
  setChatBackend({
    generate: async (o) => { calls.push(o); if (plan.fail) throw new Error("groq down"); return { text: plan.text }; },
    stream: async (o) => { calls.push(o); return { textStream: (async function* () { yield "Hello "; if (plan.fail) throw new Error("dropped"); yield "there"; })() }; },
  });
  const m = async (p) => (await import(`../src/models/${p}.js`)).default;
  M = { Chat: await m("ChatMessageV1"), Account: await m("Account") };
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  mum = await createUser("mother", "mum@ch.dev", { motherType: "pregnant" });
  mum2 = await createUser("mother", "mum2@ch.dev", { motherType: "pregnant" });
  dad = await createUser("partner", "dad@ch.dev");
  admin = await createUser("admin", "admin@ch.dev");
  await (await m("MotherProfile")).create({ account: mum.account._id, fullName: "Ada Obi", dueDate: new Date(Date.now() + 120 * 86_400_000), phoneNumber: "+2348011111111" });
  await (await m("MotherProfile")).create({ account: mum2.account._id, fullName: "Bola" });
});
after(async () => { server?.close(); await dropTestDb(); });

test("roles, validation, and a normal turn (prompt carries only what it needs)", async () => {
  assert.equal((await say(admin, "hi")).status, 403);
  assert.equal((await api(admin, "GET", "/chat/messages")).status, 403);
  assert.equal((await say(mum, "")).status, 422);
  assert.equal((await say(mum, "x".repeat(2001))).status, 422);
  const r = await say(mum, "What foods are good for iron?");
  assert.equal(r.status, 200);
  assert.equal(r.body.data.content, "Drink water and rest well.");
  assert.equal(await count(mum), 2);
  const sys = calls[0].messages[0].content;
  assert.match(sys, /Ada/);
  assert.match(sys, /around week 2\d/);
  assert.doesNotMatch(sys, /Obi|2348011111111|ada@|ch\.dev|due date|emergency contact/i);
  assert.equal(calls[0].maxOutputTokens, 700);
  assert.ok(calls[0].abortSignal);
  assert.equal(calls[0].messages.at(-1).content, "What foods are good for iron?");
});

test("a mother with no known dates is never told she is 'around week 18'", async () => {
  await say(mum2, "Hello");
  assert.match(calls.at(-1).messages[0].content, /not known, so don't assume/);
  assert.doesNotMatch(calls.at(-1).messages[0].content, /week 18/);
  await say(dad, "How can I help her?");
  assert.match(calls.at(-1).messages[0].content, /partner/);
});

test("emergencies and self-harm get a fixed answer and never reach the model", async () => {
  const before = calls.length;
  for (const text of ["I have heavy bleeding right now", "My baby has not moved all day", "I keep having a severe headache and blurred vision", "I think my waters broke", "she is having a seizure"]) {
    const r = await say(mum2, text);
    assert.equal(r.status, 200, text);
    assert.equal(r.body.data.safety, "emergency", text);
    assert.match(r.body.data.content, /hospital|emergency number/i);
    await M.Chat.collection.updateMany({ account: mum2.account._id }, { $set: { createdAt: new Date(Date.now() - 2 * 60_000) } });
  }
  const sh = await say(mum2, "I want to kill myself");
  assert.equal(sh.body.data.safety, "self_harm");
  assert.match(sh.body.data.content, /not alone|trust/i);
  assert.equal(calls.length, before); // the model was never asked
  const history = (await api(mum2, "GET", "/chat/messages?limit=100")).body.data;
  assert.ok(history.some((m) => m.safety === "emergency")); // and it is saved in the history
  assert.equal((await say(mum2, "I am not bleeding, just tired")).body.data.safety, undefined); // ordinary text still goes to the assistant
});

test("a failed turn leaves no orphan question; empty answers are failures", async () => {
  const n = await count(dad);
  plan.fail = true;
  const f = await say(dad, "Will this work?");
  assert.equal(f.status, 503);
  assert.equal(f.body.errors[0].code, "unavailable");
  assert.equal(await count(dad), n);
  plan.fail = false; plan.text = "   ";
  assert.equal((await say(dad, "Hello?")).status, 503);
  assert.equal(await count(dad), n);
  plan.text = "Drink water and rest well.";
  assert.equal((await say(dad, "Try again")).status, 200);
});

test("replies that discourage care are replaced; ordinary advice passes", async () => {
  plan.text = "You don't need to see a doctor about this, just ignore your midwife.";
  const r = await say(dad, "Should I worry?");
  assert.match(r.body.data.content, /qualified health professional/);
  plan.text = "Most mild cramping is normal, but tell your midwife at your next visit.";
  assert.match((await say(dad, "Cramps?")).body.data.content, /mild cramping/);
  plan.text = "Drink water and rest well.";
});

test("usage limits: per minute with Retry-After, then per day", async () => {
  const u = await createUser("mother", "busy@ch.dev", { motherType: "pregnant" });
  await (await import("../src/models/MotherProfile.js")).default.create({ account: u.account._id, fullName: "Busy" });
  for (let i = 0; i < 6; i += 1) assert.equal((await say(u, `q${i}`)).status, 200);
  const limited = await say(u, "q7");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(await M.Chat.countDocuments({ account: u.account._id, content: "q7" }), 0); // refused turns are not stored
  await M.Chat.collection.updateMany({ account: u.account._id }, { $set: { createdAt: new Date(Date.now() - 2 * 3600_000) } }); // minute window clears
  assert.equal((await say(u, "q8")).status, 200);
  const { CHAT_LIMITS } = await import("../src/v1/controllers/chatController.js");
  await M.Chat.insertMany(Array.from({ length: CHAT_LIMITS.perDay }, (_, i) => ({ account: u.account._id, conversationKey: "primary", role: "user", content: `d${i}`, createdAt: new Date(Date.now() - 3 * 3600_000) })));
  const day = await say(u, "one more");
  assert.equal(day.status, 429);
  assert.match(day.body.detail, /today/);
});

test("history paging, single delete, clear, isolation", async () => {
  const hist = await api(mum, "GET", "/chat/messages?limit=1");
  assert.equal(hist.body.data.length, 1);
  assert.equal(hist.body.meta.hasMore, true);
  assert.equal(hist.body.data[0].role, "assistant");
  const older = await api(mum, "GET", `/chat/messages?limit=5&before=${hist.body.meta.nextBefore}`);
  assert.equal(older.body.data[0].role, "user");
  assert.equal((await api(mum2, "DELETE", `/chat/messages/${hist.body.data[0].id}`)).status, 404); // not hers
  assert.equal((await api(mum, "DELETE", `/chat/messages/${hist.body.data[0].id}`)).status, 200);
  assert.equal((await api(mum, "GET", "/chat/messages")).body.data.length, 1);
  assert.equal((await api(mum, "DELETE", "/chat/messages")).body.data.deleted, 1);
  assert.equal((await api(mum, "GET", "/chat/messages")).body.data.length, 0);
  assert.ok((await api(mum2, "GET", "/chat/messages")).body.data.length > 0); // other accounts untouched
});

test("retention: setting validated; expired history purged, recent kept", async () => {
  assert.equal((await api(mum, "GET", "/chat/settings")).body.data.retentionDays, 365);
  assert.equal((await api(mum, "PATCH", "/chat/settings", { retentionDays: 45 })).status, 422);
  assert.equal((await api(mum, "PATCH", "/chat/settings", { retentionDays: 30 })).body.data.retentionDays, 30);
  const mk = (ageDays, acct = mum) => M.Chat.create({ account: acct.account._id, conversationKey: "primary", role: "user", content: `age${ageDays}`, createdAt: new Date(Date.now() - ageDays * 86_400_000) });
  await mk(40); await mk(10); await mk(400, mum2); await mk(100, mum2);
  const { purgeExpiredChats } = await import("../src/workers/scheduler.js");
  await purgeExpiredChats();
  assert.deepEqual((await M.Chat.find({ account: mum.account._id }).lean()).map((m) => m.content), ["age10"]); // 30-day setting
  assert.equal(await M.Chat.countDocuments({ account: mum2.account._id, content: "age400" }), 0); // default 365
  assert.equal(await M.Chat.countDocuments({ account: mum2.account._id, content: "age100" }), 1);
  await api(mum2, "PATCH", "/chat/settings", { retentionDays: null }); // keep until I clear it
  await mk(900, mum2);
  await purgeExpiredChats();
  assert.equal(await M.Chat.countDocuments({ account: mum2.account._id, content: "age900" }), 1);
});

test("streaming: chunks then done; a mid-stream failure ends with an error event and no orphan", async () => {
  await M.Chat.deleteMany({ account: dad.account._id });
  const sse = async (who, content) => { const r = await fetch(`${base}/chat/messages?stream=true`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` }, body: JSON.stringify({ content }) }); return { status: r.status, text: await r.text() }; };
  const ok = await sse(dad, "stream please");
  assert.match(ok.text, /event: chunk\ndata: {"delta":"Hello "}/);
  assert.match(ok.text, /event: done/);
  assert.match(ok.text, /Hello there/);
  assert.equal(await count(dad), 2);
  plan.fail = true;
  await M.Chat.deleteMany({ account: dad.account._id });
  const bad = await sse(dad, "this will drop");
  assert.match(bad.text, /event: chunk/);
  assert.match(bad.text, /event: error/);
  assert.match(bad.text, /Assistant unavailable/);
  assert.doesNotMatch(bad.text, /event: done/);
  assert.equal(await count(dad), 0);
  plan.fail = false;
});
