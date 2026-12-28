// Replace lib/supabase/schema-snapshot.json with a fresh capture and regenerate
// lib/supabase/database.types.ts from it.
//
//   npm run db:snapshot -- <file holding the result of scripts/db-schema-snapshot.sql>
//
// The file may be the bare JSON, a one-row result array, or the Supabase
// connector's wrapped result. Nothing here connects to a database.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { SNAPSHOT_PATH, TYPES_PATH, assertIdentifier, parseColumns, parseFunction, readSnapshot, tsType } from "./db-schema.mjs";

const KEY = "saker_schema_snapshot_v1";
const source = process.argv[2];
if (!source) {
  console.error("Usage: npm run db:snapshot -- <result file>   (see scripts/db-schema-snapshot.sql)");
  process.exit(2);
}

/** Find the snapshot object anywhere inside the parsed result, including inside wrapped text. */
function find(value, depth = 0) {
  if (depth > 6 || value == null) return null;
  if (typeof value === "string") {
    if (!value.includes(KEY)) return null;
    // The connector names its boundary tag once in a sentence and once around the data; take the data.
    const wrapped = /<untrusted-data-[^>]*>\s*([[{][\s\S]*?)\s*<\/untrusted-data-/.exec(value);
    try {
      return find(JSON.parse(wrapped ? wrapped[1] : value), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = find(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === "object") {
    if (value[KEY] && typeof value[KEY] === "object") return value[KEY];
    for (const item of Object.values(value)) {
      const found = find(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const text = readFileSync(source, "utf8");
let captured = null;
try {
  captured = find(JSON.parse(text));
} catch {
  captured = find(text);
}
if (!captured || typeof captured.tables !== "object" || typeof captured.functions !== "object") {
  console.error("No schema snapshot found in " + source + ". It must hold the result of scripts/db-schema-snapshot.sql.");
  process.exit(1);
}

// Everything that ends up in generated code is checked to be a plain identifier.
const sorted = (object) => Object.fromEntries(Object.entries(object).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)));
const tables = sorted(captured.tables);
const enums = sorted(captured.enums ?? {});
const functions = sorted(captured.functions);
const otherTables = sorted(captured.other_tables ?? {});
for (const [table, spec] of Object.entries(tables)) {
  assertIdentifier(table, "table");
  parseColumns(spec);
}
for (const [table, people] of Object.entries(otherTables)) {
  for (const part of [...table.split("."), ...people.split(",")]) assertIdentifier(part, "table or column");
}
for (const name of Object.keys(enums)) assertIdentifier(name, "enum");
for (const [name, overloads] of Object.entries(functions)) {
  assertIdentifier(name, "function");
  for (const overload of overloads) for (const arg of parseFunction(overload).args) if (arg.name) assertIdentifier(arg.name, "argument");
}

const snapshot = {
  description: "Names and types of the production database's public schema. Generated; see scripts/db-schema-snapshot.sql.",
  project: String(captured.project ?? ""),
  latest_migration: String(captured.latest_migration ?? ""),
  migration_count: Number(captured.migration_count ?? 0),
  captured_on: new Date().toISOString().slice(0, 10),
  tables,
  other_tables: otherTables,
  enums,
  functions,
};

// What the new capture no longer has: the part of a schema change that can break a page.
if (existsSync(SNAPSHOT_PATH)) {
  const before = readSnapshot();
  const gone = [];
  for (const [table, spec] of Object.entries(before.tables ?? {})) {
    if (!tables[table]) {
      gone.push("table " + table);
      continue;
    }
    const now = new Set(parseColumns(tables[table]).map((column) => column.name));
    for (const column of parseColumns(spec)) if (!now.has(column.name)) gone.push(`column ${table}.${column.name}`);
  }
  for (const name of Object.keys(before.functions ?? {})) if (!functions[name]) gone.push("function " + name);
  console.log(gone.length ? "No longer in the database:\n  " + gone.join("\n  ") : "Nothing was removed since the last snapshot.");
}

// One entry per line keeps the file small and its diffs readable.
const lines = (object) =>
  "{\n" + Object.entries(object).map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n") + "\n  }";
writeFileSync(
  SNAPSHOT_PATH,
  "{\n" +
    ["description", "project", "latest_migration", "migration_count", "captured_on"].map((key) => `  ${JSON.stringify(key)}: ${JSON.stringify(snapshot[key])}`).join(",\n") +
    `,\n  "tables": ${lines(tables)},\n  "other_tables": ${lines(otherTables)},\n  "enums": ${lines(enums)},\n  "functions": ${lines(functions)}\n}\n`,
);

// --- database.types.ts -------------------------------------------------------
const out = [];
out.push(
  "// GENERATED by scripts/update-db-schema-snapshot.mjs from lib/supabase/schema-snapshot.json. Do not edit.",
  `// Production schema as of migration ${snapshot.latest_migration} (captured ${snapshot.captured_on}).`,
  "//",
  "// The shape matches what `supabase gen types typescript` produces, so the official",
  "// output can replace this file later. Differences: relationships are not listed,",
  "// and a function's return value is typed only when it is a plain scalar.",
  "",
  "export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];",
  "",
  "export type Database = {",
  "  public: {",
  "    Tables: {",
);
for (const [table, spec] of Object.entries(tables)) {
  const columns = parseColumns(spec);
  const field = (column, optional) =>
    `          ${column.name}${optional ? "?" : ""}: ${tsType(column.type, enums)}${column.nullable ? " | null" : ""};`;
  out.push(`      ${table}: {`, "        Row: {", ...columns.map((column) => field(column, false)), "        };");
  out.push("        Insert: {", ...columns.map((column) => field(column, column.nullable || column.hasDefault)), "        };");
  out.push("        Update: {", ...columns.map((column) => field(column, true)), "        };", "        Relationships: [];", "      };");
}
out.push("    };", "    Views: { [_ in never]: never };", "    Functions: {");
for (const [name, overloads] of Object.entries(functions)) {
  const shapes = overloads.map((overload) => {
    const parsed = parseFunction(overload);
    const named = parsed.args.filter((arg) => arg.name);
    const args = named.length
      ? "{ " + named.map((arg) => `${arg.name}${arg.optional ? "?" : ""}: ${tsType(arg.type, enums)}`).join("; ") + " }"
      : "Record<PropertyKey, never>";
    const setOf = parsed.returns.startsWith("setof ");
    const base = setOf ? parsed.returns.slice(6) : parsed.returns;
    const scalar = base === "void" ? "undefined" : tsType(base, enums);
    return { args, returns: setOf ? (scalar === "unknown" ? "unknown[]" : `${scalar}[]`) : scalar };
  });
  const unique = (values) => [...new Set(values)].join(" | ");
  out.push(`      ${name}: { Args: ${unique(shapes.map((shape) => shape.args))}; Returns: ${unique(shapes.map((shape) => shape.returns))} };`);
}
out.push("    };", "    Enums: {");
for (const [name, labels] of Object.entries(enums)) out.push(`      ${name}: ${labels.split("|").map((label) => JSON.stringify(label)).join(" | ")};`);
out.push(
  "    };",
  "    CompositeTypes: { [_ in never]: never };",
  "  };",
  "};",
  "",
  "type PublicTables = Database[\"public\"][\"Tables\"];",
  "/** A stored row of a table, e.g. `Tables<\"workouts\">`. */",
  "export type Tables<Name extends keyof PublicTables> = PublicTables[Name][\"Row\"];",
  "export type TablesInsert<Name extends keyof PublicTables> = PublicTables[Name][\"Insert\"];",
  "export type TablesUpdate<Name extends keyof PublicTables> = PublicTables[Name][\"Update\"];",
  "/** Only the named columns of a row, for a query that selects a subset. */",
  "export type RowOf<Name extends keyof PublicTables, Column extends keyof Tables<Name>> = Pick<Tables<Name>, Column>;",
  "",
);
writeFileSync(TYPES_PATH, out.join("\n"));

console.log(
  `Wrote ${SNAPSHOT_PATH} and ${TYPES_PATH}: ${Object.keys(tables).length} tables, ${Object.keys(functions).length} functions, migration ${snapshot.latest_migration}.`,
);
