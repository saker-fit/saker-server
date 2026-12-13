// Fails when website code names a table, column or database function that the
// schema snapshot (lib/supabase/schema-snapshot.json) does not have.
//
//   npm run check:db
//
// It reads source text only: no database, no credentials, so it runs in CI.
// What it cannot see (a table or function name held in a variable, the keys of
// an insert or update) is left unchecked; it does not guess.
//
// A name that is expected to be missing goes in scripts/db-drift-allowlist.json
// with the reason. An allowlist entry that no longer matches anything is an
// error too, so the list cannot go stale.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { buildIndex, scanSource } from "./db-drift-core.mjs";
import { readSnapshot } from "./db-schema.mjs";

const ROOTS = ["app", "lib", "builder", "site-pages", "components"];
const SKIP = new Set(["lib/supabase/database.types.ts"]);

function* sourceFiles(directory) {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry).replaceAll("\\", "/");
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx|mjs)$/.test(entry) && !/\.test\.tsx?$/.test(entry) && !SKIP.has(path)) yield path;
  }
}

const snapshot = readSnapshot();
const index = buildIndex(snapshot);
const allowlist = JSON.parse(readFileSync("scripts/db-drift-allowlist.json", "utf8"));
const allowed = new Map(allowlist.entries.map((entry) => [entry.key, entry]));
const usedAllowances = new Set();

const totals = { tables: 0, selects: 0, filters: 0, functions: 0 };
const problems = [];
for (const root of ROOTS) {
  for (const file of sourceFiles(root)) {
    const { findings, counts } = scanSource(index, readFileSync(file, "utf8"));
    for (const key of Object.keys(totals)) totals[key] += counts[key];
    for (const finding of findings) {
      if (allowed.has(finding.key)) usedAllowances.add(finding.key);
      else problems.push(`${file}:${finding.line}  ${finding.detail} is not in the database  [${finding.key}]`);
    }
  }
}
for (const key of allowed.keys()) {
  if (!usedAllowances.has(key)) problems.push(`scripts/db-drift-allowlist.json  "${key}" no longer matches anything; remove it`);
}

console.log(
  `Checked ${totals.tables} table references, ${totals.selects} selects, ${totals.filters} filters and ${totals.functions} function calls ` +
    `against production as of migration ${snapshot.latest_migration} (captured ${snapshot.captured_on}).`,
);
if (problems.length) {
  console.error(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}:\n  ` + problems.join("\n  "));
  console.error("\nIf the database changed, refresh the snapshot (scripts/db-schema-snapshot.sql). If the name is meant to be missing, add it to scripts/db-drift-allowlist.json with the reason.");
  process.exit(1);
}
console.log("Every name the code uses exists.");
