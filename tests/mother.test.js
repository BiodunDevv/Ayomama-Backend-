import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser, mongoose } from "./helpers.js";

let server, base, M, mum, partner, other, pregnancyId;
const call = (who, method, path, body) =>
  fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who.token}` }, body: body ? JSON.stringify(body) : undefined });
const json = async (r) => ({ status: r.status, body: await r.json() });
const api = async (who, method, path, body) => json(await call(who, method, path, body));

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  M = {
    Profile: (await import("../src/models/MotherProfile.js")).default,
    PartnerProfile: (await import("../src/models/PartnerProfile.js")).default,
    Outbox: (await import("../src/models/OutboxEvent.js")).default,
    Pregnancy: (await import("../src/models/Pregnancy.js")).default,
    Vital: (await import("../src/models/Vital.js")).default,
  };
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;

  mum = await createUser("mother", "mum@test.dev", { motherType: "pregnant" });
  other = await createUser("mother", "other@test.dev", { motherType: "pregnant" });
  partner = await createUser("partner", "dad@test.dev");
  await M.Profile.create({ account: mum.account._id, fullName: "Mum", dueDate: new Date(Date.now() + 20 * 7 * 86_400_000) });
  await M.Profile.create({ account: other.account._id, fullName: "Other" });
  await M.PartnerProfile.create({ account: partner.account._id, fullName: "Dad", linkedMotherAccount: mum.account._id });
});
after(async () => { server?.close(); await dropTestDb(); });

test("summary shows real emptiness: no invented vitals, journal, or week", async () => {
  const { status, body } = await api(other, "GET", "/dashboard/summary");
  assert.equal(status, 200);
  const s = body.data.summary;
  assert.equal(s.pregnancyWeek, null);
  assert.equal(s.developmentSnapshot, null);
  assert.deepEqual(s.journalEntries, []);
  assert.deepEqual(s.medicationReminders, []);
  assert.equal(s.vitalsOverview.bloodPressure, "");
  assert.equal(s.vitalsOverview.updatedAt, null);
  assert.equal(s.checklistItems.length, 4); // template tasks, editable
  assert.equal(s.counts.checklistDone, 0);
});

test("summary derives the week from the real due date and creates the pregnancy once", async () => {
  const { body } = await api(mum, "GET", "/dashboard/summary");
  assert.ok([19, 20].includes(body.data.summary.pregnancyWeek), `week ${body.data.summary.pregnancyWeek}`);
  assert.equal(body.data.summary.developmentSnapshot.kind, "educational");
  await api(mum, "GET", "/dashboard/summary");
  assert.equal(await M.Pregnancy.countDocuments({ mother: mum.account._id }), 1);
  const partnerView = await api(partner, "GET", "/dashboard/summary");
  assert.equal(partnerView.status, 200);
  assert.equal(partnerView.body.data.viewerRole, "partner");
});

test("checklist: desired-state PATCH is idempotent; partner reads but cannot write", async () => {
  const list = (await api(mum, "GET", "/me/checklist-items")).body.data;
  const id = list[0].id;
  for (let i = 0; i < 2; i += 1) assert.equal((await api(mum, "PATCH", `/me/checklist-items/${id}`, { completed: true })).body.data.completed, true);
  assert.equal((await api(mum, "GET", "/dashboard/summary")).body.data.summary.counts.checklistDone, 1);
  assert.equal((await api(partner, "GET", "/me/checklist-items")).body.data.find((x) => x.id === id).completed, true);
  assert.equal((await api(partner, "PATCH", `/me/checklist-items/${id}`, { completed: false })).status, 403);
  assert.equal((await api(mum, "PATCH", `/me/checklist-items/${id}`, { completed: false })).body.data.completed, false);
  const custom = await api(mum, "POST", "/me/checklist-items", { label: "Pack hospital bag" });
  assert.equal(custom.status, 201);
  assert.equal((await api(mum, "DELETE", `/me/checklist-items/${custom.body.data.id}`)).status, 200);
  assert.equal((await api(mum, "GET", "/me/checklist-items")).body.data.length, 4);
});

test("vitals: validation, create, correction history, soft delete, private from partner", async () => {
  assert.equal((await api(mum, "POST", "/me/vitals", {})).status, 422);
  assert.equal((await api(mum, "POST", "/me/vitals", { systolic: 80, diastolic: 120 })).status, 422);
  assert.equal((await api(mum, "POST", "/me/vitals", { weightKg: 999 })).status, 422);
  const created = await api(mum, "POST", "/me/vitals", { systolic: 120, diastolic: 80, weightKg: 64.5 });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.display.bloodPressure, "120/80 mmHg");
  const id = created.body.data.id;
  const patched = await api(mum, "PATCH", `/me/vitals/${id}`, { weightKg: 65 });
  assert.equal(patched.body.data.corrected, true);
  assert.equal((await M.Vital.findById(id)).correctedFrom.weightKg, 64.5);
  assert.equal((await api(mum, "GET", "/dashboard/summary")).body.data.summary.vitalsOverview.weight, "65 kg");
  assert.equal((await api(partner, "GET", "/me/vitals")).status, 403);
  assert.equal((await api(other, "GET", `/me/vitals/${id}`)).status, 404);
  assert.equal((await api(other, "DELETE", `/me/vitals/${id}`)).status, 404);
  assert.equal((await api(mum, "DELETE", `/me/vitals/${id}`)).status, 200);
  assert.equal((await api(mum, "GET", `/me/vitals/${id}`)).status, 404);
});

test("reminders, meals, journal: CRUD + pagination + privacy", async () => {
  const r = await api(mum, "POST", "/me/medication-reminders", { title: "Folic acid", timeLabel: "09:30am" });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.timeOfDay, "09:30");
  assert.equal((await api(mum, "POST", "/me/medication-reminders", { title: "x", startDate: "2026-02-02T00:00:00Z", endDate: "2026-01-01T00:00:00Z" })).status, 422);
  assert.equal((await api(partner, "GET", "/me/medication-reminders")).body.data.length, 1);
  assert.equal((await api(partner, "POST", "/me/medication-reminders", { title: "nope" })).status, 403);
  assert.equal((await api(mum, "PATCH", `/me/medication-reminders/${r.body.data.id}`, { enabled: false })).body.data.enabled, false);

  const meal = await api(mum, "POST", "/me/meals", { meal: "Pap and eggs" });
  assert.equal(meal.body.data.category, "Breakfast");
  assert.equal((await api(partner, "GET", "/me/meals")).status, 403);

  for (let i = 0; i < 3; i += 1) await api(mum, "POST", "/me/journal-entries", { body: `Day ${i}` });
  const page = await api(mum, "GET", "/me/journal-entries?limit=2&page=2");
  assert.equal(page.body.data.length, 1);
  assert.deepEqual(page.body.meta, { page: 2, limit: 2, total: 3, pages: 2 });
  assert.equal((await api(partner, "GET", "/me/journal-entries")).status, 403);
  assert.equal((await api(mum, "GET", "/me/journal-entries?limit=500")).status, 422);
});

test("pregnancy and babies: one active pregnancy, twins, born needs a date", async () => {
  const list = (await api(mum, "GET", "/me/pregnancies")).body.data;
  pregnancyId = list[0].id;
  assert.equal((await api(mum, "POST", "/me/pregnancies", {})).status, 409);
  assert.equal((await api(mum, "POST", `/me/pregnancies/${pregnancyId}/babies`, { status: "born" })).status, 422);
  const a = await api(mum, "POST", `/me/pregnancies/${pregnancyId}/babies`, { preferredName: "Kiki" });
  await api(mum, "POST", `/me/pregnancies/${pregnancyId}/babies`, { preferredName: "Koko" });
  assert.equal(a.body.data.legalName, "");
  assert.equal(a.body.data.displayName, "Kiki");
  const summary = (await api(mum, "GET", "/dashboard/summary")).body.data.summary;
  assert.deepEqual(summary.babies.map((b) => b.displayName).sort(), ["Kiki", "Koko"]);
  assert.equal((await api(other, "GET", `/me/pregnancies/${pregnancyId}`)).status, 404);
  assert.equal((await api(partner, "GET", "/me/pregnancies")).status, 403);
  assert.equal((await api(mum, "DELETE", `/me/pregnancies/${pregnancyId}/babies/${a.body.data.id}`, { reason: "entered twice" })).status, 200);

  assert.equal((await api(mum, "PATCH", `/me/pregnancies/${pregnancyId}`, { stage: "ended" })).status, 422); // outcome required
  assert.equal((await api(mum, "PATCH", `/me/pregnancies/${pregnancyId}`, { stage: "ended", outcome: "other" })).status, 200);
  assert.equal((await api(mum, "PATCH", `/me/pregnancies/${pregnancyId}`, { dueDate: null })).status, 409); // ended = read-only
  assert.equal((await api(mum, "POST", "/me/pregnancies", { dueDate: new Date(Date.now() + 30 * 86_400_000).toISOString() })).status, 201);
});

test("legacy PATCH /dashboard/summary is validated and reconciles per record", async () => {
  const bad = await api(other, "PATCH", "/dashboard/summary", { vitalsOverview: { bloodPressure: "high" } });
  assert.equal(bad.status, 422);
  assert.equal((await api(other, "PATCH", "/dashboard/summary", { medicationReminders: "oops" })).status, 422);
  assert.equal((await api(partner, "PATCH", "/dashboard/summary", { medicationReminders: [] })).status, 403);

  const first = await api(other, "PATCH", "/dashboard/summary", { medicationReminders: [{ title: "Iron", timeLabel: "02:00pm" }, { title: "Calcium" }] });
  const [iron] = first.body.data.medicationReminders;
  // send back one existing id (edited) -> the other is soft-deleted, nothing hard-deleted
  const second = await api(other, "PATCH", "/dashboard/summary", { medicationReminders: [{ id: iron.id, title: "Iron (new)", timeLabel: "02:00pm" }] });
  assert.deepEqual(second.body.data.medicationReminders.map((r) => r.title), ["Iron (new)"]);
  assert.equal(second.body.data.medicationReminders[0].id, iron.id);
  // an id from ANOTHER mother is not adopted
  const foreign = (await api(mum, "GET", "/me/medication-reminders")).body.data[0].id;
  const third = await api(other, "PATCH", "/dashboard/summary", { medicationReminders: [{ id: foreign, title: "Hijack" }] });
  assert.notEqual(third.body.data.medicationReminders[0].id, foreign);
  assert.equal((await api(mum, "GET", `/me/medication-reminders/${foreign}`)).body.data.title, "Folic acid");

  const v = await api(other, "PATCH", "/dashboard/summary", { vitalsOverview: { bloodPressure: "118/76 mmHg", weight: "61 kg", temperature: "36.7°C", bloodLevel: "11.9 g/dl" } });
  assert.equal(v.body.data.vitalsOverview.bloodPressure, "118/76 mmHg");
  assert.equal(v.body.data.vitalsOverview.bloodLevel, "11.9 g/dl");
});

test("legacy embedded data is migrated once, without duplicates", async () => {
  const legacy = await createUser("mother", "legacy@test.dev", { motherType: "pregnant" });
  await M.Profile.create({
    account: legacy.account._id, fullName: "Legacy",
    medicationReminders: [{ title: "Folic Acid", timeLabel: "9:30am", enabled: true }],
    nutritionPlan: [{ category: "Lunch", meal: "Jollof rice" }],
    journalEntries: [{ body: "First kick!" }],
    vitalsOverview: { bloodPressure: "110/70 mmHg", weight: "58 kg", updatedAt: new Date("2026-01-05") },
    checklistItems: [{ itemId: "water", label: "Drink water", iconKey: "water", completed: true }],
  });
  const a = (await api(legacy, "GET", "/dashboard/summary")).body.data.summary;
  const b = (await api(legacy, "GET", "/dashboard/summary")).body.data.summary;
  for (const s of [a, b]) {
    assert.equal(s.medicationReminders.length, 1);
    assert.equal(s.medicationReminders[0].timeOfDay, "09:30");
    assert.equal(s.nutritionPlan[0].meal, "Jollof rice");
    assert.equal(s.journalEntries[0].body, "First kick!");
    assert.equal(s.vitalsOverview.bloodPressure, "110/70 mmHg");
    assert.deepEqual(s.checklistItems.map((i) => i.itemId), ["water"]); // her own list wins over the template
  }
  const original = await M.Profile.findOne({ account: legacy.account._id }).lean();
  assert.equal(original.medicationReminders.length, 1); // originals untouched
});

test("visits: lifecycle, transitions, notifications and reminders via the outbox", async () => {
  const when = new Date(Date.now() + 5 * 86_400_000).toISOString();
  const body = { serviceType: "Antenatal Visit", hospitalName: "General", healthcareProvider: "Dr Ade", scheduledFor: when };
  assert.equal((await api(partner, "POST", "/visits", body)).status, 403);
  assert.equal((await api(mum, "POST", "/visits", { ...body, scheduledFor: "tomorrow" })).status, 422);

  const created = await api(mum, "POST", "/visits", body);
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const events = await M.Outbox.find({ type: { $in: ["notification.requested", "reminder.due"] } }).lean();
  const note = events.find((e) => e.type === "notification.requested" && e.payload.data?.visitId === id);
  assert.deepEqual(note.payload.recipientAccountIds.sort(), [String(mum.account._id), String(partner.account._id)].sort());
  assert.equal(events.filter((e) => e.type === "reminder.due" && e.payload.visitId === id).length, 2); // 24h + 2h
  assert.ok(events.filter((e) => e.type === "reminder.due").every((e) => e.availableAt > new Date()));

  assert.equal((await api(partner, "GET", `/visits/${id}`)).status, 200);
  assert.equal((await api(other, "GET", `/visits/${id}`)).status, 404);
  assert.equal((await api(other, "PATCH", `/visits/${id}`, { notes: "x" })).status, 404);
  assert.equal((await api(mum, "GET", "/visits?status=completed")).body.data.length, 0);
  assert.equal((await api(mum, "DELETE", `/visits/${id}`)).status, 409); // cancel first

  // reminder handler: valid -> notifies; after cancellation -> silent no-op
  const { handleReminderDue } = await import("../src/workers/handlers/reminders.js");
  const payload = { kind: "visit", visitId: id, scheduledFor: when, lead: "24h" };
  const before = await M.Outbox.countDocuments({ type: "notification.requested" });
  await handleReminderDue(payload, { messageId: "m1" });
  await handleReminderDue(payload, { messageId: "m1" }); // redelivery: deduped
  assert.equal(await M.Outbox.countDocuments({ type: "notification.requested" }), before + 1);

  assert.equal((await api(mum, "PATCH", `/visits/${id}/status`, { status: "cancelled", reason: "travelling" })).body.data.status, "cancelled");
  await handleReminderDue(payload, { messageId: "m2" });
  assert.equal(await M.Outbox.countDocuments({ type: "notification.requested" }), before + 2); // only the cancellation notice
  assert.equal((await api(mum, "PATCH", `/visits/${id}/status`, { status: "completed" })).status, 409);

  const reopened = await api(mum, "PATCH", `/visits/${id}/status`, { status: "scheduled", scheduledFor: new Date(Date.now() + 9 * 86_400_000).toISOString() });
  assert.equal(reopened.body.data.status, "scheduled");
  assert.equal((await api(mum, "PATCH", `/visits/${id}/status`, { status: "completed" })).body.data.status, "completed");
  assert.equal((await api(mum, "PATCH", `/visits/${id}`, { notes: "late edit" })).status, 409);
  assert.equal((await api(mum, "DELETE", `/visits/${id}`)).status, 200);
  assert.equal((await api(mum, "GET", `/visits/${id}`)).status, 404);
});
