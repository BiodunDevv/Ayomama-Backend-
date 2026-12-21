import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, mongoose } from "./helpers.js";

const oid = () => new mongoose.Types.ObjectId();
let M;
before(async () => {
  await connectTestDb();
  const names = ["Pregnancy", "Baby", "CareGrant", "EmergencyContact", "EmergencyAlert", "PartnerUpdate", "AuditEvent"];
  M = Object.fromEntries(await Promise.all(names.map(async (n) => [n, (await import(`../src/models/${n}.js`)).default])));
  await Promise.all(Object.values(M).map((m) => m.init())); // build indexes
});
after(dropTestDb);

test("only one active pregnancy per mother, but history is allowed", async () => {
  const mother = oid();
  await M.Pregnancy.create({ mother, stage: "ended", endedAt: new Date() });
  await M.Pregnancy.create({ mother });
  await assert.rejects(M.Pregnancy.create({ mother }), { code: 11000 });
});

test("twins share a pregnancy; nickname is not a legal name", async () => {
  const mother = oid();
  const pregnancy = await M.Pregnancy.create({ mother });
  const a = await M.Baby.create({ pregnancy: pregnancy._id, mother, preferredName: "Kiki" });
  await M.Baby.create({ pregnancy: pregnancy._id, mother, preferredName: "Koko" });
  assert.equal(a.legalName, "");
  assert.equal(await M.Baby.countDocuments({ pregnancy: pregnancy._id }), 2);
});

test("care grants: one live grant per worker per pregnancy, one lead per pregnancy", async () => {
  const mother = oid(), pregnancy = oid(), w1 = oid(), w2 = oid();
  const base = { mother, pregnancy, origin: "mother_code", status: "active" };
  await M.CareGrant.create({ ...base, worker: w1, isLead: true });
  await assert.rejects(M.CareGrant.create({ ...base, worker: w1 }), { code: 11000 });
  await assert.rejects(M.CareGrant.create({ ...base, worker: w2, isLead: true }), { code: 11000 });
  await M.CareGrant.create({ ...base, worker: w2 }); // second non-lead member is fine
  await M.CareGrant.updateOne({ pregnancy, worker: w1 }, { status: "revoked", revokedAt: new Date() });
  await M.CareGrant.create({ ...base, worker: w1 }); // re-grant after revoke is fine
});

test("emergency alert idempotency key blocks duplicate triple-taps", async () => {
  const sender = oid();
  const doc = { sender, idempotencyKey: "tap-1", confirmedAt: new Date() };
  await M.EmergencyAlert.create(doc);
  await assert.rejects(M.EmergencyAlert.create(doc), { code: 11000 });
  await M.EmergencyAlert.create({ ...doc, idempotencyKey: "tap-2" });
});

test("partner update rejects empty message and unknown type", async () => {
  await assert.rejects(M.PartnerUpdate.create({ sender: oid(), mother: oid(), message: "" }));
  await assert.rejects(M.PartnerUpdate.create({ sender: oid(), mother: oid(), message: "hi", type: "nope" }));
});
