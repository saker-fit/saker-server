// Shared by the schema-snapshot scripts: reading the committed snapshot and
// turning its compact strings into structures.
import { readFileSync } from "node:fs";

export const SNAPSHOT_PATH = "lib/supabase/schema-snapshot.json";
export const TYPES_PATH = "lib/supabase/database.types.ts";

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/** Names come from a database; only plain identifiers are ever written into code. */
export function assertIdentifier(name, what) {
  if (typeof name !== "string" || !IDENTIFIER.test(name)) throw new Error(`Unexpected ${what} name in the schema: ${JSON.stringify(name)}`);
  return name;
}

export function readSnapshot(path = SNAPSHOT_PATH) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** "id:int8=,name:text?" → [{ name, type, nullable, hasDefault }] */
export function parseColumns(spec) {
  return spec.split(",").map((part) => {
    const match = /^([^:]+):([^?=]+)(\?)?(=)?$/.exec(part);
    if (!match) throw new Error("Unreadable column spec: " + part);
    return { name: assertIdentifier(match[1], "column"), type: match[2], nullable: Boolean(match[3]), hasDefault: Boolean(match[4]) };
  });
}

const MODES = new Set(["IN", "OUT", "INOUT", "VARIADIC"]);

/**
 * "p_user uuid, payload jsonb|1|setof text|a" →
 * { args: [{ name, type, optional }], returns, role: "authenticated" | "service" }
 * The count is how many trailing arguments have a default.
 */
export function parseFunction(spec) {
  const [argText, defaults, returns, role] = spec.split("|");
  const raw = argText.trim() ? argText.split(/,\s*/) : [];
  const args = raw.map((entry, index) => {
    const words = entry.trim().split(/\s+/);
    if (MODES.has(words[0])) words.shift();
    // An argument without a name cannot be passed by name, which is how the website calls functions.
    const named = words.length >= 2 && IDENTIFIER.test(words[0]) && !TYPE_FIRST_WORDS.has(words[0]);
    return {
      name: named ? words[0] : null,
      type: (named ? words.slice(1) : words).join(" "),
      optional: index >= raw.length - Number(defaults || 0),
    };
  });
  return { args, returns, role: role === "a" ? "authenticated" : "service" };
}

// First words of multi-word type names, so "double precision" is not read as an argument called "double".
const TYPE_FIRST_WORDS = new Set(["double", "character", "timestamp", "time", "bit", "interval"]);

const NUMBER = new Set(["int2", "int4", "int8", "float4", "float8", "numeric", "oid", "smallint", "integer", "bigint", "real", "double precision", "money"]);
const BOOLEAN = new Set(["bool", "boolean"]);
const JSON_TYPES = new Set(["json", "jsonb"]);
const STRING = new Set([
  "text", "varchar", "bpchar", "char", "uuid", "date", "time", "timetz", "timestamp", "timestamptz", "interval", "citext", "bytea",
  "inet", "cidr", "name", "tsvector", "character varying", "character", "timestamp with time zone", "timestamp without time zone",
  "time with time zone", "time without time zone", "regclass",
]);

/** A database type as TypeScript, the way the Supabase type generator maps it. Unknown types stay `unknown`. */
export function tsType(type, enums) {
  if (type.startsWith("_")) return wrapArray(tsType(type.slice(1), enums));
  if (type.endsWith("[]")) return wrapArray(tsType(type.slice(0, -2), enums));
  if (NUMBER.has(type)) return "number";
  if (BOOLEAN.has(type)) return "boolean";
  if (JSON_TYPES.has(type)) return "Json";
  if (STRING.has(type)) return "string";
  if (Object.hasOwn(enums, type)) return enums[type].split("|").map((label) => JSON.stringify(label)).join(" | ");
  return "unknown";
}

const wrapArray = (inner) => (inner.includes(" ") ? `(${inner})[]` : `${inner}[]`);
