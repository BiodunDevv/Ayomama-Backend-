import fs from "node:fs";
import { test } from "@playwright/test";
import { OUT, expect } from "./lib.js";

// Every route in the live API must have been exercised successfully by at least one scenario above.
test("every endpoint has a passing scenario", async () => {
  const { listRoutes } = await import("../src/v1/docs/routeSpec.js");
  const samples = fs.readFileSync(new URL("samples.ndjson", OUT), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const ok = new Set(samples.filter((s) => s.status >= 200 && s.status < 300).map((s) => s.route));
  const routes = listRoutes().map((r) => `${r.method.toUpperCase()} ${r.path.replace(/:(\w+)/g, "{$1}").replace(/(.)\/$/, "$1")}`);
  const missing = routes.filter((r) => !ok.has(r));
  fs.writeFileSync(new URL("coverage.json", OUT), JSON.stringify({ total: routes.length, covered: routes.length - missing.length, missing }, null, 1));
  expect(missing, "endpoints with no passing scenario").toEqual([]);
});
