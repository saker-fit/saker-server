import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, unknown[] | Error>,
  inserted: [] as Array<Record<string, unknown>>,
  insertFails: false,
  filters: [] as Array<[string, string, unknown]>,
  admin: vi.fn(),
  // What admin_system_health() answers; missing until the backend's window adds it.
  report: { data: null, error: { code: "PGRST202", message: "not found" } } as { data: unknown; error: unknown },
}));

vi.mock("server-only", () => ({}));
// The real module reads these once at import time, so they are supplied here.
vi.mock("@/lib/supabase/env", () => ({ getSupabaseUrl: () => "https://db.example.test", getSupabaseAnonKey: () => "anon" }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminPage: vi.fn(async () => ({ id: "admin-1" })), requireAdminAction: state.admin }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    rpc: async (name: string) => (name === "admin_system_health" ? state.report : { data: null, error: { message: "unexpected" } }),
    from(table: string) {
      const source = state.tables[table];
      const result = source instanceof Error ? { data: null, count: null, error: source } : { data: source ?? [], count: (source ?? []).length, error: null };
      const query: Record<string, any> = {};
      let rows = source instanceof Error ? [] : [...((source ?? []) as Array<Record<string, any>>)];
      for (const method of ["select", "in", "gte", "order", "limit"]) query[method] = () => query;
      // Supports the JSON filters the audit check uses: payload->>key equals a text value.
      query.eq = (column: string, value: unknown) => {
        state.filters.push([table, column, value]);
        const key = /^payload->>(\w+)$/.exec(column)?.[1];
        if (key) rows = rows.filter((row) => String(row.payload?.[key]) === value);
        return query;
      };
      query.insert = async (row: Record<string, unknown>) => {
        state.inserted.push(row);
        return { error: state.insertFails ? { message: "PRIVATE" } : null };
      };
      query.then = (resolve: (value: unknown) => unknown) => resolve(source instanceof Error ? result : { data: rows, count: rows.length, error: null });
      return query;
    },
  }),
}));

import AdminHealthPage from "@/app/ops/health/page";
import { recordAdminRead } from "@/lib/admin/client";
import { loadSystemHealth } from "@/lib/admin/health";
import { auditCheck, backupCheck, checkFromProbe, deletionCheck, jobsCheck, overallState, parseSystemHealth, queuesCheck } from "@/lib/admin/health-model";

const NOW = new Date("2026-11-14T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function stubServices(answer: (url: string) => Response | Error) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const result = answer(String(input));
      if (result instanceof Error) throw result;
      return result;
    }),
  );
}

beforeEach(() => {
  state.tables = { sport_types: [{ key: "running" }], account_deletion_requests: [], admin_audit_logs: [] };
  state.inserted = [];
  state.insertFails = false;
  state.filters = [];
  state.report = { data: null, error: { code: "PGRST202", message: "not found" } };
  state.admin.mockReset().mockResolvedValue({ id: "admin-1" });
  vi.stubEnv("SAKER_API_ORIGIN", "https://api.example.test");
  vi.stubEnv("CONNECT_AI_REDIS_URL", "https://redis.example.test");
  vi.stubEnv("CONNECT_AI_REDIS_TOKEN", "token");
  stubServices(() => new Response("{}", { status: 200 }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("health rules", () => {
  it("claims a service works only when it answered", () => {
    expect(checkFromProbe("api", "API", { status: 200, latencyMs: 120 })).toMatchObject({ state: "ok", detail: "Answered normally." });
    expect(checkFromProbe("api", "API", { status: 200, latencyMs: 3400 })).toMatchObject({ state: "ok", detail: "Answered, but slowly (3.4 s)." });
    expect(checkFromProbe("api", "API", { status: 503, latencyMs: 80 })).toMatchObject({ state: "problem", detail: "Answered with an error (HTTP 503)." });
    expect(checkFromProbe("api", "API", { status: null, latencyMs: 8000, failure: "timeout" }, { timeoutNote: "It may be waking." })).toMatchObject({
      state: "problem",
      detail: "No answer in time. It may be waking.",
    });
    // Not configured is unknown, never green.
    expect(checkFromProbe("api", "API", { status: null, latencyMs: null, failure: "not_configured" }).state).toBe("unknown");
  });

  it("treats a failed or long-running deletion as a problem", () => {
    expect(deletionCheck([], NOW)).toMatchObject({ state: "ok" });
    expect(deletionCheck([{ status: "in_progress", created_at: minutesAgo(5), updated_at: minutesAgo(5) }], NOW)).toMatchObject({
      state: "ok",
      detail: "1 in progress, none failed or stalled.",
    });
    expect(deletionCheck([{ status: "in_progress", created_at: minutesAgo(200), updated_at: minutesAgo(90) }, { status: "failed" }], NOW)).toMatchObject({
      state: "problem",
      detail: expect.stringContaining("1 failed and 1 running for over an hour"),
    });
    expect(deletionCheck(null, NOW).state).toBe("unknown");
  });

  it("flags admin changes whose outcome was never recorded", () => {
    const rows = [
      { created_at: minutesAgo(2), payload: { status: "pending" } }, // still running
      { created_at: minutesAgo(45), payload: { status: "pending" } },
      { created_at: minutesAgo(600), payload: { status: "failed", needs_reconciliation: true } },
      { created_at: minutesAgo(700), payload: { status: "succeeded", kind: "read" } },
    ];
    expect(auditCheck(rows, NOW)).toMatchObject({ state: "problem", detail: expect.stringContaining("2 admin changes have an uncertain outcome") });
    expect(auditCheck([rows[0], rows[3]], NOW).state).toBe("ok");
    expect(auditCheck(null, NOW).state).toBe("unknown");
  });

  it("leads with the worst state", () => {
    const check = (state: "ok" | "problem" | "unknown") => ({ key: state, label: state, state, detail: "", latencyMs: null });
    expect(overallState([check("ok"), check("unknown"), check("problem")])).toBe("problem");
    expect(overallState([check("ok"), check("unknown")])).toBe("unknown");
    expect(overallState([check("ok")])).toBe("ok");
  });
});

describe("backend report rules", () => {
  const report = (overrides: Record<string, unknown> = {}) =>
    parseSystemHealth({ checked_at: NOW.toISOString(), jobs: [], queues: [], backup: { last_success_at: null }, ...overrides });

  it("calls a job with no recent run unknown, not failed", () => {
    const parsed = report({ jobs: [{ name: "weekly", schedule: "0 0 * * 0", active: true, last_run_at: null, last_status: null, failures_24h: 0 }] });
    expect(jobsCheck(parsed)).toMatchObject({ state: "unknown", detail: expect.stringContaining("weekly has no recent run") });
  });

  it("flags a queue whose oldest item has waited too long", () => {
    expect(queuesCheck(report({ queues: [] }), NOW)).toMatchObject({ state: "ok", detail: "No recompute queues exist." });
    expect(queuesCheck(report({ queues: [{ name: "q", depth: 9, oldest_at: minutesAgo(45) }] }), NOW)).toMatchObject({ state: "problem" });
    // Failed progression updates wait for the nightly retry: half a day is normal, two days is not.
    expect(queuesCheck(report({ queues: [{ name: "progression_enqueue_misses", depth: 1, oldest_at: minutesAgo(12 * 60) }] }), NOW)).toMatchObject({ state: "ok" });
    expect(queuesCheck(report({ queues: [{ name: "progression_enqueue_misses", depth: 1, oldest_at: minutesAgo(48 * 60) }] }), NOW)).toMatchObject({ state: "problem" });
  });

  it("measures backups only once a success is reported", () => {
    expect(backupCheck(report(), NOW)).toBeNull();
    expect(backupCheck(report({ backup: { last_success_at: minutesAgo(60) } }), NOW)).toMatchObject({ state: "ok" });
    // Daily backups: a success 14 hours ago is on time, one 27 hours ago means a missed run.
    expect(backupCheck(report({ backup: { last_success_at: minutesAgo(14 * 60) } }), NOW)).toMatchObject({ state: "ok" });
    expect(backupCheck(report({ backup: { last_success_at: minutesAgo(27 * 60) } }), NOW)).toMatchObject({ state: "problem" });
    // The backend's own threshold wins when it sends one.
    expect(backupCheck(report({ backup: { last_success_at: minutesAgo(14 * 60), stale_after_hours: 12 } }), NOW)).toMatchObject({ state: "problem" });
  });
});

describe("system health page", () => {
  it("checks each service once and lists what it cannot see", async () => {
    const health = await loadSystemHealth(NOW);
    expect(health.overall).toBe("ok");
    expect(health.checks.map((check) => [check.key, check.state])).toEqual([
      ["database", "ok"], ["auth", "ok"], ["api", "ok"], ["store", "ok"], ["deletions", "ok"], ["audit", "ok"],
    ]);
    const urls = (fetch as unknown as { mock: { calls: Array<[string]> } }).mock.calls.map(([url]) => url);
    expect(urls).toEqual(expect.arrayContaining(["https://db.example.test/auth/v1/health", "https://api.example.test/readyz", "https://redis.example.test"]));
    expect(health.notMeasured.map((item) => item.label)).toEqual(["Scheduled database jobs", "Score recompute queue", "Backups", "Errors in pages and the app"]);
  });

  it("checks the API host from its base address when the announced origin is the website", async () => {
    vi.stubEnv("SAKER_API_ORIGIN", "https://site.example.test");
    vi.stubEnv("SAKER_API_BASE_URI", "https://api.example.test/api/v1");
    await loadSystemHealth(NOW);
    const urls = (fetch as unknown as { mock: { calls: Array<[string]> } }).mock.calls.map(([url]) => url);
    expect(urls).toContain("https://api.example.test/readyz");
    expect(urls).not.toContain("https://site.example.test/readyz");
  });

  it("reports a sleeping API, a missing store and a failed deletion without calling them healthy", async () => {
    vi.stubEnv("CONNECT_AI_REDIS_URL", "");
    vi.stubEnv("CONNECT_AI_REDIS_TOKEN", "");
    state.tables.account_deletion_requests = [{ status: "failed", created_at: minutesAgo(30), updated_at: minutesAgo(30) }];
    stubServices((url) => (url.includes("readyz") ? Object.assign(new Error("timed out"), { name: "TimeoutError" }) : new Response("{}", { status: 200 })));

    render(await AdminHealthPage());
    expect(screen.getByRole("heading", { level: 1, name: "Something needs attention" })).toBeInTheDocument();
    expect(screen.getByText(/can take about a minute to wake/)).toBeInTheDocument();
    expect(screen.getByText("Not configured in this environment, so it was not checked.")).toBeInTheDocument();
    expect(screen.getByText(/1 failed\. A person asked for their data to be deleted/)).toBeInTheDocument();
    expect(screen.getByText("These are not known to be working")).toBeInTheDocument();
    expect(screen.getAllByText("Needs attention")).toHaveLength(2);
    expect(screen.getAllByText("Not checked")).toHaveLength(1);
  });

  it("finds an unresolved admin change however many lookups were logged after it", async () => {
    const read = (index: number) => ({ id: "read-" + index, created_at: minutesAgo(index), payload: { kind: "read", status: "succeeded" } });
    state.tables.admin_audit_logs = [
      ...Array.from({ length: 900 }, (_, index) => read(index + 1)),
      // Both markers on one entry: it is one change, counted once.
      { id: "stuck", created_at: minutesAgo(20_000), payload: { status: "pending", needs_reconciliation: true } },
    ];
    const health = await loadSystemHealth(NOW);
    expect(health.checks.find((check) => check.key === "audit")).toMatchObject({
      state: "problem",
      detail: expect.stringContaining("1 admin change has an uncertain outcome"),
    });
    // The database does the filtering, so the answer does not depend on how many rows come back first.
    expect(state.filters).toContainEqual(["admin_audit_logs", "payload->>status", "pending"]);
    expect(state.filters).toContainEqual(["admin_audit_logs", "payload->>needs_reconciliation", "true"]);
  });

  it("adds jobs, queues and backups once the backend reports them", async () => {
    state.report = {
      data: {
        checked_at: NOW.toISOString(),
        jobs: [
          { name: "recompute-performance", schedule: "*/2 * * * *", active: true, last_run_at: minutesAgo(1), last_status: "succeeded", failures_24h: 0 },
          { name: "trim-cron-history", schedule: "0 3 * * *", active: true, last_run_at: minutesAgo(600), last_status: "failed", failures_24h: 1 },
        ],
        queues: [{ name: "performance_recompute", depth: 3, oldest_at: minutesAgo(2) }],
        backup: { last_success_at: null },
      },
      error: null,
    };
    const health = await loadSystemHealth(NOW);
    expect(health.checks.map((check) => [check.key, check.state])).toEqual(
      expect.arrayContaining([["jobs", "problem"], ["queues", "ok"]]),
    );
    expect(health.checks.find((check) => check.key === "jobs")?.detail).toMatch(/1 of 2 jobs failed in the last day: trim-cron-history/);
    // No backup success reported yet: still not measured, never "working".
    expect(health.checks.find((check) => check.key === "backup")).toBeUndefined();
    expect(health.notMeasured.map((item) => item.label)).toEqual(["Backups", "Errors in pages and the app"]);
  });

  it("does not trust a report in an unexpected shape", async () => {
    state.report = { data: { checked_at: NOW.toISOString(), jobs: "lots", queues: [], backup: {} }, error: null };
    const health = await loadSystemHealth(NOW);
    expect(health.checks.find((check) => check.key === "jobs")).toMatchObject({ state: "unknown" });
    expect(health.overall).toBe("unknown");
  });

  it("refuses to probe anything for someone who is not an admin", async () => {
    state.admin.mockRejectedValue(new Error("Forbidden"));
    await expect(loadSystemHealth(NOW)).rejects.toThrow("Forbidden");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("recording an admin lookup", () => {
  it("writes who looked at what, marked as a read", async () => {
    await recordAdminRead({ action: "view_account", targetTable: "auth.users", targetId: "abc", payload: { search_kind: "id" } });
    expect(state.inserted).toEqual([
      { admin_user_id: "admin-1", action: "view_account", target_table: "auth.users", target_id: "abc", payload: { audit_version: 1, kind: "read", status: "succeeded", search_kind: "id" } },
    ]);
  });

  it("fails closed, without leaking the database error", async () => {
    state.insertFails = true;
    await expect(recordAdminRead({ action: "view_account", targetTable: "auth.users", targetId: "abc" })).rejects.toThrow(/could not be recorded/);
    await expect(recordAdminRead({ action: "view_account", targetTable: "auth.users", targetId: "abc" })).rejects.not.toThrow(/PRIVATE/);
  });
});
