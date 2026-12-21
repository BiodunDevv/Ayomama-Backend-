import fs from "node:fs";
export default async function () {
  fs.rmSync(new URL("./.out", import.meta.url), { recursive: true, force: true });
  fs.mkdirSync(new URL("./.out", import.meta.url), { recursive: true });
}
