import "./helpers.js";
import { test } from "node:test";
import assert from "node:assert/strict";

const { resolveChannels } = await import("../src/workers/channelPolicy.js");

test("defaults per category", () => {
  assert.deepEqual(resolveChannels(null, "visit"), ["push"]);
  assert.deepEqual(resolveChannels(null, "emergency"), ["push", "email", "sms"]);
  assert.deepEqual(resolveChannels(null, "education"), []);
});

test("user overrides apply, requested channels narrow", () => {
  const prefs = { categories: new Map([["visit", { push: false, email: true }]]) };
  assert.deepEqual(resolveChannels(prefs, "visit"), ["email"]);
  assert.deepEqual(resolveChannels(null, "emergency", { requested: ["sms"] }), ["sms"]);
});

test("emergency push and security email cannot be switched off", () => {
  const off = { push: false, email: false, sms: false };
  const prefs = { categories: new Map([["emergency", off], ["account_security", off]]) };
  assert.ok(resolveChannels(prefs, "emergency").includes("push"));
  assert.ok(resolveChannels(prefs, "account_security").includes("email"));
});

test("quiet hours silence push except for mandatory categories", () => {
  const prefs = { timeZone: "UTC", quietHours: { enabled: true, start: "22:00", end: "07:00" } };
  const night = new Date("2026-01-01T23:30:00Z");
  const day = new Date("2026-01-01T12:00:00Z");
  assert.deepEqual(resolveChannels(prefs, "visit", { now: night }), []);
  assert.deepEqual(resolveChannels(prefs, "visit", { now: day }), ["push"]);
  assert.ok(resolveChannels(prefs, "emergency", { now: night }).includes("push"));
});

test("unknown category is rejected", () => {
  assert.throws(() => resolveChannels(null, "nonsense"));
});
