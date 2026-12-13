// Progression RPC calls as the signed-in user (PostgREST through the caller's
// Supabase session; never a service key). Every call degrades instead of
// throwing: a database without the progression migrations is a normal state.

import {
  normalizeBadges,
  normalizeProgressionSummary,
  normalizeRules,
  normalizeXpEventsPage,
  type ProgressionBadges,
  type ProgressionEventsPage,
  type ProgressionRules,
  type ProgressionSummary,
} from "./model.ts";

export type ProgressionRpcClient = {
  rpc?: (functionName: string, args?: Record<string, unknown>) => unknown;
};

/** Outcome of one RPC: data, feature absent, or another failure. */
export type ProgressionResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "unavailable" }
  | { kind: "error"; error: unknown };

function readField(error: unknown, field: string) {
  try {
    const value = (error as Record<string, unknown> | null)?.[field];
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  } catch {
    return "";
  }
}

/**
 * True when PostgREST/Postgres says the function does not exist: `PGRST202`
 * (not in the schema cache), `42883` (undefined function) or HTTP 404. Per the
 * contract this means "progression unavailable": hide the feature, no retry.
 */
export function isProgressionMissingError(error: unknown): boolean {
  if (error == null) return false;
  const code = readField(error, "code").toUpperCase();
  if (code === "PGRST202" || code === "42883") return true;
  const status = readField(error, "status");
  if (status === "404") return true;
  const text = `${readField(error, "message")} ${readField(error, "details")} ${readField(error, "hint")}`.toLowerCase();
  return text.includes("could not find the function") ||
    (text.includes("function") && text.includes("does not exist"));
}

async function callRpc<T>(
  client: ProgressionRpcClient,
  name: string,
  args: Record<string, unknown> | undefined,
  normalize: (raw: unknown) => T | null,
): Promise<ProgressionResult<T>> {
  if (typeof client.rpc !== "function") return { kind: "unavailable" };
  let response: { data?: unknown; error?: unknown; status?: unknown } | null;
  try {
    response = (await client.rpc(name, args)) as typeof response;
  } catch (error) {
    return isProgressionMissingError(error)
      ? { kind: "unavailable" }
      : { kind: "error", error };
  }
  if (response?.error) {
    const error = response.error;
    const withStatus =
      response.status != null && readField(error, "status") === ""
        ? { ...(error as object), status: response.status }
        : error;
    return isProgressionMissingError(withStatus)
      ? { kind: "unavailable" }
      : { kind: "error", error };
  }
  const data = normalize(response?.data);
  // A payload that is not schema_version 1 is a contract we do not speak.
  return data == null ? { kind: "unavailable" } : { kind: "ok", data };
}

export function fetchMyProgression(client: ProgressionRpcClient, recentLimit = 20) {
  return callRpc<ProgressionSummary>(
    client,
    "get_my_progression",
    { p_recent_limit: Math.min(100, Math.max(0, Math.trunc(recentLimit))) },
    normalizeProgressionSummary,
  );
}

export type XpEventsQuery = {
  beforeOccurredAt?: string | null;
  beforeId?: number | null;
  limit?: number;
  includeZero?: boolean;
};

export function fetchMyXpEvents(client: ProgressionRpcClient, query: XpEventsQuery = {}) {
  const hasCursor = Boolean(query.beforeOccurredAt) && query.beforeId != null;
  return callRpc<ProgressionEventsPage>(
    client,
    "get_my_xp_events",
    {
      // Both cursor values or neither: one alone is rejected with 22023.
      p_before_occurred_at: hasCursor ? query.beforeOccurredAt : null,
      p_before_id: hasCursor ? query.beforeId : null,
      p_limit: Math.min(200, Math.max(1, Math.trunc(query.limit ?? 50))),
      p_include_zero: query.includeZero === true,
    },
    normalizeXpEventsPage,
  );
}

export function fetchMyBadges(client: ProgressionRpcClient) {
  return callRpc<ProgressionBadges>(client, "get_my_badges", undefined, normalizeBadges);
}

export function fetchProgressionRules(client: ProgressionRpcClient) {
  return callRpc<ProgressionRules>(client, "get_progression_rules", undefined, normalizeRules);
}

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** Parse ledger paging from untrusted query parameters; invalid input means page one. */
export function parseLedgerCursor(input: {
  before?: string | string[] | null;
  beforeId?: string | string[] | null;
}): { beforeOccurredAt: string; beforeId: number } | null {
  const before = Array.isArray(input.before) ? input.before[0] : input.before;
  const beforeIdRaw = Array.isArray(input.beforeId) ? input.beforeId[0] : input.beforeId;
  if (!before || !beforeIdRaw) return null;
  if (before.length > 40 || !ISO_INSTANT.test(before) || Number.isNaN(Date.parse(before))) return null;
  if (!/^\d{1,18}$/.test(beforeIdRaw)) return null;
  const beforeId = Number(beforeIdRaw);
  if (!Number.isSafeInteger(beforeId) || beforeId <= 0) return null;
  return { beforeOccurredAt: before, beforeId };
}
