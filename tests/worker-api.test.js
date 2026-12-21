import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, A, B, M;
const api = async (who, method, path, body) => {
  const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const mk = async (who, name, contact, risk, extra = {}) => {
  const p = (await api(who, "POST", "/healthworker/patients", { name, contact, ...extra })).body.data.id;
  if (risk) await api(who, "POST", `/healthworker/patients/${p}/healthlogs`, { riskStatus: risk, bloodPressure: "150/95" });
  return p;
};
const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
let ids = {};

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  M = { Outbox: (await import("../src/models/OutboxEvent.js")).default, Audit: (await import("../src/models/AuditEvent.js")).default };
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const HW = (await import("../src/models/HealthWorkerProfile.js")).default;
  A = await createUser("health_worker", "a@w.dev");
  B = await createUser("health_worker", "b@w.dev");
  await HW.create({ account: A.account._id, fullName: "Nurse A", facilityName: "Clinic A" });
  await HW.create({ account: B.account._id, fullName: "Nurse B" });
  ids.ada = await mk(A, "Ada Obi", "+2348011111111", "safe", { pregnancyStage: "1st trimester" });
  ids.bola = await mk(A, "Bola (Jr)", "+2348022222222", "monitor", { pregnancyStage: "2nd trimester" });
  ids.chi = await mk(A, "Chi Eze", "+2348033333333", "urgent", { pregnancyStage: "3rd trimester" });
  ids.dayo = await mk(A, "Dayo Bello", "+2348044444444", null, { pregnancyStage: "2nd trimester" });
  ids.zed = await mk(B, "Zed Other", "+2348055555555", "urgent");
});
after(async () => { server?.close(); await dropTestDb(); });

test("patient list: search (regex-safe), filters, risk sort, pagination, isolation", async () => {
  const all = (await api(A, "GET", "/healthworker/patients")).body;
  assert.equal(all.meta.total, 4);
  assert.ok(!all.data.some((p) => p.name === "Zed Other"));
  assert.deepEqual((await api(A, "GET", "/healthworker/patients?query=ada")).body.data.map((p) => p.name), ["Ada Obi"]);
  assert.equal((await api(A, "GET", "/healthworker/patients?query=" + encodeURIComponent("("))).status, 200); // no regex crash
  assert.equal((await api(A, "GET", "/healthworker/patients?query=8033333")).body.data.length, 1); // by phone
  assert.deepEqual((await api(A, "GET", "/healthworker/patients?stage=2nd%20trimester")).body.data.map((p) => p.name).sort(), ["Bola (Jr)", "Dayo Bello"]);
  assert.deepEqual((await api(A, "GET", "/healthworker/patients?risk=unassessed")).body.data.map((p) => p.name), ["Dayo Bello"]);
  assert.deepEqual((await api(A, "GET", "/healthworker/patients?sort=risk")).body.data.map((p) => p.risk), ["urgent", "monitor", "safe", "unassessed"]);
  const p2 = await api(A, "GET", "/healthworker/patients?limit=3&page=2");
  assert.equal(p2.body.data.length, 1);
  assert.deepEqual(p2.body.meta, { page: 2, limit: 3, total: 4, pages: 2 });
  assert.equal((await api(A, "GET", "/healthworker/patients?risk=high_risk")).status, 422);
});

test("patient detail, patch, duplicate guard, cross-worker isolation", async () => {
  const d = await api(A, "GET", `/healthworker/patients/${ids.chi}`);
  assert.equal(d.body.data.risk, "urgent");
  assert.equal(d.body.data.latestVitals.bloodPressure, "150/95");
  assert.equal(d.body.data.sharedByMother, null);
  assert.equal((await api(B, "GET", `/healthworker/patients/${ids.chi}`)).status, 404);
  assert.equal((await api(B, "PATCH", `/healthworker/patients/${ids.chi}`, { name: "x" })).status, 404);
  assert.equal((await api(A, "PATCH", `/healthworker/patients/${ids.chi}`, { pregnancyStage: "Postpartum" })).status, 200);
  assert.equal((await api(A, "PATCH", `/healthworker/patients/${ids.chi}`, { name: "Ada Obi", contact: "+2348011111111" })).status, 409);
  assert.equal((await api(A, "PATCH", `/healthworker/patients/${ids.chi}`, {})).status, 422);
  assert.equal((await api(A, "PATCH", `/healthworker/patients/${ids.chi}`, { careGrantId: "507f1f77bcf86cd799439011" })).status, 404); // no such grant
});

test("health logs: list, get, correction keeps history, archive", async () => {
  const list = await api(A, "GET", `/healthworker/patients/${ids.bola}/healthlogs`);
  const logId = list.body.data[0].id;
  assert.equal(list.body.meta.total, 1);
  assert.equal((await api(B, "GET", `/healthworker/patients/${ids.bola}/healthlogs`)).status, 404);
  assert.equal((await api(A, "GET", `/healthworker/patients/${ids.ada}/healthlogs/${logId}`)).status, 404); // wrong patient
  const fixed = await api(A, "PATCH", `/healthworker/patients/${ids.bola}/healthlogs/${logId}`, { riskStatus: "safe", bloodPressure: "120/80" });
  assert.equal(fixed.body.data.riskStatus, "safe");
  assert.equal(fixed.body.data.corrected, true);
  const one = (await api(A, "GET", `/healthworker/patients/${ids.bola}/healthlogs/${logId}`)).body.data;
  assert.equal(one.revisions[0].previous.riskStatus, "monitor");
  assert.equal(one.revisions[0].previous.patientInformation.bloodPressure, "150/95");
  assert.equal((await api(A, "PATCH", `/healthworker/patients/${ids.bola}/healthlogs/${logId}`, { riskStatus: "bad" })).status, 422);
  assert.equal((await api(A, "DELETE", `/healthworker/patients/${ids.bola}/healthlogs/${logId}`, { reason: "entered on wrong patient" })).status, 200);
  assert.equal((await api(A, "GET", `/healthworker/patients/${ids.bola}/healthlogs`)).body.meta.total, 0);
  assert.equal((await api(A, "GET", "/healthworker/dashboard")).body.data.riskCounts.unassessed, 2); // Bola + Dayo now unassessed
  assert.ok(await M.Audit.exists({ action: "health_log.corrected" }));
});

test("visits: planned vs completed, transitions, filters, reminders", async () => {
  assert.equal((await api(A, "POST", "/healthworker/visits", { patientId: ids.ada, status: "planned", visitDate: days(-1) })).status, 422);
  assert.equal((await api(A, "POST", "/healthworker/visits", { patientId: ids.ada, status: "completed", visitDate: days(2) })).status, 422);
  assert.equal((await api(B, "POST", "/healthworker/visits", { patientId: ids.ada, status: "planned", visitDate: days(2) })).status, 404);

  const done = await api(A, "POST", `/healthworker/patients/${ids.ada}/visits`, { notes: "32-week check" }); // legacy route, defaults to completed
  assert.equal(done.status, 201);
  assert.equal(done.body.data.status, "completed");

  const when = days(3);
  const planned = await api(A, "POST", "/healthworker/visits", { patientId: ids.ada, status: "planned", visitDate: when, visitType: "anc" });
  assert.equal(planned.status, 201);
  const id = planned.body.data.id;
  const reminder = await M.Outbox.findOne({ type: "reminder.due", "payload.visitId": id });
  assert.equal(reminder.payload.kind, "chw_visit");
  assert.ok(reminder.availableAt > new Date());

  assert.equal((await api(A, "GET", "/healthworker/visits?status=planned")).body.data.length, 1);
  assert.equal((await api(A, "GET", `/healthworker/visits?patientId=${ids.ada}`)).body.meta.total, 2);
  assert.equal((await api(B, "GET", `/healthworker/visits/${id}`)).status, 404);
  assert.equal((await api(A, "GET", `/healthworker/visits/${id}`)).body.data.patientName, "Ada Obi");
  assert.equal((await api(A, "DELETE", `/healthworker/visits/${id}`)).status, 409);

  const { handleReminderDue } = await import("../src/workers/handlers/reminders.js");
  const payload = { kind: "chw_visit", visitId: id, scheduledFor: when, lead: "1h" };
  // the 1h reminder is for later; calling the handler now exercises its guard rails
  const count = () => M.Outbox.countDocuments({ type: "notification.requested", "payload.data.type": "chw_visit_reminder" });
  await handleReminderDue(payload, { messageId: "r1" });
  assert.equal(await count(), 1);
  assert.doesNotMatch(JSON.stringify((await M.Outbox.findOne({ "payload.data.type": "chw_visit_reminder" })).payload), /Ada/); // no patient name on a lock screen

  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}/status`, { status: "cancelled", reason: "no transport" })).body.data.status, "cancelled");
  await handleReminderDue(payload, { messageId: "r2" });
  assert.equal(await count(), 1); // cancelled -> silent
  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}`, { notes: "x" })).status, 409);
  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}/status`, { status: "planned" })).status, 422); // needs a new date
  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}/status`, { status: "planned", visitDate: days(5) })).body.data.status, "planned");
  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}/status`, { status: "completed" })).body.data.status, "completed");
  assert.equal((await api(A, "PATCH", `/healthworker/visits/${id}/status`, { status: "cancelled" })).status, 409);
  assert.equal((await api(A, "DELETE", `/healthworker/visits/${id}`)).status, 200);
  assert.equal((await api(A, "GET", `/healthworker/visits/${id}`)).status, 404);
});

test("dashboard: attention queue, weekly progress with a real target only", async () => {
  await api(A, "POST", "/healthworker/visits", { patientId: ids.chi, status: "planned", visitDate: days(1) });
  await api(A, "POST", "/healthworker/visits", { patientId: ids.chi, notes: "emergency BP", visitType: "emergency" });
  const d = (await api(A, "GET", "/healthworker/dashboard")).body.data;
  assert.equal(d.totalPatients, 4);
  assert.deepEqual(d.needsAttention.map((n) => [n.name, n.risk]), [["Chi Eze", "urgent"]]);
  assert.ok(d.needsAttention[0].nextVisitDate && d.needsAttention[0].lastVisitDate);
  assert.equal(d.weeklyVisits.target, null);
  assert.equal(d.weeklyVisits.percentOfTarget, null);
  assert.ok(d.weeklyVisits.completed >= 2);
  assert.equal(d.upcoming[0].patientName, "Chi Eze");

  assert.equal((await api(A, "PATCH", "/me/profile", { weeklyVisitTarget: 4 })).status, 200);
  const d2 = (await api(A, "GET", "/healthworker/dashboard")).body.data.weeklyVisits;
  assert.equal(d2.target, 4);
  assert.equal(d2.percentOfTarget, Math.round((d2.completed / 4) * 100));
  const other = (await api(B, "GET", "/healthworker/dashboard")).body.data;
  assert.equal(other.totalPatients, 1);
  assert.equal(other.weeklyVisits.completed, 0);
});

test("archiving a patient hides it everywhere and keeps the record", async () => {
  const Patient = (await import("../src/models/patient.js")).default;
  assert.equal((await api(B, "DELETE", `/healthworker/patients/${ids.dayo}`)).status, 404);
  assert.equal((await api(A, "DELETE", `/healthworker/patients/${ids.dayo}`, { reason: "moved away" })).status, 200);
  assert.equal((await api(A, "GET", `/healthworker/patients/${ids.dayo}`)).status, 404);
  assert.equal((await api(A, "POST", `/healthworker/patients/${ids.dayo}/healthlogs`, { riskStatus: "safe" })).status, 404);
  assert.equal((await api(A, "GET", "/healthworker/patients")).body.meta.total, 3);
  const kept = await Patient.findById(ids.dayo).lean();
  assert.equal(kept.deleteReason, "moved away");
  assert.ok(kept.deletedAt);
});
