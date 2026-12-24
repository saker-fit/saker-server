import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { rpc, audit } = vi.hoisted(() => ({ rpc: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/admin/client", () => ({ createGuardedAdminClient: async () => ({ rpc }) }));
vi.mock("@/lib/admin/mutate", () => ({
  runAdminMutation: async (options: { action: string; intent: unknown; mutate: (input: unknown) => Promise<{ result: unknown }> }) => {
    audit(options.action, options.intent);
    return (await options.mutate({ supabase: { rpc }, adminUserId: "admin" })).result;
  },
}));

import { decideRaceDayKitAction } from "@/app/ops/races/actions";
import { loadRaceDayKits } from "@/lib/admin/race-day-kits";

const KIT = "11111111-1111-4111-8111-111111111111";
const idle = { status: "idle" as const, message: null };
const decide = (kit_id: string, decision: string) => {
  const form = new FormData();
  form.set("kit_id", kit_id);
  form.set("decision", decision);
  return decideRaceDayKitAction(idle, form);
};

describe("finish-line codes in /ops", () => {
  beforeEach(() => {
    rpc.mockReset();
    audit.mockReset();
  });

  it("approves through the database, audits it and says how many designs were queued", async () => {
    rpc.mockResolvedValue({ data: { result: "done", medals_queued: 1 }, error: null });
    const state = await decide(KIT, "approve");
    expect(state).toMatchObject({ status: "success", message: expect.stringContaining("1 medal design was queued") });
    expect(audit).toHaveBeenCalledWith("race_day_kit_approve", { targetId: KIT, payload: { decision: "approve" } });
    expect(rpc).toHaveBeenCalledWith("admin_decide_race_day_kit", { p_kit_id: KIT, p_decision: "approve" });
  });

  it.each([
    ["race_not_approved", "Approve the race itself first"],
    ["already_decided", "already decided"],
    ["race_has_kit", "already has an approved"],
  ])("explains %s", async (result, message) => {
    rpc.mockResolvedValue({ data: { result }, error: null });
    expect(await decide(KIT, "approve")).toMatchObject({ status: "error", message: expect.stringContaining(message) });
  });

  it("refuses bad input before the database", async () => {
    expect((await decide("nope", "approve")).status).toBe("error");
    expect((await decide(KIT, "delete")).status).toBe("error");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reads the list, drops unsafe links, and copes with a missing migration", async () => {
    rpc.mockResolvedValueOnce({
      data: [
        {
          id: KIT, host_id: KIT, organizer: "Club", note: null, expected_finishers: 50, status: "pending", claims: 0, created_at: null,
          race: { name: "Town 5K", date: "2027-02-13", city: "Mesa", state: "AZ", url: "javascript:alert(1)", events: [{}], approval_status: "pending" },
        },
        { id: 4 },
      ],
      error: null,
    });
    const kits = await loadRaceDayKits();
    expect(kits).toHaveLength(1);
    expect(kits![0].race).toMatchObject({ place: "Mesa, AZ", url: null, distances: 1, waiting: true });
    rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
    expect(await loadRaceDayKits()).toBeNull();
  });
});
