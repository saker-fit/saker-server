import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const calls: Array<{ op: string; args: unknown[] }> = [];
let returned: Array<{ id: string }> = [{ id: "x" }];

function fakeQuery() {
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  for (const op of ["update", "eq", "is", "select"]) {
    query[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return op === "select" ? Promise.resolve({ data: returned, error: null }) : query;
    };
  }
  return query;
}

const audit = vi.fn();
vi.mock("@/lib/admin/mutate", () => ({
  runAdminMutation: async (options: { action: string; intent: unknown; mutate: (input: unknown) => Promise<{ result: unknown }> }) => {
    audit(options.action, options.intent);
    const outcome = await options.mutate({ supabase: { from: () => fakeQuery() }, adminUserId: "admin" });
    return outcome.result;
  },
}));

const RACE = "11111111-1111-4111-8111-111111111111";
const REVIEWED = "2026-12-24T10:00:00.123456+00:00";
const OTHER = "22222222-2222-4222-8222-222222222222";
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const idle = { status: "idle" as const, message: null };

describe("race review actions", () => {
  beforeEach(() => {
    calls.length = 0;
    returned = [{ id: RACE }];
    audit.mockReset();
  });

  it("approves only a race that is still pending and not a duplicate, and audits it", async () => {
    const { decideRaceAction } = await import("@/app/ops/races/actions");
    const state = await decideRaceAction(idle, form({ race_id: RACE, reviewed_at: REVIEWED, decision: "approve" }));
    expect(state.status).toBe("success");
    expect(audit).toHaveBeenCalledWith("race_approve", { targetId: RACE, payload: { decision: "approve" } });
    expect(calls).toContainEqual({ op: "eq", args: ["approval_status", "pending"] });
    // Exactly the version the admin read, to the microsecond.
    expect(calls).toContainEqual({ op: "eq", args: ["updated_at", REVIEWED] });
    expect(calls).toContainEqual({ op: "is", args: ["duplicate_of_event_instance_id", null] });
    expect((calls.find((call) => call.op === "update")?.args[0] as { approval_status: string }).approval_status).toBe("approved");
  });

  it("says so when another admin decided first", async () => {
    returned = [];
    const { decideRaceAction } = await import("@/app/ops/races/actions");
    const state = await decideRaceAction(idle, form({ race_id: RACE, reviewed_at: REVIEWED, decision: "reject" }));
    expect(state).toEqual({ status: "error", message: expect.stringContaining("already decided") });
  });

  it("decides nothing without the version that was reviewed", async () => {
    const { decideRaceAction } = await import("@/app/ops/races/actions");
    for (const reviewed_at of ["", "soon"]) {
      const state = await decideRaceAction(idle, form({ race_id: RACE, reviewed_at, decision: "approve" }));
      expect(state).toEqual({ status: "error", message: expect.stringContaining("Reload the page") });
    }
    expect(audit).not.toHaveBeenCalled();
  });

  it("needs a merge target, and never the race itself", async () => {
    const { decideRaceAction } = await import("@/app/ops/races/actions");
    expect((await decideRaceAction(idle, form({ race_id: RACE, reviewed_at: REVIEWED, decision: "merge" }))).status).toBe("error");
    expect((await decideRaceAction(idle, form({ race_id: RACE, reviewed_at: REVIEWED, decision: "merge", merge_into: RACE }))).status).toBe("error");
    expect(audit).not.toHaveBeenCalled();
    const ok = await decideRaceAction(idle, form({ race_id: RACE, reviewed_at: REVIEWED, decision: "merge", merge_into: OTHER }));
    expect(ok.status).toBe("success");
    expect(calls.find((call) => call.op === "update")?.args[0]).toEqual({ duplicate_of_event_instance_id: OTHER });
    expect(calls).toContainEqual({ op: "is", args: ["duplicate_of_event_instance_id", null] });
  });

  it("refuses anything that is not a race id", async () => {
    const { decideRaceAction } = await import("@/app/ops/races/actions");
    expect((await decideRaceAction(idle, form({ race_id: "1 or 1=1", reviewed_at: REVIEWED, decision: "approve" }))).status).toBe("error");
    expect(audit).not.toHaveBeenCalled();
  });
});
