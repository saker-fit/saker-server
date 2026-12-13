/**
 * Pure rules for the /ops system-health page: how a probe's outcome becomes a
 * status line. "ok" is only ever claimed for something that was actually
 * measured; anything that could not be measured is "unknown", not green.
 */

export type CheckState = "ok" | "problem" | "unknown";

export interface HealthCheck {
  key: string;
  label: string;
  state: CheckState;
  /** One sentence a person can act on. */
  detail: string;
  latencyMs: number | null;
}

/** A service is called slow above this; it still answered. */
export const SLOW_MS = 2_000;

export interface ProbeOutcome {
  /** HTTP status, or null when there was no response (timeout, network error, not configured). */
  status: number | null;
  latencyMs: number | null;
  /** Why there was no response. */
  failure?: "not_configured" | "timeout" | "unreachable";
}

export function checkFromProbe(key: string, label: string, outcome: ProbeOutcome, options: { timeoutNote?: string } = {}): HealthCheck {
  const { status, latencyMs } = outcome;
  if (outcome.failure === "not_configured") {
    return { key, label, state: "unknown", detail: "Not configured in this environment, so it was not checked.", latencyMs: null };
  }
  if (status === null) {
    const detail =
      outcome.failure === "timeout"
        ? `No answer in time.${options.timeoutNote ? " " + options.timeoutNote : ""}`
        : "Could not be reached.";
    return { key, label, state: "problem", detail, latencyMs };
  }
  if (status < 200 || status >= 300) {
    return { key, label, state: "problem", detail: `Answered with an error (HTTP ${status}).`, latencyMs };
  }
  const slow = latencyMs !== null && latencyMs > SLOW_MS;
  return {
    key,
    label,
    state: "ok",
    detail: slow ? `Answered, but slowly (${(latencyMs / 1000).toFixed(1)} s).` : "Answered normally.",
    latencyMs,
  };
}

/** A deletion that has been running this long has stalled. */
export const DELETION_STALLED_MINUTES = 60;

export function deletionCheck(
  rows: ReadonlyArray<{ status?: unknown; created_at?: unknown; updated_at?: unknown }> | null,
  now: Date = new Date(),
): HealthCheck {
  const base = { key: "deletions", label: "Account deletions", latencyMs: null };
  if (rows === null) return { ...base, state: "unknown", detail: "Deletion requests could not be read." };
  const failed = rows.filter((row) => row.status === "failed").length;
  const stalled = rows.filter((row) => {
    if (row.status !== "in_progress") return false;
    const since = Date.parse(String(row.updated_at ?? row.created_at ?? ""));
    return Number.isFinite(since) && now.getTime() - since > DELETION_STALLED_MINUTES * 60_000;
  }).length;
  const running = rows.filter((row) => row.status === "in_progress").length - stalled;
  if (failed || stalled) {
    const parts = [failed ? `${failed} failed` : null, stalled ? `${stalled} running for over an hour` : null].filter(Boolean);
    return { ...base, state: "problem", detail: `${parts.join(" and ")}. A person asked for their data to be deleted and it has not finished.` };
  }
  return { ...base, state: "ok", detail: running ? `${running} in progress, none failed or stalled.` : "None waiting, failed or stalled." };
}

/** An admin change left "pending" this long did not record its outcome. */
export const AUDIT_PENDING_MINUTES = 10;

export function auditCheck(
  rows: ReadonlyArray<{ created_at?: unknown; payload?: unknown }> | null,
  now: Date = new Date(),
): HealthCheck {
  const base = { key: "audit", label: "Admin changes", latencyMs: null };
  if (rows === null) return { ...base, state: "unknown", detail: "The audit log could not be read." };
  const unresolved = rows.filter((row) => {
    const payload = (row.payload ?? {}) as { status?: unknown; needs_reconciliation?: unknown };
    if (payload.needs_reconciliation === true) return true;
    const since = Date.parse(String(row.created_at ?? ""));
    return payload.status === "pending" && Number.isFinite(since) && now.getTime() - since > AUDIT_PENDING_MINUTES * 60_000;
  }).length;
  return unresolved
    ? { ...base, state: "problem", detail: `${unresolved} admin ${unresolved === 1 ? "change has" : "changes have"} an uncertain outcome in the last 30 days. Check each on the Audit page before retrying it.` }
    : { ...base, state: "ok", detail: "Every admin change in the last 30 days recorded its outcome." };
}

/** Worst state first: a problem anywhere is the headline. */
export function overallState(checks: readonly HealthCheck[]): CheckState {
  if (checks.some((check) => check.state === "problem")) return "problem";
  return checks.some((check) => check.state === "unknown") ? "unknown" : "ok";
}

/**
 * What `public.admin_system_health()` returns (service role only; names and
 * counts, never row contents). Agreed with the backend on 2026-11-15:
 * - a job's `last_status` is null when it has not run inside the run-history
 *   retention window; that is "no recent run", not a failure;
 * - `queues` is an empty list when there are none;
 * - `backup.last_success_at` stays null until the backup job reports a
 *   success, and until then backups stay "not measured".
 */
export interface SystemHealthReport {
  checkedAt: string;
  jobs: Array<{ name: string; schedule: string; active: boolean; lastRunAt: string | null; lastStatus: "succeeded" | "failed" | null; failures24h: number }>;
  queues: Array<{ name: string; depth: number; oldestAt: string | null }>;
  backup: { lastSuccessAt: string | null; staleAfterHours: number | null };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const isInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** The report, or null when its shape is not the agreed one (then nothing in it is trusted). */
export function parseSystemHealth(raw: unknown): SystemHealthReport | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const backup = value.backup as Record<string, unknown> | null | undefined;
  if (!isInstant(value.checked_at) || !Array.isArray(value.jobs) || !Array.isArray(value.queues) || !backup || typeof backup !== "object") return null;
  if (backup.last_success_at !== null && !isInstant(backup.last_success_at)) return null;
  const jobs: SystemHealthReport["jobs"] = [];
  for (const job of value.jobs as Array<Record<string, unknown>>) {
    const status = job?.last_status as "succeeded" | "failed" | null | undefined;
    if (!isText(job?.name) || typeof job.schedule !== "string" || typeof job.active !== "boolean" || !isCount(job.failures_24h)) return null;
    if (!(job.last_run_at === null || isInstant(job.last_run_at)) || !(status === null || status === "succeeded" || status === "failed")) return null;
    jobs.push({ name: job.name, schedule: job.schedule, active: job.active, lastRunAt: job.last_run_at as string | null, lastStatus: status ?? null, failures24h: job.failures_24h });
  }
  const queues: SystemHealthReport["queues"] = [];
  for (const queue of value.queues as Array<Record<string, unknown>>) {
    if (!isText(queue?.name) || !isCount(queue.depth) || !(queue.oldest_at === null || isInstant(queue.oldest_at))) return null;
    queues.push({ name: queue.name, depth: queue.depth, oldestAt: queue.oldest_at as string | null });
  }
  const stale = backup.stale_after_hours;
  return {
    checkedAt: value.checked_at,
    jobs,
    queues,
    backup: {
      lastSuccessAt: (backup.last_success_at as string | null) ?? null,
      staleAfterHours: typeof stale === "number" && stale > 0 && stale <= 24 * 14 ? stale : null,
    },
  };
}

const list = (names: string[]) => (names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`);

export function jobsCheck(report: SystemHealthReport | null): HealthCheck {
  const base = { key: "jobs", label: "Scheduled database jobs", latencyMs: null };
  if (!report) return { ...base, state: "unknown", detail: "The job report could not be read." };
  const active = report.jobs.filter((job) => job.active);
  if (active.length === 0) return { ...base, state: "unknown", detail: "No active scheduled jobs were reported." };
  const failing = active.filter((job) => job.lastStatus === "failed" || job.failures24h > 0);
  if (failing.length) {
    return { ...base, state: "problem", detail: `${failing.length} of ${active.length} jobs failed in the last day: ${list(failing.map((job) => job.name))}. Check the database logs for those jobs.` };
  }
  const silent = active.filter((job) => job.lastStatus === null);
  if (silent.length) {
    return { ...base, state: "unknown", detail: `None failed, but ${list(silent.map((job) => job.name))} has no recent run on record.` };
  }
  return { ...base, state: "ok", detail: `All ${active.length} active jobs ran recently; none failed in the last day.` };
}

/** A queue item waiting this long means the worker that drains it has stopped. */
export const QUEUE_STALE_MINUTES = 30;
/**
 * Queues drained less often than every few minutes. Accounts whose
 * progression update failed wait for the nightly retry, so a day is normal.
 */
export const QUEUE_STALE_MINUTES_BY_NAME: Record<string, number> = { progression_enqueue_misses: 26 * 60 };

export function queuesCheck(report: SystemHealthReport | null, now: Date = new Date()): HealthCheck {
  const base = { key: "queues", label: "Score recompute queue", latencyMs: null };
  if (!report) return { ...base, state: "unknown", detail: "The queue report could not be read." };
  if (report.queues.length === 0) return { ...base, state: "ok", detail: "No recompute queues exist." };
  const limit = (name: string) => QUEUE_STALE_MINUTES_BY_NAME[name] ?? QUEUE_STALE_MINUTES;
  const stale = report.queues.filter((queue) => queue.oldestAt !== null && now.getTime() - Date.parse(queue.oldestAt) > limit(queue.name) * 60_000);
  const waiting = report.queues.reduce((sum, queue) => sum + queue.depth, 0);
  if (stale.length) {
    return { ...base, state: "problem", detail: `Items have waited longer than they should in ${list(stale.map((queue) => queue.name))}. Scores or progression are not being updated.` };
  }
  return { ...base, state: "ok", detail: waiting ? `${waiting} items waiting, none for long.` : "Nothing waiting." };
}

/** Backups run once a day (00:23 UTC); one daily run plus two hours of slack, as the backend reports in stale_after_hours. */
export const BACKUP_STALE_HOURS = 26;

/** Null while the backup job does not report successes: backups then stay "not measured". */
export function backupCheck(report: SystemHealthReport | null, now: Date = new Date()): HealthCheck | null {
  if (!report?.backup.lastSuccessAt) return null;
  const base = { key: "backup", label: "Backups", latencyMs: null };
  const hours = (now.getTime() - Date.parse(report.backup.lastSuccessAt)) / 3_600_000;
  return hours > (report.backup.staleAfterHours ?? BACKUP_STALE_HOURS)
    ? { ...base, state: "problem", detail: `The newest successful backup is ${Math.floor(hours)} hours old. Check the backup workflow in GitHub Actions.` }
    : { ...base, state: "ok", detail: `The newest successful backup is ${Math.max(0, Math.floor(hours))} hours old.` };
}
