import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, A, B, mother, patientA;

const call = (token, method, path, body) =>
  fetch(base + path, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  const HealthWorkerProfile = (await import("../src/models/HealthWorkerProfile.js")).default;
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;

  A = await createUser("health_worker", "a@test.dev");
  B = await createUser("health_worker", "b@test.dev");
  mother = await createUser("mother", "m@test.dev");
  await HealthWorkerProfile.create({ account: A.account._id, fullName: "Worker A" });
  await HealthWorkerProfile.create({ account: B.account._id, fullName: "Worker B" });

  const res = await call(A.token, "POST", "/healthworker/patients", { name: "Ada", contact: "+2348012345678" });
  assert.equal(res.status, 201);
  patientA = (await res.json()).data.id;
});

after(async () => {
  server?.close();
  await dropTestDb();
});

test("worker B cannot log a health log or visit for worker A's patient (404, not 403)", async () => {
  const log = await call(B.token, "POST", `/healthworker/patients/${patientA}/healthlogs`, { riskStatus: "safe" });
  assert.equal(log.status, 404);
  const visit = await call(B.token, "POST", `/healthworker/patients/${patientA}/visits`, {});
  assert.equal(visit.status, 404);
});

test("owner can log a health log and a visit", async () => {
  const log = await call(A.token, "POST", `/healthworker/patients/${patientA}/healthlogs`, {
    riskStatus: "monitor", bloodPressure: "130/85", temperature: 36.9,
  });
  assert.equal(log.status, 201);
  const visit = await call(A.token, "POST", `/healthworker/patients/${patientA}/visits`, { notes: "ANC" });
  assert.equal(visit.status, 201);
});

test("a mother account cannot use worker routes", async () => {
  const res = await call(mother.token, "GET", "/healthworker/dashboard");
  assert.equal(res.status, 403);
});

test("malformed patient id is a 422, not a crash", async () => {
  const res = await call(A.token, "POST", "/healthworker/patients/not-an-id/healthlogs", { riskStatus: "safe" });
  assert.equal(res.status, 422);
});

test("riskStatus is required and must be a known value", async () => {
  assert.equal((await call(A.token, "POST", `/healthworker/patients/${patientA}/healthlogs`, {})).status, 422);
  assert.equal((await call(A.token, "POST", `/healthworker/patients/${patientA}/healthlogs`, { riskStatus: "high_risk" })).status, 422);
});

test("duplicate patient (same name + phone) is a 409", async () => {
  const res = await call(A.token, "POST", "/healthworker/patients", { name: "Ada", contact: "+2348012345678" });
  assert.equal(res.status, 409);
});

test("dashboard counts latest risk per patient and ignores other workers' patients", async () => {
  // second log makes the patient 'urgent'; the earlier 'monitor' must not be double counted
  await call(A.token, "POST", `/healthworker/patients/${patientA}/healthlogs`, {
    riskStatus: "urgent", visitDate: new Date(Date.now() + 1000).toISOString(),
  });
  await call(B.token, "POST", "/healthworker/patients", { name: "Bola", contact: "+2348099999999" });

  const a = (await (await call(A.token, "GET", "/healthworker/dashboard")).json()).data;
  assert.equal(a.totalPatients, 1);
  assert.deepEqual(a.riskCounts, { safe: 0, monitor: 0, urgent: 1, unassessed: 0 });
  const b = (await (await call(B.token, "GET", "/healthworker/dashboard")).json()).data;
  assert.equal(b.totalPatients, 1);
  assert.deepEqual(b.riskCounts, { safe: 0, monitor: 0, urgent: 0, unassessed: 1 });
});

test("suspended accounts are rejected even with a valid token", async () => {
  const Account = (await import("../src/models/Account.js")).default;
  await Account.updateOne({ _id: A.account._id }, { status: "suspended" });
  const res = await call(A.token, "GET", "/healthworker/dashboard");
  assert.equal(res.status, 403);
  await Account.updateOne({ _id: A.account._id }, { status: "active" });
});
