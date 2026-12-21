// Builds docs/api-reference/data.json from three real sources: the live route table, the requests and responses the
// Playwright scenarios actually made, and the timings they measured. Nothing in it is written by hand except titles
// for the groups and the small enum glossary at the bottom.
import fs from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => JSON.parse(fs.readFileSync(new URL(p, root), "utf8"));
const catalog = read("docs/api-catalog.json");
const speed = read("e2e/.out/speed.json");
const coverage = read("e2e/.out/coverage.json");
const report = read("e2e/.out/report.json");
const samples = fs.readFileSync(new URL("e2e/.out/samples.ndjson", root), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const ROLE = { mother: "mother", partner: "partner", "health worker": "health_worker", admin: "admin", super_admin: "super_admin" };
const isAdminRoute = (r) => r.path.startsWith("/admin") || r.path.startsWith("/blogs/admin");

// ---- what each role may call: guards in the code, plus what really succeeded in the scenarios
const byRoute = new Map();
for (const s of samples) { if (!byRoute.has(s.route)) byRoute.set(s.route, []); byRoute.get(s.route).push(s); }
const key = (r) => `${r.method} ${r.path}`;

const GROUPS = [
  ["Authentication", (p) => p.startsWith("/auth/") && !p.startsWith("/auth/health-prof")],
  ["Account and settings", (p) => /^\/me\/(profile|password|language|mother-type|onboarding)$/.test(p)],
  ["Home screen", (p) => p.startsWith("/dashboard")],
  ["Pregnancy and baby", (p) => p.startsWith("/me/pregnancies")],
  ["Vitals, meals, journal", (p) => /^\/me\/(vitals|meals|journal-entries)/.test(p)],
  ["Checklist and reminders", (p) => /^\/me\/(checklist-items|medication-reminders)/.test(p)],
  ["Appointments", (p) => p === "/visits" || p.startsWith("/visits/")],
  ["Emergency", (p) => p.startsWith("/emergency") || p.startsWith("/me/emergency-contacts")],
  ["Care team and sharing", (p) => /^\/me\/(care-codes|care-requests|care-team)/.test(p) || p.startsWith("/healthworker/care-")],
  ["Partner link", (p) => p.startsWith("/partner-invites") || p.startsWith("/me/partner-updates")],
  ["Notifications", (p) => p.startsWith("/me/notification")],
  ["Community", (p) => p.startsWith("/community")],
  ["Assistant", (p) => p.startsWith("/chat")],
  ["Learn", (p) => p.startsWith("/blogs") || p === "/auth/health-professionals"],
  ["Worker home", (p) => p === "/healthworker/dashboard" || p === "/healthworker/upcoming"],
  ["Patients and health logs", (p) => p.startsWith("/healthworker/patients") && !p.endsWith("/visits")],
  ["Worker visits", (p) => p.startsWith("/healthworker/visits") || p.endsWith("/visits")],
];
const groupOf = (path) => GROUPS.find(([, test]) => test(path))?.[0] || "Other";

// ---- request field tables from JSON schema
function fields(schema) {
  if (!schema?.properties) return [];
  return Object.entries(schema.properties).map(([name, p]) => {
    const variants = p.anyOf || p.oneOf || [];
    const pick = p.enum ? p : variants.find((v) => v.enum) || p;
    const arr = pick.type === "array";
    const items = arr ? pick.items || {} : null;
    const values = pick.enum || items?.enum || null;
    const bits = [];
    if (pick.minimum != null) bits.push(`min ${pick.minimum}`);
    if (pick.maximum != null && pick.maximum < 1e15) bits.push(`max ${pick.maximum}`);
    if (pick.minLength) bits.push(`min length ${pick.minLength}`);
    if (pick.maxLength) bits.push(`max length ${pick.maxLength}`);
    if (pick.format) bits.push(pick.format);
    if (pick.pattern && !values && !pick.format) bits.push("pattern");
    if (pick.default !== undefined) bits.push(`default ${JSON.stringify(pick.default)}`);
    let type = arr ? `${items.type === "object" ? "object" : items.type || "string"}[]` : variants.length && !pick.enum && !pick.type ? [...new Set(variants.map((v) => v.type).filter((t) => t && t !== "null"))].join(" | ") || "any" : pick.type || "any";
    if (arr && items.type === "object") bits.push(`item: { ${Object.keys(items.properties || {}).join(", ")} }`);
    if (pick.type === "object" && pick.properties) bits.push(`{ ${Object.keys(pick.properties).join(", ")} }`);
    return { name, type, required: (schema.required || []).includes(name), values, notes: bits.join(" · ") };
  });
}

// ---- enums gathered from every schema; same name + same values are merged
const enums = new Map();
function noteEnum(name, values, route) {
  const k = `${name}:${[...values].sort().join("|")}`;
  if (!enums.has(k)) enums.set(k, { name, values, usedBy: [] });
  const e = enums.get(k);
  if (!e.usedBy.includes(route)) e.usedBy.push(route);
}
function walkEnums(schema, route, name = "") {
  if (!schema || typeof schema !== "object") return;
  if (schema.enum) noteEnum(name || "value", schema.enum, route);
  for (const [k, v] of Object.entries(schema.properties || {})) walkEnums(v, route, k);
  if (schema.items) walkEnums(schema.items, route, name);
  for (const v of [...(schema.anyOf || []), ...(schema.oneOf || [])]) walkEnums(v, route, name);
}

// ---- endpoints
const endpoints = [];
for (const r of catalog) {
  const k = key(r);
  const all = byRoute.get(k) || [];
  const ok = all.filter((s) => s.status >= 200 && s.status < 300);
  const okRoles = new Set(ok.map((s) => ROLE[s.who]).filter(Boolean));
  // Routes with no role guard are open to every signed-in role; the scenarios only prove the roles that were tried.
  const SHARED = /^\/(auth\/(me|logout|logout-all|sessions|health-professionals)|me\/(password|language|profile|onboarding|notification)|chat|community|emergency\/hospitals|blogs)/;
  const roles = r.roles ? [...r.roles] : r.auth && !r.params.some(() => false) && SHARED.test(r.path) ? ["mother", "partner", "health_worker"] : [...okRoles];
  for (const role of okRoles) if (!roles.includes(role)) roles.push(role);
  if (r.roles) for (const role of ["super_admin"]) if (roles.includes("admin") && !roles.includes(role)) roles.push(role);

  const seen = new Set();
  const scenarios = [];
  for (const s of all) {
    const id = `${s.label || "Typical request"}|${s.status}`;
    if (seen.has(id) || (!s.label && s.status >= 200 && s.status < 300 && scenarios.some((x) => x.status === s.status && !x.label))) continue;
    if (!s.label && scenarios.some((x) => x.status === s.status)) continue; // an unlabeled repeat of a case already shown
    seen.add(id);
    scenarios.push({ label: s.label || (s.status < 300 ? "Typical request" : `Response ${s.status}`), status: s.status, as: s.who, ms: s.ms, request: s.request, response: s.response, retryAfter: s.headers?.["retry-after"] || null });
  }
  scenarios.sort((a, b) => (a.status >= 300) - (b.status >= 300) || a.status - b.status);
  const first = scenarios.find((s) => s.status < 300);
  const timing = speed.results.find((x) => x.route === k && x.who !== "60 concurrent mothers");

  const bodyFields = fields(r.body);
  if (!isAdminRoute(r)) {
    walkEnums(r.body, k);
    for (const q of r.query) { if (q.schema?.enum) noteEnum(q.name, q.schema.enum, k); }
  }

  endpoints.push({
    id: k, method: r.method, path: r.path, group: groupOf(r.path), title: first?.label && first.label !== "Typical request" ? first.label : null,
    auth: r.auth, roles, public: !r.auth, admin: isAdminRoute(r), limits: r.limits || null,
    pathParams: r.params.map((p) => ({ name: p.name, type: p.schema?.type || "string", notes: p.schema?.pattern ? "24-character id" : "" })),
    query: r.query.map((p) => ({ name: p.name, type: p.schema?.type || "string", required: !!p.required, values: p.schema?.enum || null, notes: [p.schema?.minimum != null && `min ${p.schema.minimum}`, p.schema?.maximum != null && p.schema.maximum < 1e15 && `max ${p.schema.maximum}`, p.schema?.format].filter(Boolean).join(" · ") })),
    body: bodyFields, scenarios, timing: timing ? { p50: timing.p50, p95: timing.p95, n: timing.n } : null,
    firstMs: first?.ms ?? null,
  });
}

// ---- sectors
const sector = (role) => endpoints.filter((e) => !e.admin && !e.public && e.group !== "Authentication" && e.roles.includes(role)).map((e) => e.id);
const publicIds = endpoints.filter((e) => !e.admin && e.public).map((e) => e.id);
const sectors = {
  authentication: { title: "Authentication", ids: endpoints.filter((e) => !e.admin && e.group === "Authentication" ).map((e) => e.id) },
  mother: { title: "Mothers", ids: [...sector("mother"), ...publicIds.filter((i) => /blogs|partner-invites/.test(i))] },
  health_worker: { title: "Health workers", ids: sector("health_worker").concat(publicIds.filter((i) => /GET \/blogs/.test(i))) },
  partner: { title: "Partners", ids: sector("partner").concat(publicIds.filter((i) => /partner-invites|GET \/blogs/.test(i))) },
};
for (const s of Object.values(sectors)) s.ids = [...new Set(s.ids)];

// ---- error codes seen in real responses
const errors = new Map();
for (const s of samples) {
  const list = s.response?.errors;
  if (!Array.isArray(list) || s.status < 400) continue;
  for (const e of list) {
    const k = `${s.status}|${e.code}`;
    if (!errors.has(k)) errors.set(k, { status: s.status, code: e.code, field: e.field, title: s.response.title, detail: s.response.detail, route: s.route });
  }
}

// ---- values the app reads from responses (from the models; these are not request fields)
const responseEnums = [
  ["role", ["mother", "partner", "health_worker", "admin", "super_admin"], "Account role"],
  ["account status", ["pending_onboarding", "active", "suspended"], "Account lifecycle"],
  ["pregnancy stage", ["active", "ended"], "Pregnancy record"],
  ["emergency alert status", ["queued", "in_progress", "completed", "partial_failure", "failed", "cancelled"], "completed means every contact was handed to a channel"],
  ["delivery status (per contact, per channel)", ["queued", "accepted", "delivered", "failed", "unknown", "skipped"], "accepted = the provider took it; delivered only comes from a provider receipt"],
  ["partner invite status", ["active", "used", "revoked", "expired"], "GET /partner-invites"],
  ["post and comment status", ["visible", "under_review", "removed"], "under_review appears after three different reporters"],
  ["report status", ["open", "actioned", "dismissed"], "Moderation queue"],
  ["blog status", ["draft", "scheduled", "published", "archived"], "Articles"],
  ["partner update status", ["sent", "accepted", "rejected"], "Check-ins and suggestions"],
  ["assistant safety flag", ["emergency", "self_harm"], "Present on assistant replies that were fixed safety answers"],
  ["session / refresh error codes", ["missing", "invalid", "expired_or_invalid", "reused"], "POST /auth/refresh"],
].map(([name, values, note]) => ({ name, values, note, usedBy: [], source: "response" }));

// Readable enum list: skip literals and booleans, name clashes by the resource they belong to.
const RESOURCE = (route) => { const p = route.split(" ")[1].split("/").filter(Boolean).filter((x) => !x.startsWith("{")); return p[0] === "me" ? p[1] : p[0] === "healthworker" ? `worker ${p[1]}` : p[0]; };
const usable = [...enums.values()].filter((e) => e.values.length > 1 && !["deleted", "enabled", "role"].includes(e.name) && !e.values.every((v) => typeof v === "boolean" || v === null || typeof v === "number"));
const nameCount = {};
for (const e of usable) nameCount[e.name] = (nameCount[e.name] || 0) + 1;
const requestEnums = usable.map((e) => ({ ...e, name: nameCount[e.name] > 1 ? `${e.name} (${[...new Set(e.usedBy.map(RESOURCE))].join(", ")})` : e.name, source: "request" }));
const RENAME = {
  "category (meals)": "meal category", "category (notifications)": "notification category", decision: "partner suggestion decision", filter: "notification filter",
  gender: "baby gender", grantedScopes: "care-team scopes", scopes: "care-team scopes", order: "sort order", sort: "patient sort", reason: "report reason",
  outcome: "pregnancy outcome", platform: "device platform", visitType: "worker visit type", type: "partner update type", riskStatus: "risk status",
  "risk (worker patients)": "risk status", "status (pregnancies)": "baby status", "status (visits)": "visit status (mother)",
  "status (worker visits, worker patients)": "new worker visit status", "status (worker visits)": "worker visit status", "status (partner-updates)": "partner update status",
};
const merged = new Map();
for (const e of requestEnums) {
  const name = e.values.includes("unassessed") ? "patient risk filter" : RENAME[e.name] || e.name;
  const id = `${name}|${e.values.join(",")}`;
  if (name === "partner update status") continue; // listed once below
  if (merged.has(id)) merged.get(id).usedBy.push(...e.usedBy.filter((u) => !merged.get(id).usedBy.includes(u)));
  else merged.set(id, { ...e, name });
}
requestEnums.length = 0; requestEnums.push(...merged.values());
responseEnums.push({ name: "chat retention days", values: [7, 30, 90, 365, null], note: "PATCH /chat/settings. null keeps history until the user clears it.", usedBy: ["PATCH /chat/settings"], source: "request" });

const counts = { routes: endpoints.length, documented: endpoints.filter((e) => !e.admin).length };
const out = {
  generatedAt: new Date().toISOString(), counts, groupOrder: GROUPS.map(([g]) => g), sectors, endpoints,
  enums: requestEnums.sort((a, b) => a.name.localeCompare(b.name)).concat(responseEnums),
  errors: [...errors.values()].sort((a, b) => a.status - b.status || a.code.localeCompare(b.code)),
  tests: { total: report.stats.expected, passed: report.stats.expected - report.stats.unexpected, failed: report.stats.unexpected, durationMs: Math.round(report.stats.duration), endpointsCovered: coverage.covered, endpointsTotal: coverage.total },
  speed: { budget: speed.budget, samplesPerEndpoint: speed.samplesPerEndpoint, results: speed.results },
};
fs.writeFileSync(new URL("docs/api-reference/data.json", root), JSON.stringify(out));
const sizes = Object.fromEntries(Object.entries(sectors).map(([k, v]) => [k, v.ids.length]));
console.log(JSON.stringify({ ...counts, sectors: sizes, enums: out.enums.length, errors: out.errors.length, bytes: fs.statSync(new URL("docs/api-reference/data.json", root)).size }));
