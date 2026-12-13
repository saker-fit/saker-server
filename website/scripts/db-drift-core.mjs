// Finds every table, column and database function that source code names, and
// reports the ones the schema snapshot does not have. Pure: text in, findings out.
import { parseColumns, parseFunction } from "./db-schema.mjs";

const NAME = "[a-z_][a-z0-9_]*";
// `.from("x")` on these is not a database read.
const NOT_A_CLIENT = new Set(["Array", "Buffer", "Uint8Array", "Uint16Array", "Uint32Array", "Float32Array", "Float64Array", "Object", "Set", "Map", "String", "storage"]);
const FILTERS = "eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|overlaps|order|not";

export function buildIndex(snapshot) {
  const tables = new Map(Object.entries(snapshot.tables).map(([table, spec]) => [table, new Set(parseColumns(spec).map((column) => column.name))]));
  const functions = new Map(
    Object.entries(snapshot.functions).map(([name, overloads]) => {
      const parsed = overloads.map(parseFunction);
      return [name, { args: new Set(parsed.flatMap((item) => item.args.map((arg) => arg.name).filter(Boolean))), hasUnnamed: parsed.some((item) => item.args.some((arg) => !arg.name)) }];
    }),
  );
  return { tables, functions };
}

/** Split on commas that are not inside parentheses. */
function topLevel(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

/**
 * Columns a PostgREST select string names that the table does not have.
 * Understands `*`, `alias:column`, `column::cast`, `column->path` and embedded
 * `other_table(columns)`. Anything it cannot read is left unchecked.
 */
export function unknownSelectColumns(index, table, select) {
  const columns = index.tables.get(table);
  if (!columns) return [];
  const unknown = [];
  for (const raw of topLevel(select)) {
    const token = raw.trim();
    if (!token || token === "*") continue;
    const open = token.indexOf("(");
    if (open >= 0) {
      // alias:relation!hint(columns). A relation that is not a table name (a
      // foreign-key name, an aggregate) is left unchecked.
      const relation = token.slice(0, open).split(":").pop().split("!")[0].trim();
      const close = token.lastIndexOf(")");
      if (index.tables.has(relation) && close > open) {
        for (const column of unknownSelectColumns(index, relation, token.slice(open + 1, close))) unknown.push(column);
      }
      continue;
    }
    let column = token.replace(/::[a-z0-9_ ]+$/i, "");
    if (column.includes(":")) column = column.split(":").pop();
    column = column.split("->")[0].trim();
    if (!new RegExp(`^${NAME}$`).test(column)) continue;
    if (!columns.has(column)) unknown.push(`${table}.${column}`);
  }
  return unknown;
}

/** Index of the brace that closes the one at `open`, skipping strings and comments; -1 if unbalanced. */
function closingBrace(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      for (index++; index < text.length && text[index] !== char; index++) if (text[index] === "\\") index++;
    } else if (char === "/" && text[index + 1] === "/") {
      index = text.indexOf("\n", index);
      if (index < 0) return -1;
    } else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

/** Property names written directly in an object literal; null when it spreads or computes keys. */
export function literalKeys(objectText) {
  const body = objectText.slice(1, -1);
  const keys = [];
  let depth = 0;
  let expectKey = true;
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char === '"' || char === "'" || char === "`") {
      const start = index;
      for (index++; index < body.length && body[index] !== char; index++) if (body[index] === "\\") index++;
      if (depth === 0 && expectKey && /^\s*:/.test(body.slice(index + 1))) keys.push(body.slice(start + 1, index));
      expectKey = false;
      continue;
    }
    if (char === "{" || char === "(" || char === "[") {
      if (depth === 0 && expectKey && char === "[") return null;
      depth++;
    } else if (char === "}" || char === ")" || char === "]") depth--;
    else if (depth === 0 && char === ",") expectKey = true;
    else if (depth === 0 && expectKey) {
      if (body.startsWith("...", index)) return null;
      const match = /^[A-Za-z_$][\w$]*/.exec(body.slice(index));
      if (match) {
        keys.push(match[0]);
        index += match[0].length - 1;
        expectKey = false;
      }
    }
  }
  return keys;
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/**
 * Findings for one source file: { kind, key, line, detail }.
 * kind is "table", "column", "function" or "argument"; key identifies the
 * finding for the allowlist (`table:x`, `column:x.y`, `function:f`, `argument:f.a`).
 */
export function scanSource(index, text) {
  const findings = [];
  const counts = { tables: 0, selects: 0, filters: 0, functions: 0 };

  // `.from("x")`, and the helper `fromTableByName(client, "x")` for a table chosen at run time.
  const anyFrom = /\.from\(|fromTableByName\(/g;
  const from = new RegExp(`(?:\\.from\\(|fromTableByName\\(\\s*[\\w.]+\\s*,)\\s*(["'\`])(${NAME})\\1\\s*\\)`, "g");
  for (let match; (match = from.exec(text)); ) {
    const before = /([A-Za-z_$][\w$]*)\s*$/.exec(text.slice(Math.max(0, match.index - 60), match.index));
    if (before && NOT_A_CLIENT.has(before[1])) continue;
    const table = match[2];
    counts.tables++;
    if (!index.tables.has(table)) {
      findings.push({ kind: "table", key: `table:${table}`, line: lineOf(text, match.index), detail: `table "${table}"` });
      continue;
    }
    // The rest of this query: up to the next query, the end of the statement, or a blank line.
    const start = match.index + match[0].length;
    anyFrom.lastIndex = start;
    const next = anyFrom.exec(text);
    const rest = text.slice(start);
    const blankLine = rest.search(/\n\s*\n/);
    const statementEnd = rest.indexOf(";");
    const ends = [next ? next.index - start : rest.length, statementEnd, blankLine].filter((end) => end >= 0);
    const chain = rest.slice(0, Math.min(...ends));

    const select = /\.select\(\s*(["'`])([^"'`$]*)\1/g;
    for (let found; (found = select.exec(chain)); ) {
      counts.selects++;
      for (const column of unknownSelectColumns(index, table, found[2])) {
        findings.push({ kind: "column", key: `column:${column}`, line: lineOf(text, start + found.index), detail: `column "${column}" in a select` });
      }
    }
    const filter = new RegExp(`\\.(?:${FILTERS})\\(\\s*(["'])(${NAME})\\1`, "g");
    for (let found; (found = filter.exec(chain)); ) {
      counts.filters++;
      if (!index.tables.get(table).has(found[2])) {
        findings.push({ kind: "column", key: `column:${table}.${found[2]}`, line: lineOf(text, start + found.index), detail: `column "${table}.${found[2]}" in a filter or sort` });
      }
    }
  }

  // `.rpc("name"`, and the helpers `rpcNotInSnapshot(client, "name"` and `rpcByName(client, "name"`.
  const rpc = new RegExp(`(?:\\.rpc\\(|(?:rpcNotInSnapshot|rpcByName)\\(\\s*[\\w.]+\\s*,)\\s*(["'\`])(${NAME})\\1`, "g");
  for (let match; (match = rpc.exec(text)); ) {
    const name = match[2];
    counts.functions++;
    const known = index.functions.get(name);
    if (!known) {
      findings.push({ kind: "function", key: `function:${name}`, line: lineOf(text, match.index), detail: `function "${name}"` });
      continue;
    }
    const after = /^\s*,\s*\{/.exec(text.slice(match.index + match[0].length));
    if (!after || known.hasUnnamed) continue;
    const open = match.index + match[0].length + after[0].length - 1;
    const close = closingBrace(text, open);
    const keys = close > open ? literalKeys(text.slice(open, close + 1)) : null;
    for (const key of keys ?? []) {
      if (!known.args.has(key)) {
        findings.push({ kind: "argument", key: `argument:${name}.${key}`, line: lineOf(text, open), detail: `argument "${key}" of function "${name}"` });
      }
    }
  }
  return { findings, counts };
}
