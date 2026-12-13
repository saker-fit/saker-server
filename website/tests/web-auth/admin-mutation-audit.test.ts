import { beforeEach, afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn(), revalidate: vi.fn(), authorized: vi.fn(), intentFailure: false, completionFailure: false, operationId: "" }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/auth/admin", () => ({ requireAdminAction: state.authorized }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ from: (table: string) => {
  if (table !== "admin_audit_logs") throw new Error("Unexpected table");
  const query = { select: () => query, eq: () => query, single: async () => ({ data: { id: state.operationId }, error: state.completionFailure ? { message: "PRIVATE failure", details: "PRIVATE" } : null }) };
  return {
    insert: (row: { id: string }) => { state.insert(row); state.operationId = row.id; return { select: () => ({ single: async () => ({ data: { id: row.id }, error: state.intentFailure ? { message: "PRIVATE insert" } : null }) }) }; },
    update: (row: unknown) => { state.update(row); return query; },
  };
} }) }));
import { runAdminMutation } from "@/lib/admin/mutate";
beforeEach(() => { vi.clearAllMocks(); state.authorized.mockResolvedValue({ id: "admin-owner" }); state.intentFailure = false; state.completionFailure = false; });
afterEach(() => vi.restoreAllMocks());
const options = (mutate: () => Promise<{ result: string; targetId: string; payload: { changed: boolean } }>) => ({ action: "update_event", targetTable: "official_events", revalidatePaths: ["/ops/events"], mutate });

it("confirms a durable pending intent before executing and then records the exact success", async () => {
  const mutate = vi.fn(async () => {
    expect(state.insert).toHaveBeenCalledOnce(); expect(state.insert.mock.calls[0][0].payload.status).toBe("pending");
    return { result: "saved", targetId: "event-id", payload: { changed: true } };
  });
  expect(await runAdminMutation(options(mutate))).toBe("saved");
  expect(state.update.mock.calls[0][0]).toMatchObject({ target_id: "event-id", payload: { status: "succeeded", mutation: { changed: true } } });
  expect(state.revalidate).toHaveBeenCalledWith("/ops/events");
});
it("denies the mutation when the intent insert cannot be confirmed", async () => {
  state.intentFailure = true;
  const mutate = vi.fn();
  await expect(runAdminMutation(options(mutate))).rejects.toThrow("No admin mutation was started");
  expect(mutate).not.toHaveBeenCalled(); expect(state.update).not.toHaveBeenCalled();
});
it("rejects unauthorized work before creating an audit client or executing the callback", async () => {
  state.authorized.mockRejectedValue(new Error("forbidden"));
  const mutate = vi.fn();
  await expect(runAdminMutation(options(mutate))).rejects.toThrow("forbidden");
  expect(state.insert).not.toHaveBeenCalled(); expect(mutate).not.toHaveBeenCalled();
});
it("leaves a durable identifiable pending intent when a successful mutation cannot finalize its audit", async () => {
  state.completionFailure = true;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const mutate = vi.fn(async () => ({ result: "saved", targetId: "event-id", payload: { changed: true } }));
  await expect(runAdminMutation(options(mutate))).rejects.toThrow("may have completed");
  expect(mutate).toHaveBeenCalledOnce(); expect(state.insert.mock.calls[0][0].payload.status).toBe("pending");
  expect(JSON.stringify(log.mock.calls)).not.toContain("PRIVATE");
});
it("names the record and the reason in the pending entry, and keeps them when the change fails", async () => {
  const intent = { targetId: "account-7", payload: { reason: "Asked by email" } };
  const mutate = vi.fn(async () => {
    // Already durable before the change runs.
    expect(state.insert.mock.calls[0][0]).toMatchObject({ target_id: "account-7", payload: { status: "pending", intended: { reason: "Asked by email" } } });
    throw new Error("PRIVATE provider error");
  });
  await expect(runAdminMutation({ ...options(mutate as never), intent })).rejects.toThrow("outcome is uncertain");
  expect(state.update.mock.calls[0][0]).toMatchObject({
    target_id: "account-7",
    payload: { status: "failed", needs_reconciliation: true, mutation: null, intended: { reason: "Asked by email" } },
  });
  expect(JSON.stringify(state.update.mock.calls)).not.toContain("PRIVATE");
});
it("records failure without exposing callback details or assuming its earlier writes rolled back", async () => {
  const mutate = vi.fn(async () => { throw new Error("PRIVATE database or user payload"); });
  await expect(runAdminMutation(options(mutate))).rejects.toThrow("outcome is uncertain");
  expect(state.update.mock.calls[0][0].payload).toMatchObject({ status: "failed", needs_reconciliation: true, mutation: null });
  expect(JSON.stringify(state.update.mock.calls)).not.toContain("PRIVATE");
});
