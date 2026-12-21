import crypto from "node:crypto";
import fs from "node:fs";
import { expect, request as pwRequest } from "@playwright/test";
import mongoose from "mongoose";

export const BASE = process.env.E2E_BASE;
export const OUT = new URL("./.out/", import.meta.url);
export const PASSWORD = "Sturdy-pass1";
const SAMPLES = new URL("samples.ndjson", OUT);
let counter = 0;
export const uniqueEmail = (p = "user") => `${p}.${Date.now().toString(36)}${++counter}@example.test`;
export const iso = (days = 0, hours = 0) => new Date(Date.now() + days * 86_400_000 + hours * 3_600_000).toISOString();
/** Waits for something the background worker does (notifications, deliveries). */
export async function eventually(fn, { timeout = 10_000, every = 200 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out waiting for the background worker");
    await new Promise((r) => setTimeout(r, every));
  }
}
export const idOf = (d) => String(d?.id ?? d?._id ?? "");

/** First array found in a response's data: `data` itself, `data.items`, or any array property. */
export const rows = (data) => (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : Object.values(data || {}).find(Array.isArray) || []);

const mask = (v) => (typeof v === "string" && v.length > 60 && /^eyJ/.test(v) ? `${v.slice(0, 12)}…` : v);
function clean(value, depth = 0) {
  if (Array.isArray(value)) return value.slice(0, 2).map((x) => clean(x, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v, depth + 1)]));
  return mask(value);
}

/** One API client per signed-in person. Every call is timed and written to the samples file the docs are built from. */
export class Client {
  constructor(api, who = "anonymous", token = null) { this.ip = `10.${crypto.randomInt(1, 250)}.${crypto.randomInt(1, 250)}.${crypto.randomInt(1, 250)}`; this.api = api; this.who = who; this.token = token; this.refreshToken = null; }

  /**
   * call("POST /community/posts/{postId}/comments", { params, query, body, expect: 201, label: "Reply to a comment" })
   * `expect` is the status the scenario should produce (default: any 2xx).
   */
  async call(route, { params = {}, query, body, expect: want, label, raw, token = this.token, headers = {} } = {}) {
    const [method, template] = route.split(" ");
    const url = template.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(params[k] ?? (() => { throw new Error(`missing param ${k} for ${route}`); })()));
    const started = performance.now();
    const res = await this.api.fetch(BASE + url, {
      method, params: query, data: body !== undefined ? body : undefined,
      headers: { "x-forwarded-for": this.ip, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    });
    const ms = performance.now() - started;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    const status = res.status();
    if (want === undefined ? !(status >= 200 && status < 300) : status !== want) {
      throw new Error(`${route} as ${this.who}: expected ${want ?? "2xx"}, got ${status}\n${text.slice(0, 500)}`);
    }
    fs.appendFileSync(SAMPLES, `${JSON.stringify({ route, label: label || null, who: this.who, status, ms: Math.round(ms * 10) / 10, request: { params, query, body: clean(body) }, response: clean(json), headers: { "retry-after": res.headers()["retry-after"] || undefined } })}\n`);
    return { status, ms, body: json, data: json?.data, meta: json?.meta, headers: res.headers(), text };
  }
}

export async function newApi() { return pwRequest.newContext({ extraHTTPHeaders: { accept: "application/json" } }); }
export async function anonymous(api) { return new Client(api, "anonymous"); }

async function sessionFrom(api, who, res) {
  const c = new Client(api, who, res.data.tokens.accessToken);
  c.refreshToken = res.data.tokens.refreshToken;
  c.account = res.data.account;
  c.id = idOf(res.data.account);
  return c;
}

export async function registerMother(api, extra = {}) {
  const email = uniqueEmail("mother");
  const res = await new Client(api).call("POST /auth/register/mother", { expect: 201, label: "Register a pregnant mother", body: { email, password: PASSWORD, motherType: "pregnant", fullName: "Ada Obi", phoneNumber: "+2348031234567", address: "12 Marina Road, Lagos", dueDate: iso(120), pregnancyWeek: 22, language: "en", ...extra } });
  const c = await sessionFrom(api, "mother", res);
  c.email = email;
  return c;
}

export async function registerWorker(api, extra = {}) {
  const email = uniqueEmail("worker");
  const res = await new Client(api).call("POST /auth/register/health-worker", { expect: 201, label: "Register a health worker", body: { email, password: PASSWORD, healthWorkerType: "with_clinic", fullName: "Nurse Ngozi Eze", phoneNumber: "+2348099999999", state: "Lagos", localGovernment: "Yaba", occupation: "Midwife", facilityName: "Yaba Community Clinic", facilityCode: "YCC-001", ...extra } });
  const c = await sessionFrom(api, "health worker", res);
  c.email = email;
  await c.call("PATCH /me/onboarding", { label: "Finish onboarding", body: { onboardingCompleted: true } });
  return c;
}

export async function registerPartnerWith(api, inviteCode, extra = {}) {
  const email = uniqueEmail("partner");
  const res = await new Client(api).call("POST /auth/register/partner", { expect: 201, body: { email, password: PASSWORD, fullName: "Chidi Obi", relationshipLabel: "Husband", inviteToken: inviteCode, ...extra } });
  const c = await sessionFrom(api, "partner", res);
  c.email = email;
  return c;
}

export async function registerPartner(api, mother, extra = {}) {
  const invite = await mother.call("POST /partner-invites", { expect: 201, label: "Create a partner invite", body: {} });
  const email = uniqueEmail("partner");
  const res = await new Client(api).call("POST /auth/register/partner", { expect: 201, label: "Register a partner with an invite code", body: { email, password: PASSWORD, fullName: "Chidi Obi", phoneNumber: "+2348055550000", relationshipLabel: "Husband", inviteToken: invite.data.inviteCode, ...extra } });
  const c = await sessionFrom(api, "partner", res);
  c.email = email;
  return c;
}

// -- test-only database access (the local throw-away database), for things that normally arrive by email or need seeding
let connected;
export async function db() {
  connected ||= mongoose.connect(process.env.E2E_MONGO_URI).then(() => mongoose.connection.db);
  return connected;
}
export async function plantResetCode(email, otp) {
  const { createHmac } = crypto;
  const database = await db();
  const hash = createHmac("sha256", process.env.E2E_JWT_SECRET).update(`${email.toLowerCase()}:${otp}`).digest("hex");
  await database.collection("accounts").updateOne({ email: email.toLowerCase() }, { $set: { passwordReset: { otpHash: hash, expiresAt: new Date(Date.now() + 600_000), attempts: 0, resendAvailableAt: new Date(Date.now() + 60_000), verifiedAt: null } } });
}
export async function seedAdmin(api, role = "admin") {
  const bcrypt = (await import("bcryptjs")).default;
  const database = await db();
  const email = uniqueEmail(role);
  const account = await database.collection("accounts").insertOne({ email, passwordHash: await bcrypt.hash(PASSWORD, 4), role, status: "active", language: "en", isEmailVerified: true, onboardingCompleted: true, refreshTokens: [], createdAt: new Date(), updatedAt: new Date() });
  await database.collection("adminprofiles").insertOne({ account: account.insertedId, fullName: "Test Admin", adminRole: role, permissions: [], createdAt: new Date(), updatedAt: new Date() });
  const res = await new Client(api).call("POST /admin/auth/login", { label: "Admin sign-in", body: { email, password: PASSWORD } });
  const c = await sessionFrom(api, role, res);
  c.email = email;
  return c;
}

export { expect };
