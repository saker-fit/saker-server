import "server-only";

import { cache } from "react";

import { reportDiagnostic } from "@/lib/security/diagnostics";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

import { createGuardedAdminClient } from "./client";
import { readFederationReports } from "./federation-reports";
import { auditCheck, deletionCheck, jobsCheck, parseSystemHealth, queuesCheck, type HealthCheck } from "./health-model";
import { parseAdminOverview, type AdminOverview } from "./overview-model";

type AdminClient = Awaited<ReturnType<typeof createGuardedAdminClient>>;

/** A count, or null when it could not be read (then the page says "unknown", never 0). */
export type MaybeCount = number | null;

async function count(read: (supabase: AdminClient) => PromiseLike<{ count: number | null; error: unknown }>): Promise<MaybeCount> {
  try {
    const { count: value, error } = await read(await createGuardedAdminClient());
    if (error) throw error;
    return value ?? 0;
  } catch (error) {
    reportDiagnostic("admin.overview", "failed", error);
    return null;
  }
}

const sum = (...values: MaybeCount[]): MaybeCount => (values.some((value) => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0));

export interface AttentionCounts {
  /** Social reports still open or under review, plus open reports from other servers. */
  reports: MaybeCount;
  /** Races people added that wait for approval. */
  races: MaybeCount;
  /** Barcodes people flagged that nobody has reviewed. */
  foodFlags: MaybeCount;
  /** Foods people submitted for review that nobody has decided. */
  submittedFoods: MaybeCount;
  /** Medals queued, failed or stuck with an expired claim. */
  medals: MaybeCount;
}

/**
 * The numbers in the side menu and on the start page. Read once per request
 * (the menu and the page share it), each on its own so one failure does not
 * hide the rest.
 */
export const getAttentionCounts = cache(async (): Promise<AttentionCounts> => {
  const now = new Date().toISOString();
  const [contentReports, federationReports, races, foodFlags, submittedFoods, medalsQueued, medalsStuck] = await Promise.all([
    count((supabase) => supabase.from("content_reports").select("id", { count: "exact", head: true }).in("status", ["open", "under_review"])),
    createGuardedAdminClient()
      .then((client) => readFederationReports(client, "open"))
      .then((read) => (read.kind === "ok" ? read.reports.length : read.kind === "missing" ? 0 : null))
      .catch(() => null),
    count((supabase) =>
      supabase.from("event_instances").select("id", { count: "exact", head: true }).eq("approval_status", "pending").is("duplicate_of_event_instance_id", null)),
    createGuardedAdminClient()
      .then(async (client) => {
        const { data, error } = await client.rpc("admin_open_flagged_food_count");
        if (error) throw error;
        return typeof data === "number" ? data : null;
      })
      .catch((error) => {
        reportDiagnostic("admin.overview", "failed", error);
        return null;
      }),
    count((supabase) => supabase.from("food_cache").select("barcode", { count: "exact", head: true }).eq("is_manual_contribution", true).eq("is_verified", false).eq("is_quarantined", false)),
    count((supabase) => supabase.from("race_medals").select("id", { count: "exact", head: true }).in("status", ["queued", "failed"])),
    count((supabase) => supabase.from("race_medals").select("id", { count: "exact", head: true }).eq("status", "claimed").lt("lease_expires_at", now)),
  ]);
  return { reports: sum(contentReports, federationReports), races, foodFlags, submittedFoods, medals: sum(medalsQueued, medalsStuck) };
});

/**
 * The health lines that need no outside call: deletions, admin changes, the
 * database's own jobs and queues. Quick enough for the start page; the Health
 * page adds the slower probes of each service.
 */
export async function loadQuietChecks(now: Date = new Date()): Promise<HealthCheck[]> {
  const supabase = await createGuardedAdminClient();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const rows = async <T,>(read: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[] | null> => {
    try {
      const { data, error } = await read;
      if (error) throw error;
      return data ?? [];
    } catch (error) {
      reportDiagnostic("admin.overview", "failed", error);
      return null;
    }
  };
  type AuditRow = { id: string; created_at: string; payload: unknown };
  const [deletions, pending, reconcile, report] = await Promise.all([
    rows(supabase.from("account_deletion_requests").select("status, created_at, updated_at").in("status", ["in_progress", "failed"]).limit(200)),
    rows<AuditRow>(supabase.from("admin_audit_logs").select("id, created_at, payload").gte("created_at", monthAgo).eq("payload->>status", "pending").limit(200)),
    rows<AuditRow>(supabase.from("admin_audit_logs").select("id, created_at, payload").gte("created_at", monthAgo).eq("payload->>needs_reconciliation", "true").limit(200)),
    Promise.resolve(supabase.rpc("admin_system_health")).then(({ data, error }) => (error ? null : parseSystemHealth(data)), () => null),
  ]);
  const audit = pending === null || reconcile === null ? null : [...new Map([...pending, ...reconcile].map((row) => [row.id, row])).values()];
  const checks = [deletionCheck(deletions, now), auditCheck(audit, now)];
  if (report) checks.push(jobsCheck(report), queuesCheck(report, now));
  else checks.push({ key: "jobs", label: "Database jobs and queues", state: "unknown", detail: "The database's job report could not be read.", latencyMs: null });
  return checks;
}

export interface Pulse {
  accounts: MaybeCount;
  newAccounts7d: MaybeCount;
  newAccounts30d: MaybeCount;
  workouts7d: MaybeCount;
  foods7d: MaybeCount;
  activities7d: MaybeCount;
  posts7d: MaybeCount;
}

/** How Saker is being used, in counts only. */
export async function loadPulse(now: Date = new Date()): Promise<Pulse> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const accounts = createGuardedAdminClient()
    .then(async (client) => {
      const { data, error } = await client.auth.admin.listUsers({ page: 1, perPage: 1 });
      if (error) throw error;
      // Auth reports a total only when there is more than one page; with one
      // page, the page itself is every account.
      const total = (data as { total?: unknown }).total;
      return typeof total === "number" && total > 0 ? total : data.users.length;
    })
    .catch((error) => {
      reportDiagnostic("admin.overview", "failed", error);
      return null;
    });
  const [total, newAccounts7d, newAccounts30d, workouts7d, foods7d, activities7d, posts7d] = await Promise.all([
    accounts,
    count((supabase) => supabase.from("user_profiles").select("id", { count: "exact", head: true }).gte("created_at", weekAgo)),
    count((supabase) => supabase.from("user_profiles").select("id", { count: "exact", head: true }).gte("created_at", monthAgo)),
    count((supabase) => supabase.from("workouts").select("id", { count: "exact", head: true }).gte("created_at", weekAgo)),
    count((supabase) => supabase.from("food_logs").select("id", { count: "exact", head: true }).gte("created_at", weekAgo)),
    count((supabase) => supabase.from("health_activities").select("id", { count: "exact", head: true }).gte("logged_at", weekAgo)),
    count((supabase) => supabase.from("user_posts").select("id", { count: "exact", head: true }).gte("created_at", weekAgo)),
  ]);
  return { accounts: total, newAccounts7d, newAccounts30d, workouts7d, foods7d, activities7d, posts7d };
}

/**
 * The backend's overview (Pro, AI spend, uptime, federation, medals).
 * "missing" until its database function is on production.
 */
export async function loadAdminOverview(): Promise<AdminOverview | "missing" | null> {
  try {
    const { data, error } = await rpcNotInSnapshot(await createGuardedAdminClient(), "admin_overview", {});
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return "missing";
      throw error;
    }
    const parsed = parseAdminOverview(data);
    if (!parsed) reportDiagnostic("admin.overview", "invalid_response", null);
    return parsed;
  } catch (error) {
    reportDiagnostic("admin.overview", "failed", error);
    return null;
  }
}
