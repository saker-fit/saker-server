import { readAllRows, readRowsForIds } from "../data/pagination.ts";
import { reportDiagnostic } from "../security/diagnostics.ts";
import { fromTableByName, rpcByName } from "../supabase/typed.ts";
import {
  ACCOUNT_EXPORT_FUNCTION,
  EXPORT_EXCLUSIONS,
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  EXPORT_SOURCES,
  SOCIAL_EXPORT_FUNCTION,
  type ExportSource,
} from "./manifest.ts";

type Row = Record<string, unknown>;

export interface ExportedTable {
  table: string;
  /**
   * "failed" means the rows could not be read; "unavailable" means this part
   * of the export is not available on the server yet; an empty "complete"
   * table really has none.
   */
  status: "complete" | "failed" | "unavailable";
  rows: Row[];
  /** Why a table failed, in words; never a database error text. */
  note?: string;
}

export interface FullDataExport {
  format: typeof EXPORT_FORMAT;
  format_version: typeof EXPORT_FORMAT_VERSION;
  exported_at: string;
  account_id: string;
  /** True only when every table was read in full. */
  complete: boolean;
  tables: ExportedTable[];
  not_included: typeof EXPORT_EXCLUSIONS;
}

/** Owned tables are read this many at a time; child tables follow their parents. */
const CONCURRENT_READS = 4;

const NOT_AVAILABLE_NOTE =
  "Not available in this download yet. This part of your data is kept; it will be included once the server is updated.";

type ExportFunction = typeof SOCIAL_EXPORT_FUNCTION | typeof ACCOUNT_EXPORT_FUNCTION;
type FunctionRead = { kind: "ok"; data: Row } | { kind: "missing" } | { kind: "failed" };

const OPERATIONS = {
  [SOCIAL_EXPORT_FUNCTION]: "account.data_export_social",
  [ACCOUNT_EXPORT_FUNCTION]: "account.data_export_account",
} as const;

/** PostgREST "function not found" and Postgres "undefined function". */
function isMissingFunction(error: { code?: string } | null | undefined) {
  return error?.code === "PGRST202" || error?.code === "42883";
}

/** PostgREST "table not found" and Postgres "undefined table": a server without this feature yet. */
function isMissingTable(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "PGRST205" || code === "42P01";
}

async function readExportFunction(client: unknown, name: ExportFunction): Promise<FunctionRead> {
  const operation = OPERATIONS[name];
  try {
    const { data, error } = await rpcByName(client, name, {});
    if (error) {
      if (isMissingFunction(error)) {
        reportDiagnostic(operation, "rpc_missing", error, "warn");
        return { kind: "missing" };
      }
      reportDiagnostic(operation, "failed", error);
      return { kind: "failed" };
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      reportDiagnostic(operation, "invalid_response");
      return { kind: "failed" };
    }
    return { kind: "ok", data: data as Row };
  } catch (error) {
    reportDiagnostic(operation, "failed", error);
    return { kind: "failed" };
  }
}

/** The function's rows for one table: only the caller's own, only the listed columns. */
function functionRows(data: Row, source: { table: string; owner: string; columns?: string }, userId: string): Row[] | null {
  const value = data[source.table];
  if (!Array.isArray(value)) return null;
  const columns = source.columns?.split(",").map((column) => column.trim()).filter(Boolean);
  const rows: Row[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const record = row as Row;
    // content_reports leaves the owner column out; every other row must name this account.
    if (source.owner in record ? record[source.owner] !== userId : !columns) return null;
    rows.push(columns ? Object.fromEntries(columns.filter((column) => column in record).map((column) => [column, record[column]])) : record);
  }
  return rows;
}

/**
 * Read every exportable table for one account. A failed table is recorded as
 * failed (and so are tables read through it) and the rest still export.
 */
export async function buildFullDataExport(input: {
  client: unknown;
  userId: string;
  now?: Date;
  sources?: readonly ExportSource[];
}): Promise<FullDataExport> {
  const { client, userId } = input;
  const sources = input.sources ?? EXPORT_SOURCES;
  const read = new Map<string, ExportedTable>();
  // One call per export function, for every section it serves.
  const functions = new Map<ExportFunction, Promise<FunctionRead>>();
  const readFunction = (name: ExportFunction) => {
    let result = functions.get(name);
    if (!result) functions.set(name, (result = readExportFunction(client, name)));
    return result;
  };

  async function readSource(source: ExportSource): Promise<ExportedTable> {
    if ("via" in source) {
      const result = await readFunction(source.via);
      if (result.kind === "missing") {
        return {
          table: source.table,
          status: "unavailable",
          rows: [],
          note: NOT_AVAILABLE_NOTE,
        };
      }
      const rows = result.kind === "ok" ? functionRows(result.data, source, userId) : null;
      if (!rows) {
        if (result.kind === "ok") reportDiagnostic(OPERATIONS[source.via], "invalid_response");
        return { table: source.table, status: "failed", rows: [], note: "Could not be read. Try the export again later." };
      }
      return { table: source.table, status: "complete", rows };
    }
    const columns = source.columns ?? "*";
    try {
      if ("owner" in source) {
        const rows = await readAllRows<Row>(() => {
          let query = fromTableByName(client, source.table).select(columns).eq(source.owner, userId);
          for (const column of source.order.split(",")) query = query.order(column.trim(), { ascending: true });
          return query;
        }, undefined, source.pageSize);
        return { table: source.table, status: "complete", rows };
      }
      const parent = read.get(source.parent);
      if (!parent || parent.status !== "complete") {
        return { table: source.table, status: "failed", rows: [], note: `Not read, because ${source.parent} could not be read.` };
      }
      const ids = parent.rows
        .map((row) => row[source.parentKey ?? "id"])
        .filter((id): id is string | number => typeof id === "string" || typeof id === "number");
      const rows = ids.length === 0
        ? []
        : await readRowsForIds<Row>(ids, (batch) =>
            fromTableByName(client, source.table).select(columns).in(source.key, batch).order(source.order, { ascending: true }),
          );
      return { table: source.table, status: "complete", rows };
    } catch (error) {
      if (isMissingTable(error)) {
        reportDiagnostic("account.data_export_table", "table_missing", error, "warn");
        return { table: source.table, status: "unavailable", rows: [], note: NOT_AVAILABLE_NOTE };
      }
      reportDiagnostic("account.data_export_table", "failed", error);
      return { table: source.table, status: "failed", rows: [], note: "Could not be read. Try the export again later." };
    }
  }

  const owned = sources.filter((source) => "owner" in source);
  for (let start = 0; start < owned.length; start += CONCURRENT_READS) {
    const batch = owned.slice(start, start + CONCURRENT_READS);
    const results = await Promise.all(batch.map(readSource));
    results.forEach((result) => read.set(result.table, result));
  }
  // Children after every parent is in; a child of a child would need another pass.
  for (const source of sources.filter((item) => !("owner" in item))) {
    read.set(source.table, await readSource(source));
  }

  // In manifest order, so the file reads like the list of sources.
  const tables = sources.map((source) => read.get(source.table)!);
  return {
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    exported_at: (input.now ?? new Date()).toISOString(),
    account_id: userId,
    complete: tables.every((table) => table.status === "complete"),
    tables,
    not_included: EXPORT_EXCLUSIONS,
  };
}

/**
 * The export as JSON text in pieces: the header, then one table at a time, so
 * a large export is streamed instead of built as one string.
 */
export function* serializeFullDataExport(document: FullDataExport): Generator<string> {
  const { tables, ...header } = document;
  const headerText = JSON.stringify(header, null, 2);
  // Re-open the header object to append the tables array as its last member.
  yield headerText.slice(0, -2) + ',\n  "tables": [\n';
  for (let index = 0; index < tables.length; index++) {
    yield (index > 0 ? ",\n" : "") + JSON.stringify(tables[index]);
  }
  yield "\n  ]\n}\n";
}
