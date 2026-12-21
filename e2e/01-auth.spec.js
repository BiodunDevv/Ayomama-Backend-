import { test } from "@playwright/test";
import { Client, PASSWORD, expect, newApi, plantResetCode, registerMother, registerPartner, registerWorker, uniqueEmail } from "./lib.js";

let api;
test.beforeAll(async () => { api = await newApi(); });
test.afterAll(async () => { await api.dispose(); });

test("sign up, sign in, and read your own account (mother)", async () => {
  const anon = new Client(api);
  const email = uniqueEmail("mother");
  const weak = await anon.call("POST /auth/register/mother", { expect: 422, label: "Password too weak", body: { email, password: "short", motherType: "pregnant" } });
  expect(weak.body.errors[0].field).toContain("password");
  const mother = await registerMother(api);
  await new Client(api).call("POST /auth/register/mother", { expect: 409, label: "Email already registered", body: { email: mother.email, password: PASSWORD, motherType: "pregnant" } });

  const login = await anon.call("POST /auth/login", { label: "Sign in", body: { email: mother.email, password: PASSWORD } });
  expect(login.data.tokens.accessToken).toBeTruthy();
  expect(login.data.account.role).toBe("mother");
  const unknown = await anon.call("POST /auth/login", { expect: 401, label: "Wrong email or password", body: { email: uniqueEmail("ghost"), password: PASSWORD } });
  const wrong = await anon.call("POST /auth/login", { expect: 401, label: "Wrong password (same answer, nothing revealed)", body: { email: mother.email, password: "Wrong-pass9" } });
  expect(wrong.body.errors).toEqual(unknown.body.errors);

  const me = await mother.call("GET /auth/me", { label: "Who am I" });
  expect(me.data.email).toBe(mother.email);
  await anon.call("GET /auth/me", { expect: 401, label: "No access token" });
});

test("health worker and partner sign-up", async () => {
  const worker = await registerWorker(api);
  expect((await worker.call("GET /auth/me")).data.role).toBe("health_worker");
  const mother = await registerMother(api);
  const partner = await registerPartner(api, mother);
  expect((await partner.call("GET /auth/me")).data.role).toBe("partner");
  await new Client(api).call("POST /auth/register/partner", { expect: 400, label: "Invite code invalid or already used", body: { email: uniqueEmail("p"), password: PASSWORD, inviteToken: "AYO-AAAA-AAAA" } });
  await new Client(api).call("POST /auth/register/health-worker", { expect: 422, label: "Missing health worker type", body: { email: uniqueEmail("w"), password: PASSWORD } });
});

test("refresh rotation, reuse detection, sessions and logout", async () => {
  const mother = await registerMother(api);
  const first = (await mother.call("POST /auth/login", { body: { email: mother.email, password: PASSWORD }, token: null })).data.tokens;
  const second = await new Client(api).call("POST /auth/refresh", { label: "Renew the session", body: { refreshToken: first.refreshToken } });
  expect(second.data.tokens.refreshToken).not.toBe(first.refreshToken);
  const replay = await new Client(api).call("POST /auth/refresh", { expect: 401, label: "Old refresh token reused: the login is revoked", body: { refreshToken: first.refreshToken } });
  expect(replay.body.errors[0].code).toBe("reused");

  const fresh = (await new Client(api).call("POST /auth/login", { body: { email: mother.email, password: PASSWORD } })).data.tokens;
  const me = new Client(api, "mother", fresh.accessToken);
  const sessions = await me.call("GET /auth/sessions", { label: "List signed-in devices" });
  expect(sessions.data.some((s) => s.current)).toBe(true);
  const other = sessions.data.find((s) => !s.current);
  await me.call("DELETE /auth/sessions/{id}", { params: { id: other.id }, label: "End another device's session" });
  await me.call("POST /auth/logout", { label: "Sign out this device", body: { refreshToken: fresh.refreshToken } });
  await me.call("GET /auth/me", { expect: 401, label: "Access token dies the moment you sign out" });

  const again = (await new Client(api).call("POST /auth/login", { body: { email: mother.email, password: PASSWORD } })).data.tokens;
  const c2 = new Client(api, "mother", again.accessToken);
  await c2.call("POST /auth/logout-all", { label: "Sign out of every device" });
  await c2.call("GET /auth/me", { expect: 401 });
});

test("forgot and reset password", async () => {
  const mother = await registerMother(api);
  const anon = new Client(api);
  const known = await anon.call("POST /auth/forgot-password", { label: "Ask for a reset code", body: { email: mother.email } });
  const unknown = await anon.call("POST /auth/forgot-password", { label: "Unknown email gets the same answer", body: { email: uniqueEmail("nobody") } });
  expect(known.body.message).toBe(unknown.body.message);
  await plantResetCode(mother.email, "4821"); // the code normally arrives by email; the test writes it to its own throw-away database
  await anon.call("POST /auth/verify-reset-otp", { expect: 400, label: "Wrong code", body: { email: mother.email, otp: "0000" } });
  expect((await anon.call("POST /auth/verify-reset-otp", { label: "Check the code", body: { email: mother.email, otp: "4821" } })).data.verified).toBe(true);
  await anon.call("POST /auth/reset-password", { label: "Choose a new password", body: { email: mother.email, otp: "4821", newPassword: "Fresh-pass77" } });
  await anon.call("POST /auth/reset-password", { expect: 400, label: "The code works only once", body: { email: mother.email, otp: "4821", newPassword: "Other-pass88" } });
  await anon.call("POST /auth/login", { body: { email: mother.email, password: "Fresh-pass77" } });
  await mother.call("GET /auth/me", { expect: 401, label: "Old sessions end after a reset" });
});

test("lockout and throttling", async () => {
  const mother = await registerMother(api);
  const anon = new Client(api);
  for (let i = 0; i < 5; i += 1) await anon.call("POST /auth/login", { expect: 401, body: { email: mother.email, password: "Wrong-pass9" } });
  const locked = await anon.call("POST /auth/login", { expect: 429, label: "Account locked after 5 wrong passwords", body: { email: mother.email, password: PASSWORD } });
  expect(locked.body.errors[0].code).toBe("account_locked");
  expect(Number(locked.headers["retry-after"])).toBeGreaterThan(0);
});

test("change password keeps this device and ends the others", async () => {
  const mother = await registerMother(api);
  const other = (await new Client(api).call("POST /auth/login", { body: { email: mother.email, password: PASSWORD } })).data.tokens;
  await mother.call("PATCH /me/password", { expect: 400, label: "Current password wrong", body: { oldPassword: "Nope-nope1", newPassword: "Brand-new-pass2" } });
  await mother.call("PATCH /me/password", { label: "Change password", body: { oldPassword: PASSWORD, newPassword: "Brand-new-pass2" } });
  await mother.call("GET /auth/me");
  await new Client(api, "x", other.accessToken).call("GET /auth/me", { expect: 401 });
});

test("directory of health professionals", async () => {
  const mother = await registerMother(api);
  await registerWorker(api);
  const res = await mother.call("GET /auth/health-professionals", { label: "Find health professionals" });
  expect(res.status).toBe(200);
});
