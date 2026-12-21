import { z } from "zod";
import v1Routes from "../routes/index.js";

const METHODS = ["get", "post", "put", "patch", "delete"];

// Express keeps a mount path only as a regexp; static mounts like "/auth" decode back reliably.
function mountPath(layer) {
  const src = layer.regexp?.source || "";
  if (src === "^\\/?(?=\\/|$)") return "";
  return src.replace(/^\^/, "").replace(/\\\/\?\(\?=\\\/\|\$\)$/, "").replace(/\\\//g, "/");
}

// Middleware added with router.use(...) (like requireAuth on a whole router) guards every route declared after it.
function walk(stack, prefix, out, inherited = []) {
  const guards = [...inherited];
  for (const layer of stack) {
    if (layer.route) {
      for (const method of METHODS.filter((m) => layer.route.methods[m])) {
        out.push({ method, path: prefix + layer.route.path, handlers: [...guards, ...layer.route.stack.map((l) => l.handle)] });
      }
    } else if (layer.handle?.stack) {
      walk(layer.handle.stack, prefix + mountPath(layer), out, guards);
    } else if (typeof layer.handle === "function" && mountPath(layer) === "") {
      guards.push(layer.handle);
    }
  }
}

export function listRoutes() {
  const out = [];
  walk(v1Routes.stack, "", out);
  return out;
}

const toJson = (zodType) => {
  try { return z.toJSONSchema(zodType, { unrepresentable: "any", io: "input", target: "openapi-3.0" }); } catch { return { type: "object" }; }
};
const strip = (schema) => { const { $schema, ...rest } = schema || {}; return rest; };

/** Builds one OpenAPI operation from what the router really does: its validation schema, auth and role guards, limits. */
export function operationFor({ method, path, handlers }) {
  const schema = handlers.find((h) => h.schema)?.schema;
  const shape = schema?.shape || {};
  const parameters = [];
  for (const where of ["params", "query"]) {
    const part = shape[where];
    if (!part?.shape) continue;
    const json = strip(toJson(part));
    for (const [name, prop] of Object.entries(json.properties || {})) {
      parameters.push({ name, in: where === "params" ? "path" : "query", required: where === "params" || (json.required || []).includes(name), schema: prop });
    }
  }
  for (const m of path.matchAll(/:(\w+)/g)) { // path params with no schema still need declaring
    if (!parameters.some((p) => p.in === "path" && p.name === m[1])) parameters.push({ name: m[1], in: "path", required: true, schema: { type: "string" } });
  }

  const guarded = handlers.some((h) => h.name === "requireAuth");
  const roles = handlers.find((h) => h.roles)?.roles;
  const limits = handlers.filter((h) => h.limiter).map((h) => h.limiter);
  const handler = handlers.at(-1);
  const op = {
    operationId: `${method}_${path.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")}`,
    summary: (handler?.name || "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() || `${method} ${path}`,
    tags: [path.split("/")[1] || "root"],
    ...(parameters.length ? { parameters } : {}),
    ...(shape.body && !["get", "delete"].includes(method) ? { requestBody: { required: true, content: { "application/json": { schema: strip(toJson(shape.body)) } } } } : {}),
    ...(guarded ? { security: [{ bearerAuth: [] }] } : { security: [] }),
    ...(roles ? { "x-roles": roles } : {}),
    ...(limits.length ? { "x-rate-limits": limits } : {}),
    responses: {
      200: { description: "Success: { message, data, meta? }" },
      ...(shape.body || shape.params || shape.query ? { 422: { $ref: "#/components/responses/ValidationError" } } : {}),
      ...(guarded ? { 401: { $ref: "#/components/responses/Unauthorized" } } : {}),
      ...(roles ? { 403: { $ref: "#/components/responses/Forbidden" } } : {}),
      ...(limits.length ? { 429: { $ref: "#/components/responses/RateLimited" } } : {}),
    },
  };
  return op;
}

const openApiPath = (p) => p.replace(/:(\w+)/g, "{$1}").replace(/\/$/, "") || "/";
const problem = (description) => ({ description, content: { "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetail" } }, "application/json": { schema: { $ref: "#/components/schemas/ProblemDetail" } } } });

/** Hand-written entries keep their descriptions and examples; the generated parts (inputs, auth, roles, limits) always reflect the code. */
export function completeSpec(handwritten) {
  const spec = structuredClone(handwritten);
  spec.paths ||= {};
  spec.components ||= {};
  spec.components.responses = {
    ...spec.components.responses,
    ValidationError: problem("A field is missing or invalid. `errors[]` names each field."),
    Unauthorized: problem("Missing, expired or revoked access token."),
    Forbidden: problem("Signed in, but this role can't do that."),
    RateLimited: problem("Too many requests. See the Retry-After header."),
  };
  for (const route of listRoutes()) {
    const key = openApiPath(route.path);
    const generated = operationFor(route);
    const existing = spec.paths[key]?.[route.method];
    spec.paths[key] ||= {};
    spec.paths[key][route.method] = existing
      ? { ...existing, parameters: generated.parameters, requestBody: generated.requestBody ?? existing.requestBody, security: generated.security, "x-roles": generated["x-roles"], "x-rate-limits": generated["x-rate-limits"], responses: { ...generated.responses, ...existing.responses } }
      : generated;
    for (const k of ["parameters", "requestBody", "x-roles", "x-rate-limits"]) if (spec.paths[key][route.method][k] === undefined) delete spec.paths[key][route.method][k];
  }
  return spec;
}
