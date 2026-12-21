import fs from "node:fs";
import { test } from "@playwright/test";
import { Client, OUT, expect, newApi, registerMother, registerPartner, registerWorker, seedAdmin, iso, idOf } from "./lib.js";

// Budgets are for a local API against a local database (bcrypt cost lowered for tests), measured from the client.
const BUDGET = { read: { p50: 60, p95: 200 }, write: { p50: 100, p95: 300 }, burst: { p95: 1500 } };
const SAMPLES = 15;
const results = [];
let api, mum, partner, nurse, admin;

const pct = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)]; };
const stat = (ms) => ({ n: ms.length, min: Math.min(...ms), p50: pct(ms, 50), p95: pct(ms, 95), max: Math.max(...ms), mean: ms.reduce((a, b) => a + b, 0) / ms.length });
const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 10) / 10 : v]));

test.beforeAll(async () => {
  api = await newApi();
  mum = await registerMother(api);
  await mum.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  partner = await registerPartner(api, mum);
  nurse = await registerWorker(api);
  admin = await seedAdmin(api);
  await mum.call("POST /visits", { expect: 201, body: { serviceType: "Antenatal", hospitalName: "Yaba Clinic", healthcareProvider: "Nurse", scheduledFor: iso(5) } });
  await mum.call("POST /me/vitals", { expect: 201, body: { systolic: 118, diastolic: 76 } });
  await mum.call("POST /community/posts", { expect: 201, body: { content: "Speed test post" } });
  await nurse.call("POST /healthworker/patients", { expect: 201, body: { name: "Speed Patient", contact: "08030000000" } });
});
test.afterAll(async () => {
  fs.writeFileSync(new URL("speed.json", OUT), JSON.stringify({ budget: BUDGET, samplesPerEndpoint: SAMPLES, results }, null, 1));
  await api.dispose();
});

const READS = [
  ["mother", () => mum, ["GET /auth/me", "GET /dashboard/summary", "GET /me/notifications", "GET /me/notifications/unread-count", "GET /me/notification-preferences", "GET /me/vitals", "GET /me/meals", "GET /me/journal-entries", "GET /me/checklist-items", "GET /me/medication-reminders", "GET /me/pregnancies", "GET /me/emergency-contacts", "GET /me/care-team", "GET /me/care-requests", "GET /me/partner-updates", "GET /visits", "GET /community/posts", "GET /community/threads", "GET /community/health-workers", "GET /chat/messages", "GET /chat/settings", "GET /emergency/alerts", "GET /partner-invites", "GET /blogs", "GET /auth/sessions"]],
  ["partner", () => partner, ["GET /auth/me", "GET /dashboard/summary", "GET /visits", "GET /me/partner-updates", "GET /me/notifications", "GET /community/posts"]],
  ["health worker", () => nurse, ["GET /auth/me", "GET /healthworker/dashboard", "GET /healthworker/upcoming", "GET /healthworker/patients", "GET /healthworker/visits", "GET /healthworker/care-team", "GET /me/notifications", "GET /community/posts"]],
  ["admin", () => admin, ["GET /admin/overview", "GET /admin/accounts", "GET /admin/moderation/reports", "GET /admin/audit-events", "GET /blogs/admin"]],
];

for (const [who, getClient, routes] of READS) {
  test(`read speed: ${who}`, async () => {
    const c = getClient();
    for (const route of routes) {
      await c.call(route); // warm up (index and connection caches)
      const ms = [];
      for (let i = 0; i < SAMPLES; i += 1) ms.push((await c.call(route)).ms);
      const s = round(stat(ms));
      results.push({ kind: "read", who, route, ...s });
      expect.soft(s.p95, `${route} p95 ${s.p95}ms`).toBeLessThanOrEqual(BUDGET.read.p95);
      expect.soft(s.p50, `${route} p50 ${s.p50}ms`).toBeLessThanOrEqual(BUDGET.read.p50);
    }
  });
}

test("write speed: create, update and delete", async () => {
  const cases = [
    ["POST /me/vitals", "PATCH /me/vitals/{id}", "DELETE /me/vitals/{id}", () => ({ systolic: 120, diastolic: 80 }), { weightKg: 70 }],
    ["POST /me/journal-entries", "PATCH /me/journal-entries/{id}", "DELETE /me/journal-entries/{id}", () => ({ body: "Feeling well" }), { mood: "calm" }],
    ["POST /me/meals", "PATCH /me/meals/{id}", "DELETE /me/meals/{id}", () => ({ meal: "Rice and beans", category: "Lunch" }), { weight: "300g" }],
    ["POST /me/checklist-items", "PATCH /me/checklist-items/{id}", "DELETE /me/checklist-items/{id}", () => ({ label: "Pack bag" }), { completed: true }],
  ];
  for (const [create, update, remove, body, patch, key = "id"] of cases) {
    const c = [], u = [], d = [];
    for (let i = 0; i < 10; i += 1) {
      const made = await mum.call(create, { expect: 201, body: body() });
      c.push(made.ms);
      const id = idOf(made.data);
      u.push((await mum.call(update, { params: { [key]: id }, body: patch })).ms);
      d.push((await mum.call(remove, { params: { [key]: id } })).ms);
    }
    for (const [route, ms] of [[create, c], [update, u], [remove, d]]) {
      const s = round(stat(ms));
      results.push({ kind: "write", who: "mother", route, ...s });
      expect.soft(s.p95, `${route} p95 ${s.p95}ms`).toBeLessThanOrEqual(BUDGET.write.p95);
    }
  }
});

test("sign-in and sign-up speed (password hashing included)", async () => {
  const anon = new Client(api);
  const ms = [];
  for (let i = 0; i < 8; i += 1) ms.push((await anon.call("POST /auth/login", { body: { email: mum.email, password: "Sturdy-pass1" } })).ms);
  const s = round(stat(ms));
  results.push({ kind: "auth", who: "anonymous", route: "POST /auth/login", ...s });
  expect.soft(s.p95, "login p95").toBeLessThanOrEqual(500);
});

test("burst: 60 people hit the home screen at once", async () => {
  const people = await Promise.all(Array.from({ length: 10 }, async () => { const m = await registerMother(api); await m.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } }); return m; }));
  const started = performance.now();
  const calls = await Promise.all(Array.from({ length: 60 }, (_, i) => people[i % people.length].call("GET /dashboard/summary")));
  const wall = performance.now() - started;
  const s = round(stat(calls.map((c) => c.ms)));
  results.push({ kind: "burst", who: "60 concurrent mothers", route: "GET /dashboard/summary", wallMs: Math.round(wall), ...s });
  expect(calls.every((c) => c.status === 200)).toBe(true);
  expect.soft(s.p95, "burst p95").toBeLessThanOrEqual(BUDGET.burst.p95);
});
