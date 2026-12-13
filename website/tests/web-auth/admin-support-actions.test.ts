import { beforeEach, describe, expect, it, vi } from "vitest";

const ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ADA = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  user: null as null | { email: string | null; email_confirmed_at: string | null },
  deletion: null as null | { id: string; status: string; created_at: string; updated_at?: string; result_summary?: Record<string, unknown> },
  suspended: false as boolean | null,
  moderationFails: false,
  emails: [] as Array<{ kind: string; email: string; options: unknown }>,
  emailFails: false,
  rpcs: [] as Array<{ name: string; args: Record<string, unknown> }>,
  mutations: [] as Array<{ action: string; targetTable: string; outcome: unknown }>,
  intents: [] as unknown[],
  rateAllowed: true,
  isAdmin: true,
  deleteResult: { status: "completed", deleted: true, deletion_verified: true } as Record<string, unknown>,
  deleteCalls: [] as Array<Record<string, unknown>>,
  reconcileCalls: [] as Array<Record<string, unknown>>,
  revokeAnswer: { data: { revoked_sessions: 2 }, error: null } as { data: unknown; error: unknown },
  aiList: { data: { items: [] }, error: null } as { data: unknown; error: unknown },
  droppedFamilies: [] as Array<{ owner: string; ids: readonly string[] }>,
  storeConfigured: true,
}));

function fakeSupabase() {
  return {
    auth: {
      admin: {
        getUserById: async () => (state.user ? { data: { user: state.user }, error: null } : { data: { user: null }, error: { status: 404 } }),
      },
      resetPasswordForEmail: async (email: string, options: unknown) => {
        state.emails.push({ kind: "reset", email, options });
        return { error: state.emailFails ? { message: "PRIVATE smtp" } : null };
      },
      resend: async (input: { email: string; options: unknown }) => {
        state.emails.push({ kind: "confirmation", email: input.email, options: input.options });
        return { error: state.emailFails ? { message: "PRIVATE smtp" } : null };
      },
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.rpcs.push({ name, args });
      if (name === "suspend_social_account") state.suspended = true;
      if (name === "lift_social_suspension") state.suspended = false;
      if (name === "admin_revoke_account_sessions") return state.revokeAnswer;
      if (name === "admin_account_ai_connections") return state.aiList;
      return { data: {}, error: null };
    },
    from(table: string) {
      const query: Record<string, any> = {};
      for (const method of ["select", "eq", "order"]) query[method] = () => query;
      query.limit = async () => ({ data: table === "account_deletion_requests" && state.deletion ? [state.deletion] : [], error: null });
      query.maybeSingle = async () =>
        state.moderationFails ? { data: null, error: { message: "boom" } } : { data: state.suspended === null ? null : { is_suspended: state.suspended }, error: null };
      return query;
    },
  };
}

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({
  requireAdminAction: vi.fn(async () => {
    if (!state.isAdmin) throw new Error("Forbidden");
    return { id: ADMIN };
  }),
}));
vi.mock("@/lib/admin/client", () => ({ createGuardedAdminClient: vi.fn(async () => fakeSupabase()) }));
vi.mock("@/lib/security/rate-limit", () => ({
  RATE_LIMITS: { adminSupport: { name: "admin-support", limit: 10, windowSeconds: 60 } },
  checkRateLimit: vi.fn(async () => (state.rateAllowed ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: 42 })),
}));
vi.mock("@/lib/admin/mutate", () => ({
  // Like the real helper: run the callback, hide its error behind an audit reference.
  runAdminMutation: vi.fn(async (options: { action: string; targetTable: string; intent?: unknown; mutate: (input: { supabase: unknown; adminUserId: string }) => Promise<unknown> }) => {
    // The real helper writes this before running the callback.
    state.intents.push(options.intent);
    try {
      const outcome = await options.mutate({ supabase: fakeSupabase(), adminUserId: ADMIN });
      state.mutations.push({ action: options.action, targetTable: options.targetTable, outcome });
    } catch {
      throw new Error("Admin operation failed or its outcome is uncertain. Reconcile audit reference ref-1 before retrying.");
    }
  }),
}));
vi.mock("@/lib/connect-ai/runtime", () => ({ getRuntime: () => (state.storeConfigured ? { store: {} } : null) }));
vi.mock("@/lib/connect-ai/oauth-server", () => ({
  revokeOwnerGrantFamilies: vi.fn(async (_store: unknown, owner: string, ids: readonly string[]) => {
    state.droppedFamilies.push({ owner, ids });
    return ids.length;
  }),
}));
vi.mock("@/lib/account-deletion/delete-account", () => ({
  deleteSakerAccount: vi.fn(async (input: Record<string, unknown>) => {
    state.deleteCalls.push(input);
    return state.deleteResult;
  }),
  reconcileDeletedAccountReceipt: vi.fn(async (input: Record<string, unknown>) => {
    state.reconcileCalls.push(input);
    return state.deleteResult;
  }),
}));

import { runSupportAction } from "@/app/ops/accounts/[id]/actions";
import { deletionFailedStage, deletionIsRetryable, deletionRemovalStarted, deletionVerified, parseReason, supportAvailability, type SupportState } from "@/lib/admin/support-rules";

const NOW = new Date("2026-11-14T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const REASON = "Asked by email, ticket 1042";

function submit(fields: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries({ account_id: ADA, reason: REASON, ...fields })) form.set(key, value);
  return runSupportAction({ ok: false, message: "" }, form);
}

beforeEach(() => {
  state.user = { email: "ada@example.test", email_confirmed_at: "2026-10-01T00:00:00Z" };
  state.deletion = null;
  state.suspended = null;
  state.moderationFails = false;
  state.emails = [];
  state.emailFails = false;
  state.rpcs = [];
  state.mutations = [];
  state.intents = [];
  state.rateAllowed = true;
  state.isAdmin = true;
  state.deleteResult = { status: "completed", deleted: true, deletion_verified: true };
  state.deleteCalls = [];
  state.reconcileCalls = [];
  state.revokeAnswer = { data: { revoked_sessions: 2 }, error: null };
  state.aiList = { data: { items: [] }, error: null };
  state.droppedFamilies = [];
  state.storeConfigured = true;
});

describe("support action rules", () => {
  const base: SupportState = { exists: true, isSelf: false, hasEmail: true, emailConfirmed: true, deletion: null, suspended: false };

  it("never offers sign-out-everywhere on the admin's own account", () => {
    expect(supportAvailability(base, NOW).revoke_sessions.allowed).toBe(true);
    expect(supportAvailability({ ...base, isSelf: true }, NOW).revoke_sessions).toEqual({
      allowed: false,
      why: "This is your own account. Sign out from your own devices instead.",
    });
  });

  it("needs a real reason", () => {
    expect(parseReason("  Asked   by email \n today ")).toBe("Asked by email today");
    expect(parseReason("too short")).toBeNull();
    expect(parseReason("x".repeat(501))).toBeNull();
    expect(parseReason(undefined)).toBeNull();
  });

  it("offers each action only when the account's state calls for it", () => {
    const normal = supportAvailability(base, NOW);
    expect(normal.send_password_reset.allowed).toBe(true);
    expect(normal.resend_confirmation).toEqual({ allowed: false, why: "The email is already confirmed." });
    expect(normal.suspend_social.allowed).toBe(true);
    expect(normal.restore_social.allowed).toBe(false);
    // A deletion is only ever finished, never started, from here.
    expect(normal.retry_deletion.allowed).toBe(false);
    expect(normal.retry_deletion.why).toMatch(/only ever started by the person/);

    expect(supportAvailability({ ...base, emailConfirmed: false }, NOW).resend_confirmation.allowed).toBe(true);
    expect(supportAvailability({ ...base, suspended: true }, NOW)).toMatchObject({ suspend_social: { allowed: false }, restore_social: { allowed: true } });
  });

  it("stops other actions while a deletion is under way, and lets a failed or stuck one be finished", () => {
    const failed = supportAvailability({ ...base, deletion: { status: "failed", lastTouchedAt: "2026-11-14T11:30:00Z", removalStarted: true } }, NOW);
    expect(failed.retry_deletion.allowed).toBe(true);
    expect(failed.send_password_reset).toEqual({ allowed: false, why: "A deletion is under way for this account." });
    expect(failed.suspend_social.allowed).toBe(false);
    // Restoring social features is a change too, so it waits like the rest.
    expect(supportAvailability({ ...base, suspended: true, deletion: { status: "in_progress", lastTouchedAt: "2026-11-14T11:55:00Z" } }, NOW).restore_social).toEqual({
      allowed: false,
      why: "A deletion is under way for this account.",
    });

    expect(deletionIsRetryable({ status: "in_progress", lastTouchedAt: "2026-11-14T11:30:00Z", removalStarted: true }, NOW)).toBe(false);
    expect(deletionIsRetryable({ status: "in_progress", lastTouchedAt: "2026-11-14T10:00:00Z", removalStarted: true }, NOW)).toBe(true);
    expect(deletionIsRetryable({ status: "completed", lastTouchedAt: "2026-11-01T10:00:00Z", removalStarted: true }, NOW)).toBe(false);
  });

  it("finishes a deletion only once its data removal started, and otherwise gives the account back (OP-AU-03)", () => {
    // Mirrors private.saker_deletion_removal_started.
    expect(deletionRemovalStarted("failed", { failed_stage: "delete_billing_customer" })).toBe(false);
    expect(deletionRemovalStarted("failed", { failed_stage: "retire_ai_connections" })).toBe(false);
    expect(deletionRemovalStarted("failed", { failed_stage: "storage" })).toBe(true);
    expect(deletionRemovalStarted("failed", null)).toBe(true);
    expect(deletionRemovalStarted("failed", { failed_stage: "begin_request", data_removal_ever_started: true })).toBe(true);
    expect(deletionRemovalStarted("in_progress", { data_removal_started: true })).toBe(true);
    expect(deletionRemovalStarted("in_progress", { storage: {} })).toBe(true);
    expect(deletionRemovalStarted("in_progress", {})).toBe(false);
    expect(deletionFailedStage({ failed_stage: "delete_billing_customer" })).toBe("delete_billing_customer");

    // Failed 200 days ago at billing, before anything was removed: the account still works.
    const early = { status: "failed", lastTouchedAt: "2026-04-28T12:00:00Z", removalStarted: false, failedStage: "delete_billing_customer" };
    expect(deletionIsRetryable(early, NOW)).toBe(false);
    const rules = supportAvailability({ ...base, deletion: early }, NOW);
    expect(rules.retry_deletion.allowed).toBe(false);
    expect(rules.retry_deletion.why).toMatch(/failed before any data was removed \(it stopped at "delete_billing_customer"\)/);
    // The normal support actions come back for that live account.
    for (const action of ["send_password_reset", "revoke_sessions", "suspend_social"] as const) {
      expect(rules[action].allowed, action).toBe(true);
    }

    // Stalled before removal: no admin finish, and the account is not locked forever.
    const stalled = { status: "in_progress", lastTouchedAt: "2026-11-14T10:00:00Z", removalStarted: false };
    expect(deletionIsRetryable(stalled, NOW)).toBe(false);
    expect(supportAvailability({ ...base, deletion: stalled }, NOW).revoke_sessions.allowed).toBe(true);
    expect(supportAvailability({ ...base, deletion: stalled }, NOW).retry_deletion.why).toMatch(/stopped before any data was removed/);
    // A live run before removal still holds everything else back.
    expect(supportAvailability({ ...base, deletion: { ...stalled, lastTouchedAt: "2026-11-14T11:55:00Z" } }, NOW).revoke_sessions.allowed).toBe(false);

    // Removal started: locked, and finishing is allowed.
    const late = { status: "failed", lastTouchedAt: "2026-04-28T12:00:00Z", removalStarted: true, failedStage: "storage" };
    expect(deletionIsRetryable(late, NOW)).toBe(true);
    expect(supportAvailability({ ...base, deletion: late }, NOW).send_password_reset.allowed).toBe(false);
  });

  it("never guesses when state could not be read, and never deletes the admin's own account", () => {
    const unknown = supportAvailability({ ...base, deletion: undefined, suspended: undefined }, NOW);
    expect(unknown.retry_deletion.allowed).toBe(false);
    expect(unknown.suspend_social.allowed).toBe(false);
    expect(unknown.restore_social.allowed).toBe(false);
    // If deletion requests cannot be read, a deletion might be under way: nothing is sent either.
    const unreadable = supportAvailability({ ...base, emailConfirmed: false, suspended: true, deletion: undefined }, NOW);
    for (const action of ["send_password_reset", "resend_confirmation", "suspend_social", "restore_social", "retry_deletion"] as const) {
      expect(unreadable[action].allowed, action).toBe(false);
    }
    expect(unreadable.send_password_reset.why).toMatch(/not known whether a deletion is under way/);
    expect(supportAvailability({ ...base, isSelf: true, deletion: { status: "failed", lastTouchedAt: "2026-11-14T11:00:00Z" } }, NOW).retry_deletion.allowed).toBe(false);
    expect(supportAvailability({ ...base, exists: false, deletion: { status: "completed", lastTouchedAt: "2026-11-01T00:00:00Z" } }, NOW).send_password_reset.allowed).toBe(false);
  });

  it("counts a deletion as done only when it is verified", () => {
    expect(deletionVerified({ status: "completed", deleted: true, deletion_verified: true })).toBe(true);
    expect(deletionVerified({ status: "deleted_receipt_pending", deleted: true, deletion_verified: true })).toBe(true);
    expect(deletionVerified({ status: "verification_pending", error: "deletion_verification_pending", deletion_verified: false })).toBe(false);
    expect(deletionVerified({ status: "in_progress", error: "deletion_in_progress" })).toBe(false);
    expect(deletionVerified(null)).toBe(false);
  });
});

describe("support actions", () => {
  it("sends the reset email to the address on the account and records the reason", async () => {
    expect(await submit({ action: "send_password_reset" })).toEqual({ ok: true, message: "A password-reset email was sent to the address on this account." });
    expect(state.emails).toEqual([{ kind: "reset", email: "ada@example.test", options: { redirectTo: "https://app.saker.fit/auth/reset-password" } }]);
    expect(state.mutations).toEqual([
      { action: "support_send_password_reset", targetTable: "auth.users", outcome: { result: true, targetId: ADA, payload: { support_action: "send_password_reset", reason: REASON } } },
    ]);
  });

  it("resends a confirmation only to an unconfirmed account", async () => {
    expect((await submit({ action: "resend_confirmation" })).message).toBe("The email is already confirmed.");
    expect(state.emails).toEqual([]);
    state.user = { email: "ada@example.test", email_confirmed_at: null };
    expect((await submit({ action: "resend_confirmation" })).ok).toBe(true);
    expect(state.emails).toMatchObject([{ kind: "confirmation", email: "ada@example.test" }]);
  });

  it("refuses without a reason, for a bad request, and when the limit is hit, before anything is recorded", async () => {
    expect((await submit({ action: "send_password_reset", reason: "short" })).message).toMatch(/Say why/);
    expect((await submit({ action: "set_password" })).message).toMatch(/not understood/);
    expect((await submit({ action: "send_password_reset", account_id: "not-an-id" })).message).toMatch(/not understood/);
    state.rateAllowed = false;
    expect((await submit({ action: "send_password_reset" })).message).toBe("Too many support actions in a short time. Wait 42 seconds and try again.");
    state.rateAllowed = true;
    state.isAdmin = false;
    expect((await submit({ action: "send_password_reset" })).ok).toBe(false);
    expect(state.emails).toEqual([]);
    expect(state.mutations).toEqual([]);
  });

  it("suspends and restores social features with the admin as the actor", async () => {
    expect((await submit({ action: "suspend_social" })).message).toBe("Choose what the suspension is for.");
    expect((await submit({ action: "suspend_social", category: "spam" })).ok).toBe(true);
    expect(state.rpcs[0]).toEqual({
      name: "suspend_social_account",
      args: { p_target_user_id: ADA, p_actor_user_id: ADMIN, p_reviewer_note: REASON, p_suspension_reason: "spam", p_action_source: "admin", p_report_id: null },
    });
    // Already suspended: a second suspension is refused, a restore is allowed and verified.
    expect((await submit({ action: "suspend_social", category: "spam" })).message).toBe("Social features are already suspended.");
    expect(await submit({ action: "restore_social" })).toEqual({ ok: true, message: "Social features are restored for this account." });
    expect(state.rpcs[1]).toEqual({ name: "lift_social_suspension", args: { p_target_user_id: ADA, p_actor_user_id: ADMIN, p_reviewer_note: REASON, p_report_id: null } });
  });

  it("signs an account out everywhere, never the admin's own, and does not overpromise", async () => {
    expect(await submit({ action: "revoke_sessions" })).toEqual({
      ok: true,
      message: "Every sign-in for this account was ended and its connected AI assistants were disconnected. The next request from any device or assistant is refused.",
    });
    expect(state.rpcs.at(-2)).toEqual({ name: "admin_revoke_account_sessions", args: { p_user: ADA } });
    expect(state.mutations.at(-1)).toMatchObject({ action: "support_revoke_sessions", outcome: { payload: { revoked_sessions: "2" } } });

    // An answer without a count is not taken as done.
    state.revokeAnswer = { data: {}, error: null };
    expect((await submit({ action: "revoke_sessions" })).message).toMatch(/Reconcile audit reference/);

    state.deletion = { id: "d1", status: "failed", created_at: minutesAgo(90) };
    expect((await submit({ action: "revoke_sessions" })).message).toBe("A deletion is under way for this account.");
  });

  it("also disconnects the account's AI assistants, and says so only when confirmed (OPC-01)", async () => {
    const C1 = "c1c1c1c1-0000-4000-8000-000000000001";
    const C2 = "c2c2c2c2-0000-4000-8000-000000000002";
    state.aiList = { data: { items: [
      { id: C1, permissions: [], created_at: "2026-11-01T00:00:00Z", revoked_at: "2026-12-06T00:00:00Z" },
      { id: C2, permissions: [], created_at: "2026-10-01T00:00:00Z", revoked_at: "2026-11-02T00:00:00Z" },
    ] }, error: null };
    expect((await submit({ action: "revoke_sessions" })).ok).toBe(true);
    expect(state.rpcs.map((call) => call.name)).toEqual(["admin_revoke_account_sessions", "admin_account_ai_connections"]);
    expect(state.droppedFamilies).toEqual([{ owner: ADA, ids: [C1, C2] }]);
    expect(state.mutations.at(-1)).toMatchObject({
      outcome: { payload: { revoked_sessions: "2", ai_connections_revoked: "confirmed", ai_grant_families_ended: "2" } },
    });

    // A database that did not revoke a connection (round-6 migration not applied) is not reported as done.
    state.aiList = { data: { items: [{ id: C1, permissions: [], created_at: "2026-11-01T00:00:00Z", revoked_at: null }] }, error: null };
    const partial = await submit({ action: "revoke_sessions" });
    expect(partial.ok).toBe(false);
    expect(partial.message).toMatch(/Every sign-in for this account was ended, but not every connected AI assistant/);
    // The token family is still dropped, so the assistant's tokens stop working.
    expect(state.droppedFamilies.at(-1)).toEqual({ owner: ADA, ids: [C1] });

    // The list cannot be read: nothing is claimed about AI.
    state.aiList = { data: null, error: { message: "boom" } };
    expect((await submit({ action: "revoke_sessions" })).ok).toBe(false);
  });

  it("finishes a failed deletion only with the typed word, and never starts one", async () => {
    // No deletion request: nothing to finish.
    expect((await submit({ action: "retry_deletion", confirm: "DELETE" })).message).toMatch(/no failed deletion to retry/);
    state.deletion = { id: "req-1", status: "failed", created_at: minutesAgo(30) };
    expect((await submit({ action: "retry_deletion" })).message).toMatch(/Type DELETE to confirm/);
    expect((await submit({ action: "retry_deletion", confirm: "delete" })).message).toMatch(/Type DELETE to confirm/);
    expect(state.deleteCalls).toEqual([]);

    expect((await submit({ action: "retry_deletion", confirm: "DELETE" })).ok).toBe(true);
    expect(state.deleteCalls).toHaveLength(1);
    expect(state.deleteCalls[0]).toMatchObject({ userId: ADA, requestMetadata: { retried_by_admin_user_id: ADMIN } });
  });

  it("refuses to finish a deletion that failed before removing anything, reading the stage from the server (OP-AU-03)", async () => {
    state.deletion = { id: "req-9", status: "failed", created_at: minutesAgo(300_000), result_summary: { failed_stage: "delete_billing_customer" } };
    const result = await submit({ action: "retry_deletion", confirm: "DELETE" });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/failed before any data was removed/);
    expect(state.deleteCalls).toEqual([]);
    // The account can be signed out everywhere again.
    expect((await submit({ action: "revoke_sessions" })).ok).toBe(true);
  });

  it("does not call a deletion stuck when a retry touched it recently, however long ago it was asked for", async () => {
    state.deletion = { id: "req-3", status: "in_progress", created_at: minutesAgo(3000), updated_at: minutesAgo(5), result_summary: { data_removal_started: true } };
    expect((await submit({ action: "retry_deletion", confirm: "DELETE" })).message).toBe("A deletion is running. It can be retried if an hour passes without progress.");
    state.deletion = { id: "req-3", status: "in_progress", created_at: minutesAgo(3000), updated_at: minutesAgo(90), result_summary: { data_removal_started: true } };
    expect((await submit({ action: "retry_deletion", confirm: "DELETE" })).ok).toBe(true);
    expect(state.deleteCalls).toHaveLength(1);
  });

  it("verifies the stored checkpoint when the sign-in is already gone, and reports an unverified deletion as a failure", async () => {
    state.user = null;
    state.deletion = { id: "req-2", status: "in_progress", created_at: minutesAgo(600), result_summary: { data_removal_started: true } };
    expect((await submit({ action: "retry_deletion", confirm: "DELETE" })).ok).toBe(true);
    expect(state.reconcileCalls).toMatchObject([{ userId: ADA, requestId: "req-2" }]);
    expect(state.deleteCalls).toEqual([]);

    state.deleteResult = { status: "verification_pending", error: "deletion_verification_pending", deletion_verified: false };
    const result = await submit({ action: "retry_deletion", confirm: "DELETE" });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Reconcile audit reference ref-1/);
  });

  it("reports a failed email without leaking the provider's error, and does nothing when state cannot be read", async () => {
    state.emailFails = true;
    const result = await submit({ action: "send_password_reset" });
    expect(result).toEqual({ ok: false, message: "Admin operation failed or its outcome is uncertain. Reconcile audit reference ref-1 before retrying." });
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    // The account and the reason were handed over before the email was attempted, so the failed entry still has them.
    expect(state.intents).toEqual([{ targetId: ADA, payload: { support_action: "send_password_reset", reason: REASON } }]);
    expect(state.mutations).toEqual([]);

    state.emailFails = false;
    state.moderationFails = true;
    expect((await submit({ action: "suspend_social", category: "spam" })).message).toBe("Moderation status could not be read.");
    expect(state.rpcs).toEqual([]);
  });
});
