import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ADA = "11111111-1111-4111-8111-111111111111";
const BO = "22222222-2222-4222-8222-222222222222";
const GONE = "33333333-3333-4333-8333-333333333333";

const state = vi.hoisted(() => ({
  users: [] as Array<Record<string, unknown>>,
  tables: {} as Record<string, unknown[] | Error>,
  reads: [] as Array<Record<string, unknown>>,
  auditFails: false,
  filters: [] as Array<[string, string, unknown]>,
  rpc: {} as Record<string, unknown>,
  rpcCalls: [] as Array<[string, unknown]>,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminPage: vi.fn(async () => ({ id: "admin-1" })) }));
// The actions themselves are tested in admin-support-actions.test.ts; here only the page matters.
vi.mock("@/app/ops/accounts/[id]/actions", () => ({ runSupportAction: vi.fn(async () => ({ ok: true, message: "" })) }));
vi.mock("@/lib/admin/client", () => ({
  recordAdminRead: vi.fn(async (entry: Record<string, unknown>) => {
    if (state.auditFails) throw new Error("This lookup could not be recorded in the audit log, so nothing was shown. Please try again.");
    state.reads.push(entry);
  }),
  createGuardedAdminClient: vi.fn(async () => ({
    auth: {
      admin: {
        listUsers: async ({ page, perPage }: { page: number; perPage: number }) => ({
          data: { users: state.users.slice((page - 1) * perPage, page * perPage) },
          error: null,
        }),
        getUserById: async (id: string) => {
          const user = state.users.find((item) => item.id === id);
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404 } };
        },
      },
    },
    // Like PostgREST: a function the database does not have is "not found".
    rpc: async (name: string, args: unknown) => {
      state.rpcCalls.push([name, args]);
      return name in state.rpc ? { data: state.rpc[name], error: null } : { data: null, error: { code: "PGRST202", message: "not found" } };
    },
    from(table: string) {
      const source = state.tables[table];
      let rows = source instanceof Error ? [] : [...((source ?? []) as Array<Record<string, unknown>>)];
      const query: Record<string, any> = {};
      for (const method of ["select", "order", "limit", "gte"]) query[method] = () => query;
      query.eq = (column: string, value: unknown) => {
        state.filters.push([table, column, value]);
        rows = rows.filter((row) => !(column in row) || row[column] === value);
        return query;
      };
      query.in = (column: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[column]));
        return query;
      };
      query.ilike = (column: string, pattern: string) => {
        state.filters.push([table, column, pattern]);
        const needle = pattern.slice(1, -1).replace(/\\(.)/g, "$1").toLowerCase();
        rows = rows.filter((row) => String(row[column] ?? "").toLowerCase().includes(needle));
        return query;
      };
      query.maybeSingle = async () => (source instanceof Error ? { data: null, error: source } : { data: rows[0] ?? null, error: null });
      query.then = (resolve: (value: unknown) => unknown) =>
        resolve(source instanceof Error ? { data: null, count: null, error: source } : { data: rows, count: rows.length, error: null });
      return query;
    },
  })),
}));

import AdminAccountPage from "@/app/ops/accounts/[id]/page";
import AdminAccountsPage from "@/app/ops/accounts/page";
import {
  containsPattern,
  countAccounts,
  deletionState,
  effectiveModules,
  isBanned,
  lastActivity,
  parseAccountQuery,
  signInMethods,
} from "@/lib/admin/account-model";
import { loadAccount, searchAccounts } from "@/lib/admin/accounts";

const NOW = new Date("2026-11-14T12:00:00Z");
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

beforeEach(() => {
  state.users = [
    { id: ADA, email: "ada@example.test", email_confirmed_at: daysAgo(40), created_at: daysAgo(40), last_sign_in_at: daysAgo(2), app_metadata: { providers: ["email"] } },
    { id: BO, email: "bo@elsewhere.test", email_confirmed_at: null, created_at: daysAgo(3), last_sign_in_at: null, app_metadata: { provider: "email" } },
  ];
  state.tables = {
    user_profiles: [
      { id: ADA, display_name: "Ada L.", username: "ada_runs", is_public: false, timezone: "Europe/London", language: "en", unit_system: "metric", onboarding_completed_at: daysAgo(39) },
      { id: BO, display_name: "Bo 100%", username: null },
    ],
    user_settings: [{ user_id: ADA, nutrition_module_enabled: true, food_logging_enabled: false, hydration_logging_enabled: true, fasting_enabled: false, social_enabled: true, notifications_enabled: true }],
    user_roles: [],
    social_account_moderation: [],
    account_deletion_requests: [{ id: "d1", user_id: GONE, status: "completed", requested_via: "website", created_at: daysAgo(9), completed_at: daysAgo(9), attempt_count: 1, failure_reason: null }],
    admin_audit_logs: [],
    workouts: [{ user_id: ADA, logged_at: daysAgo(1) }, { user_id: ADA, logged_at: daysAgo(5) }],
    health_activities: [],
    food_logs: [{ user_id: ADA, logged_at: daysAgo(3) }],
    weight_logs: [],
    planned_workouts: [],
  };
  state.reads = [];
  state.filters = [];
  state.auditFails = false;
  state.rpc = { saker_email_ownership_check: true };
  state.rpcCalls = [];
});

describe("account lookup rules", () => {
  it("reads the search box as an ID, an email, a name, or nothing", () => {
    expect(parseAccountQuery(undefined)).toEqual({ kind: "latest" });
    expect(parseAccountQuery("   ")).toEqual({ kind: "latest" });
    expect(parseAccountQuery(ADA.toUpperCase())).toEqual({ kind: "id", id: ADA });
    expect(parseAccountQuery(" Ada@Example.test ")).toEqual({ kind: "email", term: "ada@example.test" });
    expect(parseAccountQuery("ada_runs")).toEqual({ kind: "name", term: "ada_runs" });
    expect(parseAccountQuery("a")).toEqual({ kind: "too_short" });
    expect(parseAccountQuery(["x", "y"])).toEqual({ kind: "too_short" });
  });

  it("takes LIKE wildcards in a search literally", () => {
    expect(containsPattern("100%_a\\b")).toBe("%100\\%\\_a\\\\b%");
  });

  it("summarises accounts and their state", () => {
    const users = [
      { created_at: "2026-11-10T00:00:00Z", last_sign_in_at: "2026-11-13T00:00:00Z", email_confirmed_at: "2026-11-10T00:00:00Z" },
      { created_at: "2026-10-20T00:00:00Z", last_sign_in_at: "2026-10-21T00:00:00Z", email_confirmed_at: null },
      { created_at: "2025-01-01T00:00:00Z", last_sign_in_at: null, email_confirmed_at: "2025-01-01T00:00:00Z" },
    ];
    expect(countAccounts(users, true, NOW)).toEqual({
      total: 3, complete: true, newLast7Days: 1, newLast30Days: 2, signedInLast7Days: 1, signedInLast30Days: 2, emailUnconfirmed: 1,
    });
    expect(signInMethods({ app_metadata: { providers: ["email", "google", "email", "<script>"] } })).toEqual(["email", "google"]);
    expect(isBanned({ banned_until: "2027-01-01T00:00:00Z" }, NOW)).toBe(true);
    expect(isBanned({ banned_until: "2026-01-01T00:00:00Z" }, NOW)).toBe(false);
    // A switch that was never stored takes the app's default, so support sees what the app applies.
    expect(effectiveModules({ nutrition_module_enabled: false, food_logging_enabled: null, fasting_enabled: true, notifications_enabled: null })).toEqual([
      { label: "Nutrition", enabled: false },
      { label: "Food logging", enabled: false },
      { label: "Hydration", enabled: false },
      { label: "Fasting", enabled: true },
      { label: "Social", enabled: true },
      { label: "Notifications", enabled: true },
    ]);
    expect(deletionState([{ status: "failed" }, { status: "completed" }])).toBe("failed");
    expect(deletionState([])).toBe("none");
    expect(lastActivity([{ label: "a", count: 1, latest: "2026-11-01T00:00:00Z" }, { label: "b", count: 0, latest: null }, { label: "c", count: 2, latest: "2026-11-09T00:00:00Z" }])).toBe("2026-11-09T00:00:00Z");
  });
});

describe("account search", () => {
  it("matches emails without storing what was typed", async () => {
    const result = await searchAccounts(parseAccountQuery("ADA@example"));
    expect(result.accounts).toMatchObject([{ id: ADA, email: "ada@example.test", displayName: "Ada L.", username: "ada_runs", emailConfirmed: true }]);
    expect(state.reads).toEqual([{ action: "search_accounts", targetTable: "auth.users", targetId: "search", payload: { search_kind: "email", results: 1 } }]);
    expect(JSON.stringify(state.reads)).not.toContain("example");
  });

  it("searches every account by email in the database once the backend offers it", async () => {
    state.rpc.admin_find_accounts_by_email = { items: [{ id: BO, email: "bo@example.test", created_at: "2026-11-01T00:00:00Z" }] };
    const result = await searchAccounts(parseAccountQuery("bo@exam"));
    expect(state.rpcCalls).toContainEqual(["admin_find_accounts_by_email", { p_fragment: "bo@exam" }]);
    expect(result.accounts.map((account) => account.id)).toEqual([BO]);
    expect(result.partial).toBe(false);
    // Too short for the database search: the newest accounts are read instead.
    state.rpcCalls = [];
    await searchAccounts(parseAccountQuery("b@"));
    expect(state.rpcCalls.some(([name]) => name === "admin_find_accounts_by_email")).toBe(false);
  });

  it("matches names and usernames, with wildcards taken literally", async () => {
    expect((await searchAccounts(parseAccountQuery("ada_r"))).accounts.map((account) => account.id)).toEqual([ADA]);
    // "%" is searched for as a character, so it finds only the name that contains it.
    expect((await searchAccounts(parseAccountQuery("100%"))).accounts.map((account) => account.id)).toEqual([BO]);
    expect(state.filters).toContainEqual(["user_profiles", "display_name", "%100\\%%"]);
  });

  it("opens one account by ID and lists the newest when nothing is typed", async () => {
    expect((await searchAccounts(parseAccountQuery(BO))).accounts.map((account) => account.id)).toEqual([BO]);
    const latest = await searchAccounts(parseAccountQuery(""));
    expect(latest.accounts).toHaveLength(2);
    expect(latest.counts).toMatchObject({ total: 2, complete: true, newLast7Days: 1, signedInLast7Days: 1, emailUnconfirmed: 1 });
    expect((await searchAccounts(parseAccountQuery("x"))).accounts).toEqual([]);
  });

  it("shows nothing when the lookup cannot be written to the audit log", async () => {
    state.auditFails = true;
    await expect(searchAccounts(parseAccountQuery("ada@"))).rejects.toThrow("could not be recorded");
    await expect(loadAccount(ADA)).rejects.toThrow("could not be recorded");
  });
});

describe("account page", () => {
  it("shows state and volume, records the view, and never shows what was logged", async () => {
    const account = await loadAccount(ADA);
    expect(state.reads[0]).toEqual({ action: "view_account", targetTable: "auth.users", targetId: ADA });
    expect(account).toMatchObject({ exists: true, emailProven: true, unavailable: [], signInMethods: ["email"], banned: false, moderation: null });
    expect(account.activity.find((line) => line.label === "Workouts logged")).toMatchObject({ count: 2 });
    expect(account.modules).toContainEqual({ label: "Food logging", enabled: false });
    // Every per-account read is limited to this account.
    for (const table of ["workouts", "food_logs", "user_settings", "account_deletion_requests"]) {
      expect(state.filters).toContainEqual([table, "user_id", ADA]);
    }

    render(await AdminAccountPage({ params: Promise.resolve({ id: ADA }) }));
    expect(screen.getByRole("heading", { level: 1, name: "ada@example.test" })).toBeInTheDocument();
    expect(screen.getByText("Food logging: off")).toBeInTheDocument();
    const workouts = screen.getByRole("rowheader", { name: "Workouts logged" }).closest("tr") as HTMLElement;
    expect(within(workouts).getByText("2")).toBeInTheDocument();
    expect(screen.getByText(/social features have never been suspended/)).toBeInTheDocument();
    expect(screen.getByText("This person has not asked for their account to be deleted.")).toBeInTheDocument();
    // Actions that fit this account are offered; the others say why not.
    expect(screen.getByText("Send reset email…")).toBeInTheDocument();
    expect(screen.getByText("Suspend social features…")).toBeInTheDocument();
    expect(screen.getByText("Not available: The email is already confirmed.")).toBeInTheDocument();
    expect(screen.getByText("Not available: Social features are not suspended.")).toBeInTheDocument();
    expect(screen.getByText(/There is no failed deletion to retry/)).toBeInTheDocument();
    expect(screen.queryByText("Finish the deletion…")).not.toBeInTheDocument();
    expect(screen.getByText(/no way here to change an email address, set a password, sign in as the person, or start a deletion/)).toBeInTheDocument();
  });

  it("says a part is unavailable when its read fails, instead of saying there is nothing", async () => {
    state.tables.social_account_moderation = new Error("boom");
    state.tables.food_logs = new Error("boom");
    const account = await loadAccount(ADA);
    expect(account.unavailable).toEqual(["moderation"]);
    expect(account.activity.find((line) => line.label === "Food entries")).toMatchObject({ count: null });
    render(await AdminAccountPage({ params: Promise.resolve({ id: ADA }) }));
    expect(screen.getByText("Could not be counted")).toBeInTheDocument();
    expect(screen.queryByText(/never been suspended/)).not.toBeInTheDocument();
  });

  it("flags a suspended account and a failed deletion", async () => {
    state.tables.social_account_moderation = [{ user_id: ADA, is_suspended: true, suspension_reason: "Spam reports", suspended_at: daysAgo(1) }];
    state.tables.account_deletion_requests = [{ id: "d2", user_id: ADA, status: "failed", requested_via: "app", created_at: daysAgo(1), completed_at: null, attempt_count: 2, failure_reason: "storage_cleanup" }];
    render(await AdminAccountPage({ params: Promise.resolve({ id: ADA }) }));
    expect(screen.getByText("Social features suspended")).toBeInTheDocument();
    expect(screen.getByText("Deletion failed")).toBeInTheDocument();
    expect(screen.getByText("Reason recorded: storage_cleanup")).toBeInTheDocument();
    // With a failed deletion the only thing offered is finishing it, behind a typed word.
    expect(screen.getByText("Finish the deletion…")).toBeInTheDocument();
    expect(screen.getByLabelText("Type DELETE to confirm. This cannot be undone.")).toBeRequired();
    expect(screen.queryByText("Send reset email…")).not.toBeInTheDocument();
    expect(screen.getAllByText("Not available: A deletion is under way for this account.").length).toBe(5);
    expect(screen.getByText(/2 attempts/)).toBeInTheDocument();
  });

  it("shows a deleted account's deletion record, and nothing for an ID that never existed", async () => {
    render(await AdminAccountPage({ params: Promise.resolve({ id: GONE }) }));
    expect(screen.getByRole("heading", { level: 1, name: "Deleted account" })).toBeInTheDocument();
    expect(screen.getByText("Account no longer exists")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();

    await expect(AdminAccountPage({ params: Promise.resolve({ id: "44444444-4444-4444-8444-444444444444" }) })).rejects.toThrow("NOT_FOUND");
    // A malformed ID is refused before anything is read or recorded.
    state.reads = [];
    await expect(AdminAccountPage({ params: Promise.resolve({ id: "../etc" }) })).rejects.toThrow("NOT_FOUND");
    expect(state.reads).toEqual([]);
  });
});

describe("accounts list page", () => {
  it("lists the newest accounts with their numbers", async () => {
    render(await AdminAccountsPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("heading", { name: "Newest accounts" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Email, name, username or account ID" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open ada@example.test" })).toHaveAttribute("href", `/ops/accounts/${ADA}`);
    expect(screen.getByText("Not confirmed")).toBeInTheDocument();
    expect(screen.getByText("1 without a confirmed email")).toBeInTheDocument();
    expect(screen.getByText("Never")).toBeInTheDocument();
  });

  it("explains an empty result and a search that is too short", async () => {
    const { unmount } = render(await AdminAccountsPage({ searchParams: Promise.resolve({ q: "nobody@nowhere" }) }));
    expect(screen.getByText(/No account matches/)).toBeInTheDocument();
    unmount();
    render(await AdminAccountsPage({ searchParams: Promise.resolve({ q: "a" }) }));
    expect(screen.getByRole("heading", { name: "Type at least 2 characters" })).toBeInTheDocument();
  });
});
