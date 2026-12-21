import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, mum, mum2, partner, W1, W2, W3, M, pregnancyId;
const api = async (who, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const offer = async (scopes) => (await api(mum, "POST", "/me/care-codes", scopes ? { scopes } : {})).body.data;
const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
let g1, g2, p1;

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  M = {
    Grant: (await import("../src/models/CareGrant.js")).default, Patient: (await import("../src/models/patient.js")).default,
    Outbox: (await import("../src/models/OutboxEvent.js")).default, Audit: (await import("../src/models/AuditEvent.js")).default,
    Vital: (await import("../src/models/Vital.js")).default, Journal: (await import("../src/models/JournalEntry.js")).default,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const HW = (await import("../src/models/HealthWorkerProfile.js")).default;
  const MP = (await import("../src/models/MotherProfile.js")).default;
  const PP = (await import("../src/models/PartnerProfile.js")).default;
  mum = await createUser("mother", "mum@c.dev", { motherType: "pregnant" });
  mum2 = await createUser("mother", "mum2@c.dev", { motherType: "pregnant" });
  partner = await createUser("partner", "dad@c.dev");
  await MP.create({ account: mum.account._id, fullName: "Mum One", phoneNumber: "+2348000000001", dueDate: new Date(Date.now() + 20 * 7 * 86_400_000) });
  await MP.create({ account: mum2.account._id, fullName: "Mum Two" });
  await PP.create({ account: partner.account._id, linkedMotherAccount: mum.account._id });
  for (const [k, e, n] of [["W1", "w1@c.dev", "Nurse One"], ["W2", "w2@c.dev", "Nurse Two"], ["W3", "w3@c.dev", "Nurse Three"]]) {
    const u = await createUser("health_worker", e);
    await HW.create({ account: u.account._id, fullName: n, facilityName: `${n} Clinic`, occupation: "Midwife" });
    if (k === "W1") W1 = u; else if (k === "W2") W2 = u; else W3 = u;
  }
  pregnancyId = (await api(mum, "GET", "/me/pregnancies")).body.data[0].id;
  // private data that must NEVER leak through a care grant
  await M.Journal.create({ mother: mum.account._id, body: "very private thoughts" });
  await M.Vital.create({ mother: mum.account._id, systolic: 118, diastolic: 76, weightKg: 70 });
  p1 = (await api(W1, "POST", "/healthworker/patients", { name: "Mum One (my record)", contact: "+2348000000001" })).body.data.id;
});
after(async () => { server?.close(); await dropTestDb(); });

test("only a mother can create codes; the plain code is never stored", async () => {
  assert.equal((await api(W1, "POST", "/me/care-codes", {})).status, 403);
  assert.equal((await api(partner, "POST", "/me/care-codes", {})).status, 403);
  const c = await offer();
  assert.match(c.code, /^[A-HJ-NP-Z2-9]{8}$/);
  const doc = JSON.stringify(await M.Grant.findById(c.grantId).lean());
  assert.ok(!doc.includes(c.code));
  assert.equal((await api(mum, "GET", "/me/care-requests")).body.data.length, 1);
  assert.equal((await api(mum, "DELETE", `/me/care-team/${c.grantId}`)).status, 200); // cancel an open code
  assert.equal((await api(W1, "POST", "/healthworker/care-requests", { code: c.code })).status, 404); // cancelled code is dead
});

test("a code is single use, expires, and cannot be brute-forced", async () => {
  const c = await offer();
  assert.equal((await api(W2, "POST", "/healthworker/care-requests", { code: "ZZZZZZZZ" })).status, 404);
  assert.equal((await api(W1, "POST", "/healthworker/care-requests", { code: c.code.toLowerCase(), patientId: p1 })).status, 201); // case-insensitive
  assert.equal((await api(W2, "POST", "/healthworker/care-requests", { code: c.code })).status, 404); // already used
  g1 = (await M.Grant.findOne({ worker: W1.account._id }))._id.toString();

  const stale = await offer();
  await M.Grant.updateOne({ _id: stale.grantId }, { codeExpiresAt: new Date(Date.now() - 1000) });
  assert.equal((await api(W2, "POST", "/healthworker/care-requests", { code: stale.code })).status, 404); // expired

  for (let i = 0; i < 5; i += 1) await api(W3, "POST", "/healthworker/care-requests", { code: `BAD${i}BAD${i}` });
  const fresh = await offer();
  assert.equal((await api(W3, "POST", "/healthworker/care-requests", { code: fresh.code })).status, 429); // locked out even with a valid code
  assert.equal((await api(W2, "POST", "/healthworker/care-requests", { code: fresh.code })).status, 201); // someone else is unaffected
  g2 = (await M.Grant.findOne({ worker: W2.account._id }))._id.toString();
  assert.equal((await api(mum, "POST", "/me/care-codes", {})).status, 201);
});

test("nothing is shared until the mother approves; another mother cannot approve", async () => {
  assert.equal((await api(W1, "GET", `/healthworker/care-team/${g1}`)).status, 404);
  assert.equal((await api(W1, "GET", `/healthworker/patients/${p1}`)).body.data.sharedByMother, null);
  const reqs = (await api(mum, "GET", "/me/care-requests")).body.data.filter((r) => r.status === "pending");
  assert.deepEqual(reqs.map((r) => r.worker.fullName).sort(), ["Nurse One", "Nurse Two"]);
  assert.equal((await api(mum2, "POST", `/me/care-requests/${g1}/approve`, {})).status, 404);
  assert.equal((await api(mum, "POST", `/me/care-requests/${g1}/approve`, { expiresAt: days(-1) })).status, 422);
  assert.equal((await api(mum, "POST", `/me/care-requests/${g1}/approve`, { grantedScopes: ["journal"] })).status, 422); // no such scope
});

test("approval grants only the chosen scopes, never private data", async () => {
  const ok = await api(mum, "POST", `/me/care-requests/${g1}/approve`, { grantedScopes: ["profile", "pregnancy"] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.isLead, true); // first approved worker leads by default
  assert.equal((await api(mum, "POST", `/me/care-requests/${g1}/approve`, {})).status, 404); // already approved

  const o = (await api(W1, "GET", `/healthworker/care-team/${g1}`)).body.data;
  assert.equal(o.mother.fullName, "Mum One");
  assert.ok(o.pregnancy.gestationalWeek >= 19);
  assert.equal(o.vitals, undefined); // scope not granted
  assert.equal(o.upcomingVisits, undefined);
  const wire = JSON.stringify(o);
  for (const secret of ["very private", "+2348000000001", "118"]) assert.ok(!wire.includes(secret), `leaked ${secret}`);

  const detail = (await api(W1, "GET", `/healthworker/patients/${p1}`)).body.data;
  assert.equal(detail.linkedToMother, true); // linked on approval via the worker's chosen patient record
  assert.equal(detail.sharedByMother.mother.fullName, "Mum One");
  assert.ok(await M.Audit.exists({ action: "mother_data.read", actor: W1.account._id }));
  assert.equal((await api(partner, "GET", `/healthworker/care-team/${g1}`)).status, 403); // partner can't use worker endpoints
  assert.equal((await api(W2, "GET", `/healthworker/care-team/${g1}`)).status, 404); // another worker, not hers
});

test("two workers share one pregnancy; lead can be switched; only one lead at a time", async () => {
  const ok = await api(mum, "POST", `/me/care-requests/${g2}/approve`, { grantedScopes: ["profile", "pregnancy", "vitals", "visits"] });
  assert.equal(ok.body.data.isLead, false); // a lead already exists
  assert.ok((await api(W2, "GET", `/healthworker/care-team/${g2}`)).body.data.vitals.length >= 1);

  const sw = await api(mum, "PATCH", `/me/care-team/${g2}`, { isLead: true });
  assert.equal(sw.body.data.isLead, true);
  const team = (await api(mum, "GET", `/me/care-team?pregnancyId=${pregnancyId}`)).body.data;
  assert.equal(team.filter((t) => t.isLead).length, 1);
  assert.equal(team.find((t) => t.isLead).id, g2);
  assert.equal((await api(mum, "PATCH", `/me/care-team/${g2}`, {})).status, 422);
  assert.equal((await api(mum2, "PATCH", `/me/care-team/${g2}`, { isLead: false })).status, 404);

  // narrowing scopes takes effect on the very next request
  await api(mum, "PATCH", `/me/care-team/${g2}`, { grantedScopes: ["profile"] });
  const narrowed = (await api(W2, "GET", `/healthworker/care-team/${g2}`)).body.data;
  assert.equal(narrowed.vitals, undefined);
  assert.equal(narrowed.pregnancy, undefined);
});

test("revoking one worker is immediate and leaves the other untouched", async () => {
  assert.equal((await api(mum, "DELETE", `/me/care-team/${g1}`)).status, 200);
  assert.equal((await api(W1, "GET", `/healthworker/care-team/${g1}`)).status, 404); // same token, instantly dead
  const patient = await api(W1, "GET", `/healthworker/patients/${p1}`);
  assert.equal(patient.status, 200); // her own patient record survives
  assert.equal(patient.body.data.sharedByMother, null);
  assert.equal(patient.body.data.linkedToMother, false);
  assert.equal((await api(W2, "GET", `/healthworker/care-team/${g2}`)).status, 200);
  assert.equal((await api(W1, "GET", "/healthworker/care-team")).body.data.find((g) => g.id === g1).status, "revoked");
  assert.ok(await M.Outbox.exists({ "payload.data.type": "care_access_revoked", "payload.recipientAccountIds": String(W1.account._id) }));
  assert.equal((await api(mum, "DELETE", `/me/care-team/${g1}`)).status, 404); // already revoked
});

test("expired grants stop working without any background job", async () => {
  await M.Grant.updateOne({ _id: g2 }, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await api(W2, "GET", `/healthworker/care-team/${g2}`)).status, 404);
  assert.equal((await api(W2, "GET", "/healthworker/care-team")).body.data.find((g) => g.id === g2).status, "expired");
  await M.Grant.updateOne({ _id: g2 }, { expiresAt: null });
  assert.equal((await api(W2, "GET", `/healthworker/care-team/${g2}`)).status, 200);
});

test("decline, worker leaving, and revoke-all", async () => {
  const c = await offer();
  assert.equal((await api(W1, "POST", "/healthworker/care-requests", { code: c.code })).status, 201); // re-request after revoke is allowed
  const g = (await M.Grant.findOne({ worker: W1.account._id, status: "pending" }))._id.toString();
  assert.equal((await api(mum, "POST", `/me/care-requests/${g}/decline`)).status, 200);
  assert.equal((await api(W1, "GET", `/healthworker/care-team/${g}`)).status, 404);

  assert.equal((await api(mum, "POST", `/me/care-requests/${g}/decline`)).status, 404); // no longer pending
  assert.equal((await api(W2, "DELETE", `/healthworker/care-team/${g2}`)).status, 200); // worker leaves
  assert.equal((await api(W2, "GET", `/healthworker/care-team/${g2}`)).status, 404);
  assert.ok(await M.Outbox.exists({ "payload.data.type": "care_worker_left" }));

  for (const w of [W1, W2]) { const c2 = await offer(); await api(w, "POST", "/healthworker/care-requests", { code: c2.code }); }
  const pending = (await api(mum, "GET", "/me/care-requests")).body.data;
  for (const r of pending) await api(mum, "POST", `/me/care-requests/${r.id}/approve`, {});
  assert.equal((await api(mum, "GET", "/me/care-team")).body.data.length, 2);
  assert.ok((await api(mum, "DELETE", `/me/care-team?pregnancyId=${pregnancyId}`)).body.data.revoked >= 2); // members + any open codes
  assert.equal(await M.Grant.countDocuments({ mother: mum.account._id, status: { $in: ["active", "pending", "offered"] } }), 0);
  assert.equal((await api(mum, "GET", "/me/care-team")).body.data.length, 0);
});
