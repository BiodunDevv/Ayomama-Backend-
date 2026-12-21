import { test } from "@playwright/test";
import { expect, idOf, iso, newApi, registerMother, registerWorker, rows } from "./lib.js";

let api, nurse, mum;
test.beforeAll(async () => {
  api = await newApi();
  nurse = await registerWorker(api);
  mum = await registerMother(api);
  await mum.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
});
test.afterAll(async () => { await api.dispose(); });

test("worker profile and dashboard", async () => {
  await nurse.call("PATCH /me/profile", { label: "Update health worker profile", body: { fullName: "Nurse Ngozi Eze", occupation: "Midwife", facilityName: "Yaba Community Clinic", facilityCode: "YCC-001", state: "Lagos", localGovernment: "Yaba", weeklyVisitTarget: 25 } });
  const dash = await nurse.call("GET /healthworker/dashboard", { label: "Worker home screen" });
  expect(dash.data).toBeTruthy();
  await nurse.call("GET /healthworker/upcoming", { label: "Upcoming visits and follow-ups" });
  await mum.call("GET /healthworker/dashboard", { expect: 403, label: "Mothers cannot open worker screens" });
});

test("patients: add, search, update, archive", async () => {
  const p = await nurse.call("POST /healthworker/patients", { expect: 201, label: "Add a patient", body: { name: "Blessing Okafor", contact: "08031112222", pregnancyStage: "Second trimester", patientVisitDate: iso(-3), antinentalVisitDate: iso(10) } });
  const patientId = idOf(p.data);
  await nurse.call("POST /healthworker/patients", { expect: 422, label: "Patient needs a name and contact", body: { name: "" } });
  await nurse.call("POST /healthworker/patients", { expect: 201, body: { name: "Funke Adebayo", contact: "08033334444", pregnancyStage: "Third trimester" } });
  const list = await nurse.call("GET /healthworker/patients", { label: "Patient list", query: { page: 1, limit: 20, sort: "recent" } });
  expect(rows(list.data).length).toBe(2);
  await nurse.call("GET /healthworker/patients", { label: "Search patients", query: { query: "Bless", risk: "unassessed" } });
  await nurse.call("GET /healthworker/patients/{patientId}", { params: { patientId }, label: "Patient detail" });
  await nurse.call("PATCH /healthworker/patients/{patientId}", { params: { patientId }, label: "Update a patient", body: { pregnancyStage: "Third trimester", antinentalVisitDate: iso(7) } });

  // health logs
  const log = await nurse.call("POST /healthworker/patients/{patientId}/healthlogs", { params: { patientId }, expect: 201, label: "Record a health log", body: { visitDate: iso(0), riskStatus: "monitor", bloodPressure: "145/95", temperature: 37.2, weight: 71.5, bloodLevel: 10.2, medicalHistory: "Mild headaches for two days.", pregnancyStage: "Third trimester" } });
  const logId = idOf(log.data);
  await nurse.call("POST /healthworker/patients/{patientId}/healthlogs", { params: { patientId }, expect: 422, label: "Risk status is required", body: { weight: 70 } });
  await nurse.call("GET /healthworker/patients/{patientId}/healthlogs", { params: { patientId }, label: "Health log history", query: { risk: "monitor" } });
  await nurse.call("GET /healthworker/patients/{patientId}/healthlogs/{logId}", { params: { patientId, logId } });
  await nurse.call("PATCH /healthworker/patients/{patientId}/healthlogs/{logId}", { params: { patientId, logId }, label: "Escalate the risk status", body: { riskStatus: "urgent", medicalHistory: "BP rising; referred to hospital." } });
  const after = await nurse.call("GET /healthworker/dashboard", { label: "Dashboard reflects urgent patients" });
  expect(JSON.stringify(after.data)).toContain("urgent");
  await nurse.call("DELETE /healthworker/patients/{patientId}/healthlogs/{logId}", { params: { patientId, logId }, label: "Remove a log" });

  // visits
  const v = await nurse.call("POST /healthworker/patients/{patientId}/visits", { params: { patientId }, expect: 201, label: "Schedule a visit for this patient", body: { visitDate: iso(4), visitType: "anc", status: "planned", notes: "Review BP", contact: "08031112222" } });
  const visitId = idOf(v.data);
  const v2 = await nurse.call("POST /healthworker/visits", { expect: 201, label: "Schedule a visit", body: { patientId, visitDate: iso(9), visitType: "postnatal", status: "planned" } });
  await nurse.call("GET /healthworker/visits", { label: "All visits", query: { status: "planned", order: "asc", patientId } });
  await nurse.call("GET /healthworker/visits/{visitId}", { params: { visitId } });
  await nurse.call("PATCH /healthworker/visits/{visitId}", { params: { visitId }, label: "Edit a visit", body: { notes: "Review BP and weight" } });
  await nurse.call("PATCH /healthworker/visits/{visitId}/status", { params: { visitId }, label: "Complete a visit", body: { status: "completed" } });
  await nurse.call("PATCH /healthworker/visits/{visitId}/status", { params: { visitId: idOf(v2.data) }, label: "Cancel a visit", body: { status: "cancelled", reason: "Patient travelling" } });
  await nurse.call("DELETE /healthworker/visits/{visitId}", { params: { visitId } });
  await nurse.call("DELETE /healthworker/patients/{patientId}", { params: { patientId }, label: "Archive a patient" });
  await nurse.call("GET /healthworker/patients/{patientId}", { params: { patientId }, expect: 404, label: "Archived patient no longer shows" });
});

test("care team: link to a mother with her one-time code", async () => {
  const code = await mum.call("POST /me/care-codes", { expect: 201, body: { scopes: ["profile", "pregnancy", "vitals", "visits", "observations_write"] } });
  await nurse.call("POST /healthworker/care-requests", { expect: 404, label: "Wrong code", body: { code: "000000" } }).catch(() => nurse.call("POST /healthworker/care-requests", { expect: 400, body: { code: "000000" } }));
  await nurse.call("POST /healthworker/care-requests", { expect: 201, label: "Request access with the mother's code", body: { code: code.data.code } });
  const pending = await mum.call("GET /me/care-requests");
  await mum.call("POST /me/care-requests/{id}/approve", { params: { id: idOf(rows(pending.data)[0]) }, body: { grantedScopes: ["profile", "pregnancy", "vitals", "visits", "observations_write"], isLead: true } });
  const team = await nurse.call("GET /healthworker/care-team", { label: "Mothers I care for" });
  const grant = rows(team.data)[0];
  expect(grant).toBeTruthy();
  const grantId = idOf(grant);
  await nurse.call("GET /healthworker/care-team/{grantId}", { params: { grantId }, label: "One mother's shared information" });
  const list = await nurse.call("GET /healthworker/patients", { label: "Linked mothers appear in my patient list" });
  expect(rows(list.data).length).toBeGreaterThan(0);
  await nurse.call("DELETE /healthworker/care-team/{grantId}", { params: { grantId }, label: "Stop caring for this mother" });
  await nurse.call("GET /healthworker/care-team/{grantId}", { params: { grantId }, expect: 404, label: "Access ended" });
});

test("worker account, community, messages and assistant", async () => {
  await nurse.call("GET /me/notifications", { label: "Worker notifications" });
  await nurse.call("GET /me/notification-preferences");
  const t = await nurse.call("POST /me/notification-tokens", { expect: 201, body: { platform: "android", expoPushToken: `ExponentPushToken[w-${Date.now()}]` } });
  await nurse.call("PATCH /me/notification-tokens/{id}", { params: { id: idOf(t.data) }, body: { enabled: false } });
  await nurse.call("POST /community/posts", { expect: 201, label: "Worker shares a tip", body: { content: "Reminder: keep every antenatal appointment, even when you feel well." } });
  await nurse.call("GET /community/posts");
  await nurse.call("GET /community/health-workers", { label: "Worker directory" });
  const th = await mum.call("POST /community/threads", { expect: 201, body: { targetAccountId: nurse.id, content: "Hello nurse, can I ask about my scan?" } });
  await nurse.call("GET /community/threads", { label: "Messages from mothers" });
  await nurse.call("POST /community/threads/{threadId}/messages", { params: { threadId: idOf(th.data) }, label: "Reply to a mother", body: { content: "Of course, go ahead." } });
  const stranger = await registerMother(api);
  await stranger.call("PATCH /me/onboarding", { body: { onboardingCompleted: true } });
  await nurse.call("POST /community/threads", { expect: 403, label: "Workers cannot start conversations with mothers", body: { targetAccountId: stranger.id, content: "Hi" } });
  const reply = await nurse.call("POST /chat/messages", { label: "Ask the assistant as a health worker", body: { content: "Summarise signs of pre-eclampsia." } });
  expect(reply.data.role).toBe("assistant");
  await nurse.call("GET /emergency/hospitals", { query: { latitude: 6.5244, longitude: 3.3792 } });
});
