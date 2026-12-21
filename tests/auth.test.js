import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, M, T;
const call = async (method, path, { body, token, headers } = {}) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
};
let n = 0;
const uniq = (p = "u") => `${p}${++n}-${Date.now()}@auth.dev`;
const PW = "Sturdy-pass1";
const mother = (email, extra = {}) => ({ email, password: PW, motherType: "pregnant", fullName: "Ada Obi", ...extra });
const login = (email, password = PW) => call("POST", "/auth/login", { body: { email, password } });

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  M = { Account: (await import("../src/models/Account.js")).default, Invite: (await import("../src/models/PartnerInvite.js")).default, Partner: (await import("../src/models/PartnerProfile.js")).default, Mother: (await import("../src/models/MotherProfile.js")).default, Audit: (await import("../src/models/AuditEvent.js")).default };
  T = await import("../src/utils/authTokens.js");
  await M.Invite.init();
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
});
// Every test starts with fresh rate-limit windows (all requests come from 127.0.0.1).
beforeEach(async () => { await (await import("../src/models/RateLimit.js")).default.deleteMany({}); });
after(async () => { server?.close(); await dropTestDb(); });

test("password policy and sign-up", async () => {
  const e = uniq();
  assert.equal((await call("POST", "/auth/register/mother", { body: mother(e, { password: "short1" }) })).status, 422);
  assert.equal((await call("POST", "/auth/register/mother", { body: mother(e, { password: "onlyletters" }) })).status, 422);
  assert.equal((await call("POST", "/auth/register/mother", { body: mother(e, { password: "a1".repeat(40) }) })).status, 422); // >72 bytes would be silently cut by bcrypt
  const ok = await call("POST", "/auth/register/mother", { body: mother(e) });
  assert.equal(ok.status, 201);
  assert.ok(ok.body.data.tokens.accessToken);
  assert.equal((await call("POST", "/auth/register/mother", { body: mother(e) })).status, 409);
});

test("login never reveals which part was wrong, and the access token is session-bound", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  const unknown = await login(uniq("ghost"), PW), wrong = await login(e, "Wrong-pass9");
  assert.equal(unknown.status, 401);
  assert.deepEqual([wrong.status, wrong.body.errors, wrong.body.detail], [401, unknown.body.errors, unknown.body.detail]); // identical answers
  const ok = await login(e);
  const me = await call("GET", "/auth/me", { token: ok.body.data.tokens.accessToken });
  assert.equal(me.status, 200);
  const legacy = T.signAccessToken({ sub: String(me.body.data.id || me.body.data._id || ""), role: "mother" }); // no sid: refused
  assert.equal((await call("GET", "/auth/me", { token: legacy })).status, 401);
});

test("lockout after repeated wrong passwords, even the right one is refused until it ends", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  for (let i = 0; i < 5; i += 1) assert.equal((await login(e, "Wrong-pass9")).status, 401);
  const locked = await login(e);
  assert.equal(locked.status, 429);
  assert.equal(locked.body.errors[0].code, "account_locked");
  assert.ok(Number(locked.headers.get("retry-after")) > 800);
  assert.ok(await M.Audit.exists({ action: "auth.account_locked" }));
  await M.Account.updateOne({ email: e }, { $set: { "security.lockedUntil": new Date(Date.now() - 1000) } });
  assert.equal((await login(e)).status, 200); // lock expired
  assert.equal((await M.Account.findOne({ email: e }).lean()).security.failedLogins, 0);
});

test("rate limiter: per-email window answers 429 with Retry-After", async () => {
  const e = uniq("rl");
  let last;
  for (let i = 0; i < 13; i += 1) last = await call("POST", "/auth/login", { body: { email: e, password: "Nope-nope1" } });
  assert.equal(last.status, 429);
  assert.equal(last.body.errors[0].code, "rate_limited");
  assert.ok(Number(last.headers.get("retry-after")) >= 1);
});

test("suspended accounts cannot sign in or refresh", async () => {
  const e = uniq();
  const reg = await call("POST", "/auth/register/mother", { body: mother(e) });
  await M.Account.updateOne({ email: e }, { $set: { status: "suspended" } });
  assert.equal((await login(e)).body.errors[0].code, "suspended");
  assert.equal((await call("POST", "/auth/refresh", { body: { refreshToken: reg.body.data.tokens.refreshToken } })).status, 403);
});

test("refresh tokens rotate; reusing an old one revokes the whole login", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  const first = (await login(e)).body.data.tokens;
  const second = await call("POST", "/auth/refresh", { body: { refreshToken: first.refreshToken } });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.data.tokens.refreshToken, first.refreshToken);
  const replay = await call("POST", "/auth/refresh", { body: { refreshToken: first.refreshToken } }); // an attacker (or a bug) replays the old token
  assert.equal(replay.status, 401);
  assert.equal(replay.body.errors[0].code, "reused");
  assert.equal((await call("POST", "/auth/refresh", { body: { refreshToken: second.body.data.tokens.refreshToken } })).status, 401); // the legitimate descendant is revoked too
  assert.equal((await call("GET", "/auth/me", { token: second.body.data.tokens.accessToken })).status, 401);
  assert.ok(await M.Audit.exists({ action: "auth.refresh_token_reuse" }));

  const other = (await login(e)).body.data.tokens; // a different login on another device is untouched
  assert.equal((await call("GET", "/auth/me", { token: other.accessToken })).status, 200);
});

test("two simultaneous refreshes with one token: exactly one wins", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  const t = (await login(e)).body.data.tokens;
  const results = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/auth/refresh", { body: { refreshToken: t.refreshToken } })));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
});

test("sessions: list, revoke one, logout kills the access token at once, logout-all, cap of 5", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  const a = (await login(e)).body.data.tokens, b = (await login(e)).body.data.tokens;
  const list = await call("GET", "/auth/sessions", { token: a.accessToken });
  assert.equal(list.body.data.length, 3); // register + 2 logins
  assert.equal(list.body.data.filter((s) => s.current).length, 1);
  assert.ok(!JSON.stringify(list.body).includes("tokenHash"));
  const other = list.body.data.at(-1); // the oldest: the sign-up session
  assert.equal((await call("DELETE", `/auth/sessions/${other.id}`, { token: a.accessToken })).status, 200);
  assert.equal((await call("DELETE", `/auth/sessions/${other.id}`, { token: a.accessToken })).status, 404);
  assert.equal((await call("POST", "/auth/logout", { token: b.accessToken, body: { refreshToken: b.refreshToken } })).status, 200);
  assert.ok([401].includes((await call("GET", "/auth/me", { token: b.accessToken })).status)); // no waiting for expiry
  for (let i = 0; i < 6; i += 1) await login(e);
  assert.equal((await M.Account.findOne({ email: e }).lean()).refreshTokens.length, 5);
  const c = (await login(e)).body.data.tokens;
  assert.equal((await call("POST", "/auth/logout-all", { token: c.accessToken })).status, 200);
  assert.equal((await M.Account.findOne({ email: e }).lean()).refreshTokens.length, 0);
  assert.equal((await call("GET", "/auth/me", { token: c.accessToken })).status, 401);
});

test("change password keeps this device, signs out the others, validates", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  const here = (await login(e)).body.data.tokens, there = (await login(e)).body.data.tokens;
  assert.equal((await call("PATCH", "/me/password", { token: here.accessToken, body: { oldPassword: "Wrong-pass9", newPassword: "Brand-new-pass2" } })).status, 400);
  assert.equal((await call("PATCH", "/me/password", { token: here.accessToken, body: { oldPassword: PW, newPassword: "weak" } })).status, 422);
  assert.equal((await call("PATCH", "/me/password", { token: here.accessToken, body: { oldPassword: PW, newPassword: "Brand-new-pass2" } })).status, 200);
  assert.equal((await call("GET", "/auth/me", { token: here.accessToken })).status, 200);
  assert.equal((await call("GET", "/auth/me", { token: there.accessToken })).status, 401);
  assert.equal((await login(e, "Brand-new-pass2")).status, 200);
  assert.equal((await login(e)).status, 401);
});

// -- password reset (the code is written straight to the database so no email is ever sent)
const plantOtp = async (email, otp, extra = {}) => M.Account.updateOne({ email }, { $set: { passwordReset: { otpHash: T.hashOtp(email, otp), expiresAt: new Date(Date.now() + 600_000), attempts: 0, resendAvailableAt: new Date(Date.now() + 60_000), verifiedAt: null, ...extra } } });

test("forgot-password answers identically for known and unknown emails", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  await plantOtp(e, "1234"); // cooldown is active, so nothing is sent
  const known = await call("POST", "/auth/forgot-password", { body: { email: e } });
  const unknown = await call("POST", "/auth/forgot-password", { body: { email: uniq("nobody") } });
  assert.deepEqual([known.status, known.body.message], [unknown.status, unknown.body.message]);
  assert.deepEqual(Object.keys(known.body.data).sort(), Object.keys(unknown.body.data).sort());
  assert.equal(T.generateOtp().length, 4);
  assert.match(T.generateOtp(6), /^\d{6}$/);
});

test("reset code: stored as a keyed hash, 5 attempts then burned, single use, revokes sessions", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  await login(e);
  await plantOtp(e, "4821");
  const stored = (await M.Account.findOne({ email: e }).lean()).passwordReset.otpHash;
  assert.notEqual(stored, T.hashValue("4821")); // not a plain sha256 anyone can tabulate
  assert.equal((await call("POST", "/auth/verify-reset-otp", { body: { email: e, otp: "4821" } })).status, 200);
  for (let i = 0; i < 3; i += 1) assert.equal((await call("POST", "/auth/verify-reset-otp", { body: { email: e, otp: "0000" } })).status, 400);
  const both = await Promise.all([call("POST", "/auth/reset-password", { body: { email: e, otp: "4821", newPassword: "Fresh-pass77" } }), call("POST", "/auth/reset-password", { body: { email: e, otp: "4821", newPassword: "Other-pass88" } })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]); // one use only
  assert.equal((await M.Account.findOne({ email: e }).lean()).refreshTokens.length, 0);
  assert.equal((await call("POST", "/auth/reset-password", { body: { email: e, otp: "4821", newPassword: "Third-pass99" } })).status, 400);
  const winner = both[0].status === 200 ? "Fresh-pass77" : "Other-pass88"; // whichever request got there first
  assert.equal((await login(e, winner)).status, 200);
});

test("guessing the code: parallel guesses cannot exceed 5 attempts, and the code is then dead", async () => {
  const e = uniq();
  await call("POST", "/auth/register/mother", { body: mother(e) });
  await plantOtp(e, "7777");
  const guesses = Array.from({ length: 5 }, (_, i) => String(i).repeat(4)); // all wrong
  await Promise.all([...guesses, ...guesses].map((otp) => M.Account.collection && call("POST", "/auth/reset-password", { body: { email: e, otp, newPassword: "Guess-pass11" } })));
  const doc = await M.Account.findOne({ email: e }).lean();
  assert.ok(doc.passwordReset.attempts <= 5);
  assert.equal(doc.passwordReset.otpHash, null); // burned
  assert.equal((await call("POST", "/auth/reset-password", { body: { email: e, otp: "7777", newPassword: "Guess-pass11" } })).status, 400); // even the right code no longer works
  assert.equal((await login(e)).status, 200); // password unchanged
  await plantOtp(e, "5555", { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await call("POST", "/auth/verify-reset-otp", { body: { email: e, otp: "5555" } })).status, 400); // expired
  assert.equal((await call("POST", "/auth/verify-reset-otp", { body: { email: uniq("none"), otp: "5555" } })).status, 400); // same answer for unknown email
});

// -- partner invites
const motherToken = async () => { const e = uniq("m"); const r = await call("POST", "/auth/register/mother", { body: mother(e) }); return { email: e, token: r.body.data.tokens.accessToken, id: String((await M.Account.findOne({ email: e }).lean())._id) }; };
const partnerBody = (email, code, extra = {}) => ({ email, password: PW, fullName: "Chidi Obi", relationshipLabel: "Husband", inviteToken: code, ...extra });

test("invites: strong one-time codes, shown once, a new one replaces the old", async () => {
  const m = await motherToken();
  const one = await call("POST", "/partner-invites", { token: m.token, body: {} });
  assert.equal(one.status, 201);
  assert.match(one.body.data.inviteCode, /^AYO-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const doc = await M.Invite.findById(one.body.data.id).lean();
  assert.equal(doc.inviteCode, undefined); // only a hash is stored
  assert.ok(!JSON.stringify(doc).includes(one.body.data.token));
  const two = await call("POST", "/partner-invites", { token: m.token, body: {} });
  const list = (await call("GET", "/partner-invites", { token: m.token })).body.data;
  assert.deepEqual(list.invites.map((i) => i.status), ["active", "revoked"]);
  assert.ok(!JSON.stringify(list).includes(two.body.data.token));
  assert.equal((await call("GET", `/partner-invites/${one.body.data.token}`)).status, 404); // replaced code is dead
  assert.equal((await call("POST", "/partner-invites", { token: (await call("POST", "/auth/login", { body: { email: "x@y.dev", password: "z" } })).body?.data?.tokens?.accessToken || "bad", body: {} })).status, 401);
  assert.equal((await call("DELETE", `/partner-invites/${two.body.data.id}`, { token: m.token })).status, 200);
  assert.equal((await call("DELETE", `/partner-invites/${two.body.data.id}`, { token: m.token })).status, 404);
});

test("invite preview exposes a first name only; the code is flexible about case and dashes", async () => {
  const m = await motherToken();
  const inv = (await call("POST", "/partner-invites", { token: m.token, body: { invitedEmail: "chidi@fam.dev" } })).body.data;
  const prev = await call("GET", `/partner-invites/${encodeURIComponent(inv.inviteCode.toLowerCase())}`);
  assert.equal(prev.status, 200);
  assert.equal(prev.body.data.inviter.firstName, "Ada");
  assert.equal(prev.body.data.invitedEmailHint, "c****@fam.dev");
  assert.doesNotMatch(JSON.stringify(prev.body), new RegExp(`${m.email}|Obi|chidi@fam`));
});

test("a partner registers once per code, even when two try at the same moment; email must match", async () => {
  const m = await motherToken();
  const inv = (await call("POST", "/partner-invites", { token: m.token, body: { invitedEmail: "chidi@fam.dev" } })).body.data;
  assert.equal((await call("POST", "/auth/register/partner", { body: partnerBody("someone-else@fam.dev", inv.token) })).body.errors[0].code, "invite_email_mismatch");
  assert.equal((await call("POST", "/auth/register/partner", { body: partnerBody("chidi@fam.dev", "AYOWRONG123") })).status, 400);
  const inv2 = (await call("POST", "/partner-invites", { token: m.token, body: {} })).body.data;
  const both = await Promise.all(["p1@fam.dev", "p2@fam.dev"].map((e) => call("POST", "/auth/register/partner", { body: partnerBody(e, inv2.token) })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 400]);
  const winner = both.find((r) => r.status === 201);
  const profile = await M.Partner.findOne({ linkedMotherAccount: m.id }).lean();
  assert.ok(profile);
  assert.equal(await M.Account.countDocuments({ email: { $in: ["p1@fam.dev", "p2@fam.dev"] } }), 1); // the loser left no account behind
  const list = (await call("GET", "/partner-invites", { token: m.token })).body.data;
  assert.equal(list.partners.length, 1);
  assert.equal(list.invites[0].status, "used");

  assert.equal((await call("DELETE", `/partner-invites/partners/${profile.account}`, { token: m.token })).status, 200);
  assert.equal((await M.Partner.findById(profile._id).lean()).linkedMotherAccount, null);
  assert.equal((await call("DELETE", `/partner-invites/partners/${profile.account}`, { token: m.token })).status, 404);
  assert.ok(await M.Audit.exists({ action: "partner.unlinked" }));
  assert.ok(winner.body.data.tokens.accessToken);
});

test("existing partner accounts accept or leave; one mother at a time; limit of partners", async () => {
  const m = await motherToken(), m2 = await motherToken();
  const reg = await call("POST", "/auth/register/partner", { body: partnerBody(uniq("pp"), (await call("POST", "/partner-invites", { token: m.token, body: {} })).body.data.token) });
  const partnerToken = reg.body.data.tokens.accessToken;
  const inv2 = (await call("POST", "/partner-invites", { token: m2.token, body: {} })).body.data;
  assert.equal((await call("POST", `/partner-invites/${inv2.token}/accept`, { token: partnerToken })).status, 409); // already linked elsewhere
  assert.equal((await call("POST", `/partner-invites/${inv2.token}/accept`, { token: m.token })).status, 403); // mothers can't accept
  assert.equal((await call("DELETE", "/partner-invites/link", { token: partnerToken })).status, 200);
  assert.equal((await call("POST", `/partner-invites/${inv2.token}/accept`, { token: partnerToken })).status, 200);
  assert.equal((await call("POST", `/partner-invites/${inv2.token}/accept`, { token: partnerToken })).status, 404); // single use
  assert.equal((await call("DELETE", "/partner-invites/link", { token: m.token })).status, 403);

  const m3 = await motherToken();
  for (let i = 0; i < 3; i += 1) {
    const c = (await call("POST", "/partner-invites", { token: m3.token, body: {} })).body.data.token;
    assert.equal((await call("POST", "/auth/register/partner", { body: partnerBody(uniq("q"), c) })).status, 201);
  }
  assert.equal((await call("POST", "/partner-invites", { token: m3.token, body: {} })).status, 409);
});

test("the public invite lookup is throttled", async () => {
  let last;
  for (let i = 0; i < 22; i += 1) last = await call("GET", "/partner-invites/AYOZZZZZZZZ");
  assert.equal(last.status, 429);
});
