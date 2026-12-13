import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
  getSessionUser: vi.fn(),
  createSupabaseServerClient: vi.fn(),
  checkRateLimit: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: mocks.getSessionUser }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: mocks.createSupabaseServerClient }));
vi.mock("@/lib/security/rate-limit", () => ({
  RATE_LIMITS: { calendarWrite: { name: "calendar-write", limit: 30, windowSeconds: 60 } },
  checkRateLimit: mocks.checkRateLimit,
}));

import {
  markCalendarSessionDoneAction,
  moveCalendarSessionAction,
  swapCalendarSessionsAction,
} from "@/app/(platform)/calendar/actions";
import { completeRefusal, moveRefusal, openSessionRefusal, swapRefusal } from "@/lib/app-calendar/calendar-actions-model";

const idle = { ok: false, message: "", date: null };
type Row = {
  id: number;
  scheduled_date: string | null;
  is_current: boolean | null;
  is_completed: boolean | null;
  is_skipped: boolean | null;
  completed_workout_id: number | null;
  completed_health_activity_id: number | null;
};
const open = (id: number, date: string | null, extra: Partial<Row> = {}): Row => ({
  id,
  scheduled_date: date,
  is_current: true,
  is_completed: false,
  is_skipped: false,
  completed_workout_id: null,
  completed_health_activity_id: null,
  ...extra,
});

/** A fake client: a profile time zone, planned_workouts rows, and recorded RPC calls. */
function fakeClient(rows: Row[], options: { rpcError?: unknown; readError?: unknown } = {}) {
  const rpc = vi.fn(async () => ({ data: null, error: options.rpcError ?? null }));
  const reads: Array<{ table: string; filters: unknown[] }> = [];
  const from = vi.fn((table: string) => {
    const filters: unknown[] = [];
    reads.push({ table, filters });
    const chain = {
      select: () => chain,
      eq: (column: string, value: unknown) => (filters.push(["eq", column, value]), chain),
      in: (column: string, values: unknown[]) => {
        filters.push(["in", column, values]);
        const wanted = new Set(values.map(String));
        return Promise.resolve({ data: options.readError ? null : rows.filter((row) => wanted.has(String(row.id))), error: options.readError ?? null });
      },
      maybeSingle: async () => ({ data: { timezone: "America/Phoenix" }, error: null }),
    };
    return chain;
  });
  mocks.createSupabaseServerClient.mockResolvedValue({ from, rpc });
  return { rpc, reads };
}

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("calendar action rules", () => {
  const today = "2026-05-20";

  it("allows only an open, current session on a fixed date", () => {
    expect(openSessionRefusal(open(1, "2026-05-21"))).toBeNull();
    expect(openSessionRefusal(undefined)).toMatch(/no longer in your plan/);
    expect(openSessionRefusal(open(1, "2026-05-21", { is_current: false }))).toMatch(/replaced/);
    expect(openSessionRefusal(open(1, "2026-05-21", { is_completed: true }))).toMatch(/already done/);
    expect(openSessionRefusal(open(1, "2026-05-21", { completed_health_activity_id: 9 }))).toMatch(/already done/);
    expect(openSessionRefusal(open(1, "2026-05-21", { is_skipped: true }))).toMatch(/skipped/);
    expect(openSessionRefusal(open(1, null))).toMatch(/repeats every week/);
  });

  it("checks the target date of a move", () => {
    expect(moveRefusal(open(1, "2026-05-19"), "2026-05-22", today)).toBeNull();
    expect(moveRefusal(open(1, "2026-05-19"), null, today)).toMatch(/Choose a date/);
    expect(moveRefusal(open(1, "2026-05-19"), "2026-05-19", today)).toMatch(/already on that day/);
    expect(moveRefusal(open(1, "2026-05-19"), "2029-01-01", today)).toMatch(/two years/);
  });

  it("swaps two open sessions on different days only", () => {
    expect(swapRefusal(open(1, "2026-05-19"), open(2, "2026-05-22"))).toBeNull();
    expect(swapRefusal(open(1, "2026-05-19"), open(1, "2026-05-19"))).toMatch(/different session|same day/);
    expect(swapRefusal(open(1, "2026-05-19"), open(2, "2026-05-19"))).toMatch(/same day/);
    expect(swapRefusal(open(1, "2026-05-19"), open(2, "2026-05-22", { is_completed: true }))).toMatch(/The other session is already done/);
  });

  it("marks a session done only on its day or later", () => {
    expect(completeRefusal(open(1, "2026-05-20"), today)).toBeNull();
    expect(completeRefusal(open(1, "2026-05-19"), today)).toBeNull();
    expect(completeRefusal(open(1, "2026-05-21"), today)).toMatch(/on its day or later/);
  });
});

describe("calendar actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionUser.mockResolvedValue({ id: "user-1" });
    mocks.checkRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  });

  it("moves an open session after reading it fresh, scoped to the signed-in account", async () => {
    const { rpc, reads } = fakeClient([open(499, "2026-05-19")]);
    const result = await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }));

    expect(result).toEqual({ ok: true, message: "Moved to 2026-05-23.", date: "2026-05-23" });
    expect(reads.find((read) => read.table === "planned_workouts")?.filters).toContainEqual(["eq", "user_id", "user-1"]);
    expect(rpc).toHaveBeenCalledWith("move_planned_workouts_to_date", { p_workout_ids: ["499"], p_target_date: "2026-05-23" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/calendar");
  });

  it("refuses to move a completed session and calls nothing", async () => {
    const { rpc } = fakeClient([open(501, "2026-05-22", { is_completed: true })]);
    const result = await moveCalendarSessionAction(idle, form({ planned_workout_id: "501", target_date: "2026-05-23" }));

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/already done/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses another account's session (it is not returned by the scoped read)", async () => {
    const { rpc } = fakeClient([]);
    const result = await moveCalendarSessionAction(idle, form({ planned_workout_id: "777", target_date: "2026-05-23" }));
    expect(result.message).toMatch(/no longer in your plan/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not report a failed read or a failed change as success", async () => {
    fakeClient([open(499, "2026-05-19")], { readError: { message: "down" } });
    expect((await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }))).ok).toBe(false);

    fakeClient([open(499, "2026-05-19")], { rpcError: { message: "denied" } });
    const failed = await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }));
    expect(failed.ok).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("explains the database's own refusal when the session changed in the meantime", async () => {
    fakeClient([open(499, "2026-05-19")], {
      rpcError: { code: "55000", message: "Only a current planned workout that is not completed or skipped can be moved." },
    });
    const result = await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }));
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/can no longer be moved/), date: null });
  });

  it("refuses when signed out or over the limit, before touching the database", async () => {
    mocks.getSessionUser.mockResolvedValue(null);
    expect((await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }))).message).toMatch(/Sign in/);

    mocks.getSessionUser.mockResolvedValue({ id: "user-1" });
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    expect((await moveCalendarSessionAction(idle, form({ planned_workout_id: "499", target_date: "2026-05-23" }))).message).toMatch(/12 seconds/);
    expect(mocks.createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("swaps two sessions' dates one time, with the dates read from the database", async () => {
    const { rpc } = fakeClient([open(499, "2026-05-19"), open(500, "2026-05-22")]);
    const result = await swapCalendarSessionsAction(idle, form({ planned_workout_id: "499", other_planned_workout_id: "500" }));

    expect(result).toMatchObject({ ok: true, date: "2026-05-22" });
    expect(rpc).toHaveBeenCalledWith("swap_planned_workouts", {
      a_id: "499",
      b_id: "500",
      permanent: false,
      a_date: "2026-05-19",
      b_date: "2026-05-22",
    });
  });

  it("marks a past session done without an activity, and refuses a future one", async () => {
    const past = fakeClient([open(499, "2020-01-01")]);
    const done = await markCalendarSessionDoneAction(idle, form({ planned_workout_id: "499" }));
    expect(done).toMatchObject({ ok: true, date: "2020-01-01" });
    expect(past.rpc).toHaveBeenCalledWith("complete_planned_workout", { p_planned_workout_id: "499" });

    const future = fakeClient([open(500, "2099-01-01")]);
    const refused = await markCalendarSessionDoneAction(idle, form({ planned_workout_id: "500" }));
    expect(refused.message).toMatch(/on its day or later/);
    expect(future.rpc).not.toHaveBeenCalled();
  });

  it("rejects malformed input", async () => {
    fakeClient([]);
    expect((await moveCalendarSessionAction(idle, form({ planned_workout_id: "1 or 1=1", target_date: "2026-05-23" }))).ok).toBe(false);
    expect((await swapCalendarSessionsAction(idle, form({ planned_workout_id: "499" }))).message).toMatch(/Choose a session/);
    expect(mocks.createSupabaseServerClient).not.toHaveBeenCalled();
  });
});
