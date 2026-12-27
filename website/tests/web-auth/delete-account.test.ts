import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimitMemory } from "@/lib/security/rate-limit";
import { render, screen } from "@testing-library/react";
import AccountDeletion from "@/site-pages/AccountDeletion";
import { createElement } from "react";

vi.mock("server-only", () => ({}));

const createSupabaseAdminClient = vi.fn();
const createSupabaseServerClient = vi.fn();
const deleteSakerAccount = vi.fn();
const redirect = vi.fn((path: string) => {
  const error = new Error("NEXT_REDIRECT");
  (error as Error & { digest: string }).digest = `NEXT_REDIRECT;replace;${path};false`;
  throw error;
});
const cookieStore = {
  delete: vi.fn(),
  set: vi.fn(),
};

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient,
}));

vi.mock("@/lib/account-deletion/delete-account", async () => {
  const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>(
    "@/lib/account-deletion/delete-account",
  );

  return {
    ...actual,
    deleteSakerAccount,
  };
});

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => cookieStore),
  headers: vi.fn(async () => new Headers({
    "user-agent": "vitest",
    "x-forwarded-for": "203.0.113.10, 10.0.0.1",
  })),
}));

vi.mock("next/navigation", () => ({
  redirect,
}));

function validDeletionForm() {
  const formData = new FormData();
  formData.set("acknowledge", "on");
  formData.set("confirmation", "DELETE");
  formData.set("password", "correct password for test");
  return formData;
}

function actionState() {
  return { ok: false, message: "" };
}

const OPAQUE_ID = "rc_" + "0123456789abcdef".repeat(2);

function createMockAdminClient({
  databaseError = null,
  missingPostBucket = false,
}: {
  databaseError?: { message: string } | null;
  missingPostBucket?: boolean;
} = {}) {
  const receiptRow: Record<string, any> = { id: "request-1", user_id: "user-1", status: "in_progress", result_summary: {} };
  const failures = { checkpoint: false, completion: false, completionLostAck: false, removalStart: false, removalStartLostAck: false, readBack: false };
  const removalStartWrites = vi.fn();
  const completionAttempts = vi.fn();
  const rpc = vi.fn(async (fn: string, params: Record<string, unknown>) => {
    if (fn === "begin_account_deletion_request") {
      return {
        data: {
          can_proceed: true,
          request_id: "request-1",
          status: "in_progress",
        },
        error: null,
      };
    }

    if (fn === "delete_account_owned_data") {
      return databaseError
        ? { data: null, error: databaseError }
        : { data: { explicitly_deleted: { user_settings: 1 } }, error: null };
    }

    if (fn === "account_deletion_billing_manifest") {
      return { data: { user_id: params.p_user_id, request_id: params.p_request_id, customer_ids: [params.p_user_id, OPAQUE_ID] }, error: null };
    }

    if (fn === "account_deletion_ai_manifest") {
      return { data: { user_id: params.p_user_id, request_id: params.p_request_id, connection_ids: [], preview_connections: [], next_cursor: null }, error: null };
    }

    if (fn === "complete_account_deletion_request") {
      receiptRow.status = "completed"; receiptRow.result_summary = params.p_result_summary;
      return {
        data: {
          request_id: "request-1",
          status: "completed",
          user_id: params.p_user_id,
        },
        error: null,
      };
    }

    if (fn === "fail_account_deletion_request") {
      return {
        data: {
          request_id: "request-1",
          status: "failed",
          user_id: params.p_user_id,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `unexpected rpc ${fn}` } };
  });

  let avatarRemoved = false;
  const remove = vi.fn(async () => { avatarRemoved = true; return { error: null }; });
  const list = vi.fn(async (prefix: string) => ({ data: [], error: null }));
  const storageFrom = vi.fn((bucket: string) => ({
    list:
      bucket === "post-images" && missingPostBucket
        ? vi.fn(async () => ({ data: null, error: { message: "Bucket not found", statusCode: 404 } }))
        : bucket === "post-images"
          ? vi.fn(async (prefix: string) => ({
              data: prefix === "user-1" && !avatarRemoved ? [{ id: "object-1", name: "avatar.webp" }] : [],
              error: null,
            }))
          : list,
    remove,
  }));
  const deleteUser = vi.fn(async () => ({ error: null }));
  const getUserById = vi.fn(async () => ({ data: { user: null }, error: null }));
  const from = vi.fn(() => {
    let patch: Record<string, unknown> | null = null;
    const filters: [string, unknown][] = [];
    const query = {
      update: (value: Record<string, unknown>) => { patch = value; return query; },
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push([key, value]); return query; },
      in: () => query,
      maybeSingle: async () => {
        if (filters.some(([key, value]) => receiptRow[key] !== value)) return { data: null, error: null };
        if (patch?.status === "completed") completionAttempts();
        if ((patch?.status === "completed" && failures.completion) || (patch && !patch.status && failures.checkpoint && (patch.result_summary as Record<string, unknown>)?.data_deletion_verified === true) || (patch && !patch.status && failures.removalStart && (patch.result_summary as Record<string, unknown>)?.data_deletion_verified !== true)) return { data: null, error: { message: "PRIVATE receipt outage" } };
        if (patch && !patch.status && (patch.result_summary as Record<string, unknown>)?.data_deletion_verified !== true) removalStartWrites(patch.result_summary);
        if (!patch && failures.readBack) return { data: null, error: { message: "PRIVATE read outage" } };
        if (patch) Object.assign(receiptRow, patch);
        if (patch && !patch.status && failures.removalStartLostAck && (patch.result_summary as Record<string, unknown>)?.data_deletion_verified !== true) return { data: null, error: { message: "PRIVATE acknowledgement lost" } };
        if (patch?.status === "completed" && failures.completionLostAck) throw new Error("PRIVATE acknowledgement lost");
        return { data: { ...receiptRow }, error: null };
      },
    };
    return query;
  });

  return {
    client: {
      auth: {
        admin: {
          deleteUser,
          getUserById,
        },
      },
      from,
      rpc,
      storage: {
        from: storageFrom,
      },
    },
    deleteUser,
    from,
    getUserById,
    list,
    remove,
    rpc,
    storageFrom,
    receiptRow, failures, completionAttempts, removalStartWrites,
  };
}

describe("deleteSakerAccount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deletes storage, database rows, and the auth user through the admin client", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, deleteUser, getUserById, remove, rpc, storageFrom, receiptRow, completionAttempts } = createMockAdminClient();
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >(
      "@/lib/account-deletion/delete-account"
    );

    const result = await actualDeleteSakerAccount({
      client: client as never,
      requestMetadata: { surface: "website" },
      userId: "user-1",
    });

    expect(result.status).toBe("completed");
    expect(storageFrom).toHaveBeenCalledWith("post-images");
    // The same four buckets the app's delete-account Edge Function clears.
    const { ACCOUNT_STORAGE_BUCKETS } = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>(
      "@/lib/account-deletion/delete-account",
    );
    expect([...ACCOUNT_STORAGE_BUCKETS]).toEqual(["post-images", "private-post-passport-media", "private-food-scan-training", "private-progress-photos"]);
    for (const bucket of ACCOUNT_STORAGE_BUCKETS) expect(storageFrom).toHaveBeenCalledWith(bucket);
    expect(remove).toHaveBeenCalledWith(["user-1/avatar.webp"]);
    expect(rpc).toHaveBeenCalledWith(
      "delete_account_owned_data",
      { p_user_id: "user-1" },
    );
    expect(deleteUser).toHaveBeenCalledWith("user-1");
    expect(getUserById).toHaveBeenCalledWith("user-1");
    expect(completionAttempts).toHaveBeenCalledOnce();
    expect(receiptRow.status).toBe("completed");
    expect(rpc.mock.calls.some(([fn]) => fn === "complete_account_deletion_request")).toBe(false);
    log.mockRestore();
  });

  it("skips missing optional buckets and still deletes the account", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, storageFrom } = createMockAdminClient({ missingPostBucket: true });
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >(
      "@/lib/account-deletion/delete-account"
    );

    await expect(
      actualDeleteSakerAccount({
        client: client as never,
        userId: "user-1",
      }),
    ).resolves.toMatchObject({ status: "completed" });
    expect(storageFrom).toHaveBeenCalledWith("post-images");
    log.mockRestore();
  });

  it("records a failed audit row when database deletion fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client, rpc } = createMockAdminClient({
      databaseError: { message: "database cleanup failed" },
    });
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >(
      "@/lib/account-deletion/delete-account"
    );

    await expect(
      actualDeleteSakerAccount({
        client: client as never,
        userId: "user-1",
      }),
    ).rejects.toThrow("delete_account_owned_data: database cleanup failed");
    expect(rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "delete_database", data_removal_started: true }),
        p_user_id: "user-1",
      }),
    );
    error.mockRestore();
  });

  it("deletes the RevenueCat customer before any Saker data and records the result", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, remove, receiptRow } = createMockAdminClient();
    const billingCustomer = { deleteCustomer: vi.fn(async () => "deleted" as const) };
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer, client: client as never, userId: "user-1" }))
      .resolves.toMatchObject({ status: "completed" });
    expect(billingCustomer.deleteCustomer).toHaveBeenCalledWith("user-1");
    expect(billingCustomer.deleteCustomer).toHaveBeenCalledWith(OPAQUE_ID);
    expect(billingCustomer.deleteCustomer.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
    expect(receiptRow.result_summary).toMatchObject({
      billing_customer: { provider: "revenuecat", result: "deleted", customers: { legacy: "deleted", opaque: "deleted" } },
      data_removal_started: true,
    });
    log.mockRestore();
  });

  it("deletes only the legacy customer while the billing manifest does not exist yet", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, rpc } = createMockAdminClient();
    const original = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (fn, params) => fn === "account_deletion_billing_manifest"
      ? ({ data: null, error: { code: "PGRST202", message: "not found" } } as never) : original(fn, params));
    const billingCustomer = { deleteCustomer: vi.fn(async () => "not_found" as const) };
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");
    await expect(actualDeleteSakerAccount({ billingCustomer, client: client as never, userId: "user-1" }))
      .resolves.toMatchObject({ status: "completed" });
    expect(billingCustomer.deleteCustomer.mock.calls).toEqual([["user-1"]]);
    log.mockRestore();
  });

  it("refuses a billing manifest for another account", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client, rpc, remove } = createMockAdminClient();
    const original = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (fn, params) => fn === "account_deletion_billing_manifest"
      ? ({ data: { user_id: params.p_user_id, request_id: params.p_request_id, customer_ids: ["someone-else"] }, error: null } as never) : original(fn, params));
    const billingCustomer = { deleteCustomer: vi.fn(async () => "deleted" as const) };
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");
    await expect(actualDeleteSakerAccount({ billingCustomer, client: client as never, userId: "user-1" })).rejects.toThrow("billing_manifest_invalid");
    expect(billingCustomer.deleteCustomer).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("reads the AI manifest, then persists data_removal_started before removing anything", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, remove, rpc, removalStartWrites } = createMockAdminClient();
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer: null, client: client as never, userId: "user-1" }))
      .resolves.toMatchObject({ status: "completed" });
    expect(removalStartWrites).toHaveBeenCalledOnce();
    expect(removalStartWrites.mock.calls[0][0]).toMatchObject({ data_removal_started: true });
    const aiCall = rpc.mock.calls.findIndex(([fn]) => fn === "account_deletion_ai_manifest");
    expect(aiCall).toBeGreaterThanOrEqual(0);
    // The manifest is read (changes nothing) before the marker, like the Edge Function.
    expect(rpc.mock.invocationCallOrder[aiCall]).toBeLessThan(removalStartWrites.mock.invocationCallOrder[0]);
    expect(removalStartWrites.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
    log.mockRestore();
  });

  it("removes nothing and retires no AI connection when the removal start cannot be recorded", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    fixture.failures.removalStart = true;
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer: null, client: fixture.client as never, userId: "user-1" }))
      .rejects.toThrow("record_removal_start_failed");
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.rpc.mock.calls.some(([fn]) => fn === "delete_account_owned_data")).toBe(false);
    expect(fixture.rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "record_removal_start", data_removal_started: false }),
      }),
    );
    error.mockRestore();
  });

  it("continues when the removal start landed but its answer was lost", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    fixture.failures.removalStartLostAck = true;
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer: null, client: fixture.client as never, userId: "user-1" }))
      .resolves.toMatchObject({ status: "completed" });
    expect(fixture.removalStartWrites).toHaveBeenCalledOnce();
    expect(fixture.rpc.mock.calls.some(([fn]) => fn === "fail_account_deletion_request")).toBe(false);
    log.mockRestore();
  });

  it("fails as unconfirmed, removing nothing, when neither the write nor the read-back answers", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    fixture.failures.removalStart = true;
    fixture.failures.readBack = true;
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer: null, client: fixture.client as never, userId: "user-1" }))
      .rejects.toThrow("record_removal_start_unconfirmed");
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.rpc.mock.calls.some(([fn]) => fn === "delete_account_owned_data")).toBe(false);
    expect(fixture.rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({ p_failure_reason: "record_removal_start_unconfirmed" }),
    );
    error.mockRestore();
  });

  it("leaves the account usable when the AI manifest cannot be read, before any marker", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    const billingCustomer = { deleteCustomer: vi.fn(async () => "deleted" as const) };
    const original = fixture.rpc.getMockImplementation()!;
    fixture.rpc.mockImplementation(async (fn, params) => fn === "account_deletion_ai_manifest"
      ? ({ data: null, error: { message: "PRIVATE outage" } } as never) : original(fn, params));
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer, client: fixture.client as never, userId: "user-1" }))
      .rejects.toThrow();
    expect(fixture.removalStartWrites).not.toHaveBeenCalled();
    // Checked before billing: the RevenueCat customer of a kept account is untouched.
    expect(billingCustomer.deleteCustomer).not.toHaveBeenCalled();
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "retire_ai_connections", data_removal_started: false }),
      }),
    );
    error.mockRestore();
  });

  it("leaves the account usable when connections exist but the connection store is not configured", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    const billingCustomer = { deleteCustomer: vi.fn(async () => "deleted" as const) };
    const original = fixture.rpc.getMockImplementation()!;
    fixture.rpc.mockImplementation(async (fn, params) => fn === "account_deletion_ai_manifest"
      ? ({ data: { user_id: params.p_user_id, request_id: params.p_request_id, connection_ids: ["11111111-1111-4111-8111-111111111111"], preview_connections: [], next_cursor: null }, error: null } as never)
      : original(fn, params));
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer, client: fixture.client as never, userId: "user-1" }))
      .rejects.toThrow("store not configured");
    expect(fixture.removalStartWrites).not.toHaveBeenCalled();
    // Checked before billing: the RevenueCat customer of a kept account is untouched.
    expect(billingCustomer.deleteCustomer).not.toHaveBeenCalled();
    expect(fixture.remove).not.toHaveBeenCalled();
    expect(fixture.rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "retire_ai_connections", data_removal_started: false }),
      }),
    );
    error.mockRestore();
  });

  it("records not_configured when no RevenueCat key is set", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { client, receiptRow } = createMockAdminClient();
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await actualDeleteSakerAccount({ billingCustomer: null, client: client as never, userId: "user-1" });
    expect(receiptRow.result_summary).toMatchObject({ billing_customer: { provider: "revenuecat", result: "not_configured" } });
    log.mockRestore();
  });

  it("fails before removing anything when RevenueCat fails, and says no data removal started", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client, remove, rpc, deleteUser } = createMockAdminClient();
    const billingCustomer = { deleteCustomer: vi.fn(async () => { throw new Error("revenuecat_delete_failed:http_500"); }) };
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer, client: client as never, userId: "user-1" }))
      .rejects.toThrow("revenuecat_delete_failed:http_500");
    expect(remove).not.toHaveBeenCalled();
    expect(rpc.mock.calls.some(([fn]) => fn === "delete_account_owned_data")).toBe(false);
    // The AI manifest is only read (changes nothing) before billing; no connection was retired
    // and no removal marker was written, so a kept account can still connect an assistant.
    const aiCall = rpc.mock.calls.findIndex(([fn]) => fn === "account_deletion_ai_manifest");
    expect(rpc.mock.invocationCallOrder[aiCall]).toBeLessThan(billingCustomer.deleteCustomer.mock.invocationCallOrder[0]);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "delete_billing_customer", data_removal_started: false }),
      }),
    );
    error.mockRestore();
  });
  it("records the pre-removal begin_request stage when the begin RPC answers without an object", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fixture = createMockAdminClient();
    const original = fixture.rpc.getMockImplementation()!;
    fixture.rpc.mockImplementation(async (fn, params) => fn === "begin_account_deletion_request"
      ? ({ data: null, error: null } as never) : original(fn, params));
    const { deleteSakerAccount: actualDeleteSakerAccount } = await vi.importActual<
      typeof import("@/lib/account-deletion/delete-account")
    >("@/lib/account-deletion/delete-account");

    await expect(actualDeleteSakerAccount({ billingCustomer: null, client: fixture.client as never, userId: "user-1" }))
      .rejects.toMatchObject({ stage: "begin_request" });
    expect(fixture.rpc).toHaveBeenCalledWith(
      "fail_account_deletion_request",
      expect.objectContaining({
        p_result_summary: expect.objectContaining({ failed_stage: "begin_request", data_removal_started: false }),
      }),
    );
    expect(fixture.remove).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("createRevenueCatCustomerDeleter", () => {
  it("calls DELETE /v1/subscribers/{id} with the secret key and maps 404 to not_found", async () => {
    const { createRevenueCatCustomerDeleter, billingCustomerFromEnv } = await vi.importActual<
      typeof import("@/lib/account-deletion/revenuecat")
    >("@/lib/account-deletion/revenuecat");
    const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
    const deleter = createRevenueCatCustomerDeleter("sk_test_key", fetchImpl);
    expect(await deleter.deleteCustomer("user/1")).toBe("not_found");
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.revenuecat.com/v1/subscribers/user%2F1",
      expect.objectContaining({ method: "DELETE", headers: expect.objectContaining({ Authorization: "Bearer sk_test_key" }) }),
    );
    fetchImpl.mockResolvedValueOnce(new Response("PRIVATE body", { status: 500 }));
    await expect(deleter.deleteCustomer("user-1")).rejects.toThrow(/^revenuecat_delete_failed:http_500$/);
    expect(() => createRevenueCatCustomerDeleter("pk_public")).toThrow("secret_key_must_start_with_sk_");
    expect(billingCustomerFromEnv({})).toBeNull();
  });
});

describe("deleteAccountAction", () => {
  beforeEach(() => {
    resetRateLimitMemory();
    vi.clearAllMocks();
    createSupabaseServerClient.mockResolvedValue({
      auth: {
        getUser: vi.fn(async () => ({
          data: {
            user: {
              app_metadata: { provider: "email" },
              email: "athlete@saker.fit",
              id: "user-1",
            },
          },
          error: null,
        })),
        signOut: vi.fn(async () => ({ error: null })),
        signInWithPassword: vi.fn(async () => ({ data: { user: { id: "user-1" } }, error: null })),
      },
      rpc: vi.fn(async (fn: string) => (fn === "is_admin" ? { data: false, error: null } : { data: null, error: null })),
      functions: {
        invoke: vi.fn(),
      },
    });
  });

  it("refuses to delete an account that holds an admin role, before the password check (OPF-02)", async () => {
    const { deleteAccountAction } = await import("@/app/delete-account/actions");
    await deleteAccountAction(actionState(), validDeletionForm()).catch(() => undefined);
    const client = await createSupabaseServerClient.mock.results[0].value;
    deleteSakerAccount.mockClear();
    client.auth.signInWithPassword.mockClear();
    client.rpc.mockImplementation(async (fn: string) => (fn === "is_admin" ? { data: true, error: null } : { data: null, error: null }));
    const refused = await deleteAccountAction(actionState(), validDeletionForm());
    expect(refused).toEqual({ ok: false, message: expect.stringMatching(/admin role, so it cannot be deleted/) });
    expect(client.rpc).toHaveBeenCalledWith("is_admin", { uid: "user-1" });
    expect(client.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(deleteSakerAccount).not.toHaveBeenCalled();

    // The check fails closed.
    client.rpc.mockImplementation(async () => ({ data: null, error: { message: "down" } }));
    expect((await deleteAccountAction(actionState(), validDeletionForm())).message).toMatch(/could not be checked/);
    expect(deleteSakerAccount).not.toHaveBeenCalled();

    // The database guard's code, if it is what stops the run, gets the same clear message.
    client.rpc.mockImplementation(async (fn: string) => (fn === "is_admin" ? { data: false, error: null } : { data: null, error: null }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    deleteSakerAccount.mockRejectedValueOnce(new Error("delete_account_owned_data: admin_account_cannot_be_deleted"));
    expect((await deleteAccountAction(actionState(), validDeletionForm())).message).toMatch(/admin role, so it cannot be deleted/);
    deleteSakerAccount.mockResolvedValueOnce({ status: "failed", error: "admin_account_cannot_be_deleted" });
    expect((await deleteAccountAction(actionState(), validDeletionForm())).message).toMatch(/admin role, so it cannot be deleted/);
  });

  it("uses the server-side deletion helper instead of invoking the Edge Function", async () => {
    deleteSakerAccount.mockResolvedValue({ status: "completed" });
    const { deleteAccountAction } = await import("@/app/delete-account/actions");

    await expect(deleteAccountAction(actionState(), validDeletionForm())).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/account-deletion;false",
    });

    const supabase = await createSupabaseServerClient.mock.results[0].value;
    expect(supabase.functions.invoke).not.toHaveBeenCalled();
    expect(deleteSakerAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        requestMetadata: { surface: "website" },
        userId: "user-1",
      }),
    );
    const metadata = deleteSakerAccount.mock.calls[0][0].requestMetadata;
    expect(metadata).not.toHaveProperty("client_ip");
    expect(metadata).not.toHaveProperty("user_agent");
    expect(cookieStore.set).toHaveBeenCalledWith(
      "delete-account-success",
      "1",
      expect.objectContaining({ path: "/" }),
    );
  });
  it("reconciles a lost completion acknowledgement without repeating any destructive step", async () => {
    const fixture = createMockAdminClient();
    fixture.failures.completionLostAck = true;
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    const result = await actual.deleteSakerAccount({ client: fixture.client as never, userId: "user-1" });
    expect(result).toMatchObject({ status: "completed", deleted: true, deletion_verified: true });
    expect(fixture.deleteUser).toHaveBeenCalledOnce();
    expect(fixture.rpc.mock.calls.filter(([fn]) => fn === "delete_account_owned_data")).toHaveLength(1);
    expect(fixture.rpc.mock.calls.some(([fn]) => fn === "fail_account_deletion_request")).toBe(false);
    expect(fixture.completionAttempts).toHaveBeenCalledOnce();
  });
  it("reports verified deletion with a pending receipt and permits only checkpointed receipt reconciliation", async () => {
    const fixture = createMockAdminClient(); fixture.failures.completion = true;
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    const result = await actual.deleteSakerAccount({ client: fixture.client as never, userId: "user-1" });
    expect(result).toMatchObject({ status: "deleted_receipt_pending", deleted: true, deletion_verified: true, receipt_pending: true });
    expect(fixture.completionAttempts).toHaveBeenCalledTimes(3);
    expect(fixture.receiptRow.status).toBe("in_progress"); expect(fixture.receiptRow.result_summary.data_deletion_verified).toBe(true);
    expect(fixture.rpc.mock.calls.some(([fn]) => fn === "fail_account_deletion_request")).toBe(false);
    fixture.failures.completion = false;
    expect(await actual.reconcileDeletedAccountReceipt({ client: fixture.client as never, userId: "user-1", requestId: "request-1" })).toMatchObject({ status: "completed" });
    expect(fixture.deleteUser).toHaveBeenCalledOnce();
    expect(fixture.rpc.mock.calls.filter(([fn]) => fn === "delete_account_owned_data")).toHaveLength(1);
  });
  it("does not remove authentication before its durable data checkpoint is confirmed", async () => {
    const fixture = createMockAdminClient(); fixture.failures.checkpoint = true;
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    await expect(actual.deleteSakerAccount({ client: fixture.client as never, userId: "user-1" })).rejects.toThrow("checkpoint");
    expect(fixture.deleteUser).not.toHaveBeenCalled();
  });
  it("rejects ambiguous storage absence and a successful remove that leaves owner data", async () => {
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    const gateway = createMockAdminClient();
    gateway.storageFrom.mockReturnValue({ list: vi.fn(async () => ({ data: null, error: { message: "Gateway not found", statusCode: 404 } })), remove: gateway.remove } as never);
    await expect(actual.deleteSakerAccount({ client: gateway.client as never, userId: "user-1" })).rejects.toThrow("storage_list_failed");
    expect(gateway.deleteUser).not.toHaveBeenCalled();
    const remaining = createMockAdminClient();
    remaining.remove.mockImplementation(async () => ({ error: null }));
    await expect(actual.deleteSakerAccount({ client: remaining.client as never, userId: "user-1" })).rejects.toThrow("Storage deletion could not be verified");
    expect(remaining.deleteUser).not.toHaveBeenCalled();
  });
  it("rejects malformed database cleanup and Auth absence acknowledgements", async () => {
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    const database = createMockAdminClient();
    const original = database.rpc.getMockImplementation()!;
    database.rpc.mockImplementation(async (fn, params) => fn === "delete_account_owned_data" ? { data: {}, error: null } as never : original(fn, params));
    await expect(actual.deleteSakerAccount({ client: database.client as never, userId: "user-1" })).rejects.toThrow("invalid_response");
    expect(database.deleteUser).not.toHaveBeenCalled();
    const auth = createMockAdminClient();
    auth.getUserById.mockResolvedValue({ data: {}, error: null } as never);
    expect(await actual.deleteSakerAccount({ client: auth.client as never, userId: "user-1" })).toMatchObject({ status: "verification_pending", deletion_verified: false });
  });
  it("never claims deleted when authentication absence is unverified and refuses cross-owner reconciliation", async () => {
    const fixture = createMockAdminClient();
    fixture.getUserById.mockResolvedValue({ data: { user: null }, error: { message: "Gateway not found" } } as never);
    const actual = await vi.importActual<typeof import("@/lib/account-deletion/delete-account")>("@/lib/account-deletion/delete-account");
    expect(await actual.deleteSakerAccount({ client: fixture.client as never, userId: "user-1" })).toMatchObject({ status: "verification_pending", deletion_verified: false });
    fixture.getUserById.mockClear();
    await expect(actual.reconcileDeletedAccountReceipt({ client: fixture.client as never, userId: "other-owner", requestId: "request-1" })).rejects.toThrow();
    expect(fixture.getUserById).not.toHaveBeenCalled();
  });

  it("refuses deletion without fresh exact-owner password proof", async () => {
    const { deleteAccountAction } = await import("@/app/delete-account/actions");
    const form = validDeletionForm(); form.delete("password");
    expect(await deleteAccountAction(actionState(), form)).toMatchObject({ ok: false });
    expect(deleteSakerAccount).not.toHaveBeenCalled();
    const client = await createSupabaseServerClient.mock.results[0].value;
    client.auth.signInWithPassword.mockResolvedValue({ data: { user: { id: "other-owner" } }, error: null });
    expect(await deleteAccountAction(actionState(), validDeletionForm())).toMatchObject({ ok: false });
    expect(deleteSakerAccount).not.toHaveBeenCalled();
  });

  it("passes the posted Turnstile token with the password re-check", async () => {
    deleteSakerAccount.mockResolvedValue({ status: "completed" });
    const { deleteAccountAction } = await import("@/app/delete-account/actions");
    const form = validDeletionForm();
    form.set("cf-turnstile-response", "delete-token");
    await expect(deleteAccountAction(actionState(), form)).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
    const client = await createSupabaseServerClient.mock.results[0].value;
    expect(client.auth.signInWithPassword).toHaveBeenCalledWith({
      email: "athlete@saker.fit",
      password: "correct password for test",
      options: { captchaToken: "delete-token" },
    });
  });

  it("asks for the security check when the password re-check is refused for CAPTCHA", async () => {
    const { deleteAccountAction } = await import("@/app/delete-account/actions");
    await deleteAccountAction(actionState(), validDeletionForm()).catch(() => undefined);
    const client = await createSupabaseServerClient.mock.results[0].value;
    client.auth.signInWithPassword.mockResolvedValue({ data: { user: null }, error: { code: "captcha_failed", message: "captcha protection" } });
    expect(await deleteAccountAction(actionState(), validDeletionForm())).toMatchObject({
      ok: false,
      message: "Complete the security check and try again.",
    });
  });

  it("returns backend failures inline without redirecting", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    deleteSakerAccount.mockResolvedValue({
      error: "deletion_in_progress",
      status: "in_progress",
    });
    const { deleteAccountAction } = await import("@/app/delete-account/actions");

    await expect(deleteAccountAction(actionState(), validDeletionForm())).resolves.toEqual({
      ok: false,
      message: "Account deletion is already in progress. Please wait a few minutes and try again.",
    });

    expect(error).toHaveBeenCalledWith(
      "[delete-account] backend request failed",
    );
    expect(error.mock.calls.every((call) => call.length === 1)).toBe(true);
    expect(error).not.toHaveBeenCalledWith(
      "[delete-account] unexpected invocation failure",
      expect.anything(),
    );
    expect(redirect).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("never shows internal deletion error text to the user", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deleteAccountAction } = await import("@/app/delete-account/actions");

    deleteSakerAccount.mockRejectedValueOnce(
      new Error("delete_user_data: relation \"private.secret_table\" violates constraint"),
    );
    const thrown = await deleteAccountAction(actionState(), validDeletionForm());
    expect(thrown).toEqual({
      ok: false,
      message: "Account deletion failed. No deletion was confirmed from the website.",
    });

    deleteSakerAccount.mockResolvedValueOnce({ error: "pgrst_internal_detail", status: "failed" });
    const unknownCode = await deleteAccountAction(actionState(), validDeletionForm());
    expect(unknownCode.message).not.toContain("pgrst_internal_detail");

    deleteSakerAccount.mockResolvedValueOnce({ status: "failed", message: "storage bucket private-x unreachable" });
    const failedMessage = await deleteAccountAction(actionState(), validDeletionForm());
    expect(failedMessage).toEqual({ ok: false, message: "We couldn't confirm the deletion. Contact support@saker.fit before trying again." });
    error.mockRestore();
  });

  it("accepts lowercase confirmation text to avoid CSS casing mismatches", async () => {
    const formData = validDeletionForm();
    formData.set("confirmation", "delete");
    deleteSakerAccount.mockResolvedValue({ status: "completed" });
    const { deleteAccountAction } = await import("@/app/delete-account/actions");

    await expect(deleteAccountAction(actionState(), formData)).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/account-deletion;false",
    });
    expect(deleteSakerAccount).toHaveBeenCalled();
  });
  it("shows the pending-receipt success state only for fully verified deletion", async () => {
    deleteSakerAccount.mockResolvedValue({ status: "deleted_receipt_pending", deleted: true, deletion_verified: true, receipt_pending: true, request_id: "request-1" });
    const { deleteAccountAction } = await import("@/app/delete-account/actions");
    await expect(deleteAccountAction(actionState(), validDeletionForm())).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/account-deletion;false" });
    expect(cookieStore.set).toHaveBeenCalledWith("delete-account-success", "pending:request-1", expect.objectContaining({ httpOnly: true, maxAge: 300 }));
    vi.clearAllMocks();
    deleteSakerAccount.mockResolvedValue({ status: "deleted_receipt_pending" });
    expect(await deleteAccountAction(actionState(), validDeletionForm())).toMatchObject({ ok: false });
    expect(cookieStore.set).not.toHaveBeenCalled();
  });

  it("returns invalid confirmation errors inline before deletion starts", async () => {
    const formData = validDeletionForm();
    formData.set("confirmation", "remove");
    const { deleteAccountAction } = await import("@/app/delete-account/actions");

    await expect(deleteAccountAction(actionState(), formData)).resolves.toEqual({
      ok: false,
      message: "Type DELETE to confirm account deletion.",
    });
    expect(deleteSakerAccount).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
});

it("distinguishes verified deletion from its unfinished receipt without asking the deleted owner to authenticate again", () => {
  render(createElement(AccountDeletion, { deleted: true, receiptPending: true, requestReference: "request-1" }));
  expect(screen.getByText(/still recording the final receipt/)).toBeInTheDocument();
  expect(screen.getByText(/do not sign in and try to delete again/)).toBeInTheDocument();
  expect(screen.getByText("request-1")).toBeInTheDocument();
});

it("account deletion page names the in-app path and matches the privacy policy on kept records", () => {
  const { container } = render(createElement(AccountDeletion));
  const text = container.textContent ?? "";
  expect(text).toContain("Settings > Account > Delete Account");
  expect(text).toContain("without your account ID");
  expect(text).not.toContain("keep your account ID");
  expect(text).toContain("365 days");
  expect(text).not.toContain("launch compliance");
});
