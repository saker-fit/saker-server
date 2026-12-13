import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Json } from "./database.types.ts";

/**
 * Small escape hatches for the typed database client. Each is narrow on
 * purpose, so a use of any of them is easy to find and to justify.
 */

export type TableName = keyof Database["public"]["Tables"];
export type FunctionName = keyof Database["public"]["Functions"];

/**
 * Pass a value that is already JSON-shaped to a json or jsonb column.
 * TypeScript does not accept an interface (it has no index signature) or a
 * `Record<string, unknown>` as `Json`, although the value is sent exactly the
 * same way. Nothing changes at run time.
 */
export function asJson(value: object): Json {
  return value as Json;
}

/**
 * Start a query on a table whose name is chosen at run time, for example a list
 * of tables that are counted the same way. The table name must exist; its
 * columns are not checked, and `npm run check:db` does not see them either, so
 * keep the column names next to the table names.
 */
export function fromTableByName(client: unknown, table: TableName) {
  return (client as SupabaseClient).from(table);
}

/**
 * Call a database function whose name is chosen at run time from a fixed set.
 * The name must exist; the arguments are not checked.
 */
export function rpcByName(client: unknown, name: FunctionName, args: Record<string, unknown>) {
  return (client as SupabaseClient).rpc(name, args);
}

/**
 * A `bigint` column is typed `number`, but an ID that arrives as text (from a
 * form or a URL) is sent as that text: PostgREST accepts the decimal string,
 * and keeping it a string avoids losing precision on a large value.
 */
export function bigintId(id: string | number): number {
  return id as unknown as number;
}

type RpcResult = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

/**
 * Call a database function that production does not have yet, so it is not in
 * the generated types. The caller must cope with it being missing. Every use is
 * found by `npm run check:db` and needs an entry in
 * scripts/db-drift-allowlist.json; once the schema snapshot includes the
 * function, that entry fails the check and the call should become a normal
 * typed `client.rpc(...)`.
 */
export function rpcNotInSnapshot(client: unknown, name: string, args: Record<string, unknown>): RpcResult {
  return (client as { rpc: (name: string, args: Record<string, unknown>) => RpcResult }).rpc(name, args);
}
