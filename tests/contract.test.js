import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { connectTestDb, dropTestDb, createUser } from "./helpers.js";

let server, base, spec, routes;
const OID = "64b7f0f0f0f0f0f0f0f0f0f0";
const concrete = (p) => p.replace(/:\w+/g, OID);
const ope = (r) => `${r.method.toUpperCase()} ${r.path.replace(/:(\w+)/g, "{$1}").replace(/(.)\/$/, "$1")}`;

before(async () => {
  await connectTestDb();
  const { default: app } = await import("../src/app.js");
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/v1`;
  spec = await (await fetch(`${base}/docs/openapi.json`)).json();
  routes = (await import("../src/v1/docs/routeSpec.js")).listRoutes();
});
after(async () => { server?.close(); await dropTestDb(); });

const isProblem = (b) => b && typeof b.type === "string" && typeof b.title === "string" && typeof b.status === "number" && typeof b.detail === "string";

test("the published API document covers every route, and only real routes", () => {
  assert.ok(routes.length > 150);
  const documented = new Set();
  for (const [path, item] of Object.entries(spec.paths)) for (const m of Object.keys(item)) documented.add(`${m.toUpperCase()} ${path}`);
  const actual = new Set(routes.map(ope));
  assert.deepEqual([...actual].filter((x) => !documented.has(x)), [], "routes missing from the docs");
  assert.deepEqual([...documented].filter((x) => !actual.has(x)), [], "documented routes that don't exist");
});

test("the document is well formed: unique operation ids, resolvable references, declared path parameters", () => {
  const ids = new Set();
  const refs = JSON.stringify(spec).match(/#\/components\/[A-Za-z]+\/\w+/g) || [];
  for (const ref of new Set(refs)) {
    const [, , group, name] = ref.split("/");
    assert.ok(spec.components[group]?.[name], `unresolved ${ref}`);
  }
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(item)) {
      if (op.operationId) { assert.ok(!ids.has(op.operationId), `duplicate operationId ${op.operationId}`); ids.add(op.operationId); }
      const declared = new Set((op.parameters || []).filter((p) => p.in === "path").map((p) => p.name));
      for (const m of path.matchAll(/\{(\w+)\}/g)) assert.ok(declared.has(m[1]), `${method} ${path} does not declare {${m[1]}}`);
      if (op.requestBody) assert.ok(op.requestBody.content["application/json"].schema, `${method} ${path} body schema`);
    }
  }
});

test("security in the document matches the code: guarded routes are marked, roles listed, auth limits shown", () => {
  const login = spec.paths["/auth/login"].post;
  assert.deepEqual(login.security, []);
  assert.ok(login["x-rate-limits"].length >= 2);
  assert.deepEqual(spec.paths["/admin/moderation/reports"].get["x-roles"], ["admin", "super_admin"]);
  assert.deepEqual(spec.paths["/admin/accounts/{id}/status"].patch["x-roles"], ["super_admin"]);
  assert.deepEqual(spec.paths["/auth/sessions"].get.security, [{ bearerAuth: [] }]);
  const reg = spec.paths["/auth/register/mother"].post.requestBody.content["application/json"].schema;
  assert.equal(reg.properties.password.minLength, 8);
  assert.ok(reg.required.includes("email"));
  assert.ok(spec.paths["/partner-invites/{token}"].get.responses[429]);
});

test("every protected route refuses a missing token with a proper 401 problem, before doing anything", async () => {
  const guarded = routes.filter((r) => r.handlers.some((h) => h.name === "requireAuth"));
  console.log("guarded routes:", guarded.length);
  assert.ok(guarded.length > 80);
  const bad = [];
  for (const r of guarded) {
    const res = await fetch(base + concrete(r.path), { method: r.method.toUpperCase(), headers: { "content-type": "application/json" }, body: ["get", "delete"].includes(r.method) ? undefined : "{}" });
    const body = await res.json().catch(() => null);
    if (res.status !== 401 || !isProblem(body)) bad.push(`${ope(r)} -> ${res.status}`);
  }
  assert.deepEqual(bad, []);
});

test("role guards: a mother is refused every admin route, with a problem body", async () => {
  const mum = await createUser("mother", "mum@contract.dev");
  const adminRoutes = routes.filter((r) => r.path.startsWith("/admin/") && r.handlers.some((h) => h.roles) && !r.path.startsWith("/admin/auth"));
  assert.ok(adminRoutes.length >= 10);
  const bad = [];
  for (const r of adminRoutes) {
    const res = await fetch(base + concrete(r.path), { method: r.method.toUpperCase(), headers: { "content-type": "application/json", authorization: `Bearer ${mum.token}` }, body: ["get", "delete"].includes(r.method) ? undefined : "{}" });
    const body = await res.json().catch(() => null);
    if (res.status !== 403 || !isProblem(body)) bad.push(`${ope(r)} -> ${res.status}`);
  }
  assert.deepEqual(bad, []);
});

test("every route that validates input answers an empty/garbage request with a 422 problem naming the fields", async () => {
  const admin = await createUser("admin", "admin@contract.dev");
  const mum = await createUser("mother", "mum2@contract.dev");
  const bad = [];
  let checked = 0;
  for (const r of routes) {
    const schema = r.handlers.find((h) => h.schema)?.schema;
    const bodyShape = schema?.shape?.body;
    if (!bodyShape || ["get", "delete"].includes(r.method)) continue;
    // only routes whose body has a required field can be failed by `{}`
    const requiredFields = Object.values(bodyShape.shape || {}).some((f) => !f.isOptional?.());
    if (!requiredFields) continue;
    const roles = r.handlers.find((h) => h.roles)?.roles;
    const who = roles ? (roles.includes("admin") ? admin : roles.includes("super_admin") ? null : mum) : mum;
    if (!who && roles) continue;
    const res = await fetch(base + concrete(r.path), { method: r.method.toUpperCase(), headers: { "content-type": "application/json", authorization: `Bearer ${(who || mum).token}` }, body: JSON.stringify({ __garbage: true }) });
    if (res.status === 429 || res.status === 403 || res.status === 404) continue; // limiter, role mix or id-based lookups answer before validation
    const body = await res.json().catch(() => null);
    checked += 1;
    if (res.status !== 422 || !isProblem(body) || !Array.isArray(body.errors) || !body.errors.length) bad.push(`${ope(r)} -> ${res.status}`);
  }
  assert.ok(checked > 30, `only ${checked} routes checked`);
  assert.deepEqual(bad, []);
});

test("success envelope: { message, data } on reads, problem shape on misses; unknown paths are problems too", async () => {
  const mum = await createUser("mother", "mum3@contract.dev");
  const auth = { authorization: `Bearer ${mum.token}` };
  for (const path of ["/auth/me", "/me/notifications", "/me/notification-preferences", "/community/posts", "/chat/messages", "/blogs"]) {
    const res = await fetch(base + path, { headers: auth });
    const body = await res.json();
    assert.equal(res.status, 200, path);
    assert.equal(typeof body.message, "string", path);
    assert.ok("data" in body, path);
  }
  const miss = await fetch(`${base}/community/posts/${OID}`, { headers: auth });
  assert.equal(miss.status, 404);
  assert.ok(isProblem(await miss.json()));
  const unknown = await fetch(`${base}/no/such/route`, { headers: auth });
  assert.equal(unknown.status, 404);
  assert.ok(isProblem(await unknown.json()));
  const badJson = await fetch(`${base}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
  assert.ok(badJson.status >= 400 && badJson.status < 500);
  assert.ok(isProblem(await badJson.json()));
});
