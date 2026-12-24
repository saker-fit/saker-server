import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminPage: vi.fn(), requireAdminAction: vi.fn() }));

const calls: Array<{ op: string; args: unknown[] }> = [];
let answer: { data: unknown[] | null; count?: number; error: unknown } = { data: [], error: null };

/** A query that records each step and answers when awaited. */
function fakeQuery() {
  const query: Record<string, unknown> = { then: (resolve: (value: unknown) => unknown) => resolve(answer) };
  for (const op of ["update", "delete", "select", "eq", "order", "limit"]) {
    query[op] = (...args: unknown[]) => {
      calls.push({ op, args });
      return query;
    };
  }
  return query;
}

const audit = vi.fn();
vi.mock("@/lib/admin/client", () => ({ createGuardedAdminClient: async () => ({ from: () => fakeQuery() }) }));
vi.mock("@/lib/admin/mutate", () => ({
  runAdminMutation: async (options: { action: string; intent: unknown; mutate: (input: unknown) => Promise<{ result: unknown; payload: unknown }> }) => {
    const outcome = await options.mutate({ supabase: { from: () => fakeQuery() }, adminUserId: "admin" });
    audit(options.action, options.intent, outcome.payload);
    return outcome.result;
  },
}));

const VERSION = "2026-12-23T20:00:00.123456+00:00";
const FOOD = {
  barcode: "0850001234567",
  name: "Peanut Butter Oat Bar",
  brand: "Example Foods",
  calories_100g: 420,
  protein_100g: 20,
  carbs_100g: 50,
  fat_100g: 16,
  serving_size_g: 50,
  serving_description: "1 bar",
  created_by: "11111111-1111-4111-8111-111111111111",
  created_at: VERSION,
  last_synced: VERSION,
};
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const idle = { status: "idle" as const, message: null };

beforeEach(() => {
  calls.length = 0;
  answer = { data: [FOOD], count: 1, error: null };
  audit.mockReset();
});

describe("submitted food decisions", () => {
  const guards = [
    ["barcode", FOOD.barcode],
    ["last_synced", VERSION],
    ["is_manual_contribution", true],
    ["is_verified", false],
    ["is_quarantined", false],
  ];

  it("approves only the version that was shown, while it still waits", async () => {
    const { decideSubmittedFoodAction } = await import("@/app/ops/submitted-foods/actions");
    const state = await decideSubmittedFoodAction(idle, form({ barcode: FOOD.barcode, last_synced: VERSION, decision: "approve" }));
    expect(state.status).toBe("success");
    expect(calls).toContainEqual({ op: "update", args: [{ is_verified: true }] });
    for (const args of guards) expect(calls).toContainEqual({ op: "eq", args });
    expect(calls.some((call) => call.op === "delete")).toBe(false);
  });

  it("declines with the same checks and keeps what was removed in the audit log", async () => {
    const { decideSubmittedFoodAction } = await import("@/app/ops/submitted-foods/actions");
    const state = await decideSubmittedFoodAction(idle, form({ barcode: FOOD.barcode, last_synced: VERSION, decision: "decline" }));
    expect(state.status).toBe("success");
    expect(calls.some((call) => call.op === "delete")).toBe(true);
    for (const args of guards) expect(calls).toContainEqual({ op: "eq", args });
    expect(audit).toHaveBeenCalledWith("submitted_food_decline", expect.anything(), { decision: "decline", foods: [FOOD] });
  });

  it("says so when the food was decided or changed in the meantime", async () => {
    answer = { data: [], error: null };
    const { decideSubmittedFoodAction } = await import("@/app/ops/submitted-foods/actions");
    const state = await decideSubmittedFoodAction(idle, form({ barcode: FOOD.barcode, last_synced: VERSION, decision: "approve" }));
    expect(state).toEqual({ status: "error", message: expect.stringContaining("Nothing changed") });
  });

  it("refuses a missing version or an unknown decision", async () => {
    const { decideSubmittedFoodAction } = await import("@/app/ops/submitted-foods/actions");
    expect((await decideSubmittedFoodAction(idle, form({ barcode: FOOD.barcode, decision: "approve" }))).status).toBe("error");
    expect((await decideSubmittedFoodAction(idle, form({ barcode: FOOD.barcode, last_synced: VERSION, decision: "delete" }))).status).toBe("error");
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("submitted foods page", () => {
  const show = async () => render(await (await import("@/app/ops/submitted-foods/page")).default());

  it("shows the numbers per serving and per 100 g", async () => {
    await show();
    expect(screen.getByRole("row", { name: "1 bar (50 g) 210 kcal 10 g 25 g 8 g" })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: "100 g 420 kcal 20 g 50 g 16 g" })).toBeInTheDocument();
    expect(screen.queryByText(/No serving weight/)).toBeNull();
  });

  it("warns when no serving weight was given", async () => {
    answer = { data: [{ ...FOOD, serving_size_g: null }], count: 1, error: null };
    await show();
    expect(screen.getByText(/No serving weight was given \(only "1 bar"\)/)).toBeInTheDocument();
  });

  it("tells an empty list from one that could not be read", async () => {
    answer = { data: [], count: 0, error: null };
    const { unmount } = await show();
    expect(screen.getByText("No foods are waiting.")).toBeInTheDocument();
    unmount();
    answer = { data: null, error: { message: "secret database text" } };
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
  });
});
