
import { reportDiagnostic } from '../security/diagnostics.ts';
import { fromTableByName, type TableName } from "../supabase/typed.ts";
import { createGuardedAdminClient } from "./client";

async function getExactCount(table: TableName, filter?: (query: any) => any) {
  const supabase = await createGuardedAdminClient();
  let query = fromTableByName(supabase, table).select("*", { count: "exact", head: true });
  if (filter) {
    query = filter(query);
  }

  const { count, error } = await query;
  if (error) {
    reportDiagnostic('admin.dashboard', 'failed', error);
    throw new Error("Dashboard counts could not be loaded. Please try again.");
  }

  return count ?? 0;
}

export async function getAdminDashboardCounts() {
  const supabase = await createGuardedAdminClient();
  const [officialEvents, arenaOfficialEvents, eventInstances, shareTokenRows] = await Promise.all([
    getExactCount("official_events"),
    getExactCount("arena_events"),
    getExactCount("event_instances"),
    supabase
      .from("event_share_tokens")
      .select("token, expires_at, revoked_at"),
  ]);

  if (shareTokenRows.error) {
    reportDiagnostic('admin.dashboard', 'failed', shareTokenRows.error);
    throw new Error("Dashboard counts could not be loaded. Please try again.");
  }

  const activeShareTokens =
    shareTokenRows.data?.filter((token) => {
      if (token.revoked_at) return false;
      if (!token.expires_at) return true;
      return new Date(token.expires_at).getTime() > Date.now();
    }).length ?? 0;

  return {
    officialEvents,
    arenaOfficialEvents,
    eventInstances,
    activeShareTokens,
  };
}
