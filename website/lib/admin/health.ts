import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";
import { redisRest } from "@/lib/security/rate-limit";
import { getSupabaseAnonKey, getSupabaseUrl } from "@/lib/supabase/env";

import { createGuardedAdminClient } from "./client";
import {
  auditCheck,
  backupCheck,
  checkFromProbe,
  deletionCheck,
  jobsCheck,
  overallState,
  parseSystemHealth,
  queuesCheck,
  type CheckState,
  type HealthCheck,
  type ProbeOutcome,
  type SystemHealthReport,
} from "./health-model";

const PROBE_TIMEOUT_MS = 8_000;

/**
 * Time one request to a URL taken from this deployment's own configuration.
 * Only the status and the time taken are kept; the body is never read.
 */
async function probe(url: string | null, init: RequestInit = {}): Promise<ProbeOutcome> {
  if (!url) return { status: null, latencyMs: null, failure: "not_configured" };
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    // Release the connection without reading the body.
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    const timedOut = (error as { name?: string } | null)?.name === "TimeoutError";
    return { status: null, latencyMs: Math.round(performance.now() - started), failure: timedOut ? "timeout" : "unreachable" };
  }
}

function apiReadinessUrl(): string | null {
  // SAKER_API_ORIGIN is the public identity the API announces (the website's own
  // address, where discovery is served). The API host itself comes from its base address.
  const origin = (process.env.SAKER_API_BASE_URI ?? process.env.SAKER_API_ORIGIN)?.trim();
  try {
    return origin && new URL(origin).protocol === "https:" ? new URL("/readyz", new URL(origin).origin).toString() : null;
  } catch {
    return null;
  }
}

/** The sign-in service is part of the database project; a missing setting means it is not checked, not that the page fails. */
function authHealthTarget(): { url: string; key: string } | null {
  try {
    return { url: new URL("/auth/v1/health", getSupabaseUrl()).toString(), key: getSupabaseAnonKey() };
  } catch {
    return null;
  }
}

async function databaseCheck(): Promise<HealthCheck> {
  const started = performance.now();
  try {
    const supabase = await createGuardedAdminClient();
    const { error } = await supabase.from("sport_types").select("key", { count: "exact", head: true });
    const latencyMs = Math.round(performance.now() - started);
    return checkFromProbe("database", "Database", { status: error ? 500 : 200, latencyMs });
  } catch (error) {
    reportDiagnostic("admin.dashboard", "failed", error);
    return checkFromProbe("database", "Database", { status: null, latencyMs: Math.round(performance.now() - started), failure: "unreachable" });
  }
}

async function rows<T>(read: (supabase: Awaited<ReturnType<typeof createGuardedAdminClient>>) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[] | null> {
  try {
    const { data, error } = await read(await createGuardedAdminClient());
    if (error) throw error;
    return data ?? [];
  } catch (error) {
    reportDiagnostic("admin.dashboard", "failed", error);
    return null;
  }
}

type AuditRow = { id?: string; created_at: string; payload: unknown };

/**
 * The backend's job, queue and backup report. "missing" until the function
 * exists on production: those lines then stay "not measured", not failed.
 */
async function systemReport(): Promise<SystemHealthReport | "missing" | null> {
  try {
    const admin = await createGuardedAdminClient();
    const { data, error } = await admin.rpc("admin_system_health");
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") return "missing";
      throw error;
    }
    const report = parseSystemHealth(data);
    if (!report) reportDiagnostic("admin.dashboard", "invalid_system_health", null);
    return report;
  } catch (error) {
    reportDiagnostic("admin.dashboard", "failed", error);
    return null;
  }
}

export interface SystemHealth {
  checkedAt: string;
  overall: CheckState;
  checks: HealthCheck[];
  /** Things this page cannot see yet, and why. They are never shown as healthy. */
  notMeasured: Array<{ label: string; why: string }>;
}

export async function loadSystemHealth(now: Date = new Date()): Promise<SystemHealth> {
  // Requires an admin before anything is probed.
  await createGuardedAdminClient();
  const redis = redisRest(process.env);
  const authHealth = authHealthTarget();
  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  const [database, auth, api, store, deletions, pendingAudit, reconcileAudit, report] = await Promise.all([
    databaseCheck(),
    probe(authHealth?.url ?? null, { headers: authHealth ? { apikey: authHealth.key } : {} }),
    probe(apiReadinessUrl()),
    probe(redis?.url ?? null, {
      method: "POST",
      headers: redis ? { Authorization: "Bearer " + redis.token, "Content-Type": "application/json" } : {},
      body: JSON.stringify(["PING"]),
    }),
    rows<{ status: string; created_at: string; updated_at: string }>((supabase) =>
      supabase.from("account_deletion_requests").select("status, created_at, updated_at").in("status", ["in_progress", "failed"]).order("created_at", { ascending: false }).limit(200)),
    // Only entries that may be unresolved are read, each kind filtered in the
    // database. Lookups are logged in the same table, so reading "the latest
    // 500" could push an old unresolved change out of view.
    rows<AuditRow>((supabase) =>
      supabase.from("admin_audit_logs").select("id, created_at, payload").gte("created_at", monthAgo).eq("payload->>status", "pending").order("created_at", { ascending: false }).limit(200)),
    rows<AuditRow>((supabase) =>
      supabase.from("admin_audit_logs").select("id, created_at, payload").gte("created_at", monthAgo).eq("payload->>needs_reconciliation", "true").order("created_at", { ascending: false }).limit(200)),
    systemReport(),
  ]);
  // An entry can match both filters; it is counted once. If either read failed, the check is unknown.
  const audit =
    pendingAudit === null || reconcileAudit === null
      ? null
      : [...new Map([...pendingAudit, ...reconcileAudit].map((row, index) => [row.id ?? "row-" + index, row])).values()];

  const checks: HealthCheck[] = [
    database,
    checkFromProbe("auth", "Sign-in service", auth),
    checkFromProbe("api", "Saker API (assistant and AI connections)", api, {
      timeoutNote: "On its current plan the API sleeps when idle and can take about a minute to wake; open this page again shortly.",
    }),
    checkFromProbe("store", "Connection store (Redis)", store),
    deletionCheck(deletions, now),
    auditCheck(audit, now),
  ];
  const measured = report !== "missing";
  const parsed = report === "missing" ? null : report;
  const backup = backupCheck(parsed, now);
  if (measured) checks.push(jobsCheck(parsed), queuesCheck(parsed, now));
  if (backup) checks.push(backup);

  return {
    checkedAt: now.toISOString(),
    overall: overallState(checks),
    checks,
    notMeasured: [
      ...(measured
        ? []
        : [
            { label: "Scheduled database jobs", why: "Whether each job ran and whether it failed is recorded in a part of the database the website cannot read. The backend's read-only report function is not on this database yet." },
            { label: "Score recompute queue", why: "The queue is private to the database; its depth and oldest item need the same function." },
          ]),
      ...(backup
        ? []
        : [{ label: "Backups", why: "The backup job runs outside the website and has not reported a success anywhere the website can read." }]),
      { label: "Errors in pages and the app", why: "Errors are written to the hosting logs. There is no error tracker yet to count them." },
    ],
  };
}
