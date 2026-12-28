import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
let changed: Record<string, Array<{ id: string }>> = {};

function fakeQuery(table: string) {
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  for (const op of ["update", "eq", "not", "select"]) {
    query[op] = (...args: unknown[]) => {
      calls.push({ table, op, args });
      return op === "select" ? Promise.resolve({ data: changed[table] ?? [], error: null }) : query;
    };
  }
  return query;
}

vi.mock("@/lib/admin/mutate", () => ({
  runAdminMutation: async (options: { mutate: (input: unknown) => Promise<{ result: unknown }> }) =>
    (await options.mutate({ supabase: { from: fakeQuery }, adminUserId: "admin" })).result,
}));

const REPORT = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const form = (values: Record<string, string> = {}) => {
  const data = new FormData();
  const all = { report_id: REPORT, target_type: "member_event", target_id: EVENT, note: "Not a real event", ...values };
  for (const [key, value] of Object.entries(all)) data.set(key, value);
  return data;
};
const idle = { status: "idle" as const, message: null };
const updated = (table: string) => calls.find((call) => call.table === table && call.op === "update")?.args[0] as Record<string, unknown> | undefined;

describe("reports about events people add", () => {
  beforeEach(() => {
    calls.length = 0;
    changed = { event_instances: [{ id: EVENT }], content_reports: [{ id: REPORT }] };
  });

  it("hides a public event and closes the report", async () => {
    const { hideMemberEventAction } = await import("@/app/ops/reports/actions");
    expect((await hideMemberEventAction(idle, form())).status).toBe("success");
    expect(updated("event_instances")).toMatchObject({ approval_status: "rejected", hidden_at: expect.any(String) });
    expect(calls).toContainEqual({ table: "event_instances", op: "eq", args: ["approval_status", "approved"] });
    expect(updated("content_reports")).toMatchObject({ status: "resolved", reviewer_user_id: "admin", resolution_code: "action_hide_member_event" });
  });

  it("shows a hidden event again", async () => {
    const { showMemberEventAction } = await import("@/app/ops/reports/actions");
    expect((await showMemberEventAction(idle, form())).status).toBe("success");
    expect(updated("event_instances")).toEqual({ approval_status: "approved" });
    expect(calls).toContainEqual({ table: "event_instances", op: "eq", args: ["approval_status", "rejected"] });
  });

  it("leaves the report open when the event did not change, and refuses other reports", async () => {
    const { hideMemberEventAction } = await import("@/app/ops/reports/actions");
    changed.event_instances = [];
    expect(await hideMemberEventAction(idle, form())).toMatchObject({ status: "error", message: expect.stringContaining("Nothing changed") });
    expect(updated("content_reports")).toBeUndefined();
    calls.length = 0;
    expect((await hideMemberEventAction(idle, form({ target_type: "post" }))).status).toBe("error");
    expect(calls).toEqual([]);
  });
});
