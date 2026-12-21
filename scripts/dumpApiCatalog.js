// Writes docs/api-catalog.json: every route with its guards, roles and input schemas, read from the running code.
import fs from "node:fs";
process.env.NODE_ENV ||= "test";
const { listRoutes, operationFor } = await import("../src/v1/docs/routeSpec.js");
const rows = listRoutes().map((r) => {
  const op = operationFor(r);
  const params = op.parameters || [];
  return {
    method: r.method.toUpperCase(), path: r.path.replace(/:(\w+)/g, "{$1}").replace(/(.)\/$/, "$1"),
    handler: r.handlers.at(-1)?.name || "", auth: !!op.security?.length, roles: op["x-roles"] || null,
    limits: op["x-rate-limits"] || null, params: params.filter((p) => p.in === "path"), query: params.filter((p) => p.in === "query"),
    body: op.requestBody?.content["application/json"].schema || null,
  };
});
fs.writeFileSync(new URL("../docs/api-catalog.json", import.meta.url), JSON.stringify(rows, null, 1));
console.log(rows.length, "routes");
process.exit(0);
