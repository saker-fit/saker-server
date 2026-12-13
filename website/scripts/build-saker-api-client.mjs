import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
const root = "vendor/api-client";
const provenance = JSON.parse(readFileSync(root + "/provenance.json", "utf8"));
if (provenance.commit !== "2cecb98cbbd76f92f402ff1fdc329c53556a9a3b")
  throw new Error("Unreviewed API contract");
for (const [file, expected] of Object.entries(provenance.files)) {
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (actual !== expected)
    throw new Error("API client snapshot differs: " + file);
}
for (const file of readdirSync(root + "/client/src")) {
  if (!Object.hasOwn(provenance.files, root + "/client/src/" + file))
    throw new Error("Untracked client source");
}
execFileSync(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "-p", root + "/client/tsconfig.json"],
  { stdio: "inherit" },
);
