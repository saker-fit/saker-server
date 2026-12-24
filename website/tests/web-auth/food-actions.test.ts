import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionUser = vi.fn();
const createSupabaseServerClient = vi.fn();
const checkRateLimit = vi.fn();
const preferences = { timeZone: "America/Phoenix", nutritionEnabled: true };

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient }));
vi.mock("@/lib/security/diagnostics", () => ({ reportDiagnostic: vi.fn() }));
vi.mock("@/lib/security/rate-limit", async (original) => ({ ...(await original<object>()), checkRateLimit }));
vi.mock("@/lib/body/body-data", () => ({ loadBodyPreferences: vi.fn(async () => preferences) }));

const { copyFoodDayAction, deleteFoodAction, logFoodAction, updateFoodAmountAction } = await import("@/app/(platform)/food/actions");
const { deleteWeightAction, logWeightAction } = await import("@/app/(platform)/body/weight-actions");

const REQUEST = "6f1c1c0e-6f43-4c44-9b7d-0123456789ab";
type Call = { table: string; steps: Array<[string, ...unknown[]]> };
type Answer = { data?: unknown; error?: unknown };

/** A client that records every query and answers each from `answer`. */
function client(answer: (call: Call) => Answer = () => ({}), rpc = vi.fn<(name: string, args: Record<string, unknown>) => Promise<Answer>>()) {
  const calls: Call[] = [];
  const from = (table: string) => {
    const call: Call = { table, steps: [] };
    calls.push(call);
    const query: unknown = new Proxy({}, {
      get: (_, step: string) =>
        step === "then"
          ? (resolve: (value: unknown) => void) => resolve({ data: [], error: null, ...answer(call) })
          : (...args: unknown[]) => { call.steps.push([step, ...args]); return query; },
    });
    return query;
  };
  createSupabaseServerClient.mockResolvedValue({ from, rpc });
  return { calls, rpc, steps: (table: string, step: string) => calls.filter((call) => call.table === table).flatMap((call) => call.steps.filter(([name]) => name === step)) };
}

const taco = { name: "Taco", calories: 300, protein_g: 12, carbs_g: 30, fat_g: 14 };
const log = (extra: object = {}) => logFoodAction({ requestId: REQUEST, date: "2026-12-21", time: "19:05", endFast: false, food: taco, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date("2026-12-22T19:00:00Z"), toFake: ["Date"] });
  getSessionUser.mockResolvedValue({ id: "user-1" });
  checkRateLimit.mockResolvedValue({ allowed: true });
  preferences.nutritionEnabled = true;
});

describe("food logging actions", () => {
  it("logs at the local time through the same server function as the app", async () => {
    const { rpc } = client();
    rpc.mockResolvedValue({ data: { status: "logged", food_log: { id: 7 } }, error: null });
    expect(await log()).toEqual({ ok: true, message: "Taco logged.", created: [7] });
    expect(rpc).toHaveBeenCalledWith("log_food_with_fast_handling", {
      p_entry: expect.objectContaining({ food_name: "Taco", calories: 300, quantity: 1, log_source: "manual", logged_at: "2026-12-22T02:05:00.000Z" }),
      p_confirm_end_fast: false,
      p_client_request_id: REQUEST,
    });
  });

  it("asks before ending a fast", async () => {
    const { rpc } = client();
    rpc.mockResolvedValue({ data: { status: "confirmation_required" }, error: null });
    expect(await log()).toMatchObject({ ok: false, endsFast: true });
  });

  it("returns the first entry when a retry finds it already stored", async () => {
    const { rpc, steps } = client(({ table, steps: [first] }) =>
      table === "user_settings" ? { data: [{ fasting_enabled: false }] }
        : first?.[0] === "insert" ? { data: null, error: { code: "23505" } } : { data: { id: 7 } });
    expect(await log()).toMatchObject({ ok: true, created: [7] });
    expect(rpc).not.toHaveBeenCalled();
    expect(steps("food_logs", "insert")[0]![1]).toMatchObject({ user_id: "user-1", sync_id: REQUEST });
  });

  it("refuses bad input, a future day, a signed-out caller, too many writes and turned-off food logging without writing", async () => {
    const { rpc, calls } = client();
    expect((await log({ food: { ...taco, calories: -1 } })).ok).toBe(false);
    expect((await log({ time: "25:00" })).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect((await log({ date: "2026-12-23" })).message).toBe("Choose today or an earlier day.");
    preferences.nutritionEnabled = false;
    expect((await log()).message).toMatch(/turned off/);
    checkRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 9 });
    expect((await log()).message).toMatch(/Wait 9 seconds/);
    getSessionUser.mockResolvedValue(null);
    expect((await log()).message).toMatch(/Sign in again/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("copies a day at the same local times with one stable id per entry, and says how far it got", async () => {
    const entry = (id: number, logged_at: string) => ({ id, food_name: `Food ${id}`, logged_at, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1, quantity: 1, quantity_unit: "serving", log_source: "manual" });
    const { rpc } = client(({ table }) => table === "food_logs" ? { data: [entry(1, "2026-12-21T15:30:00Z"), entry(2, "2026-12-22T03:00:00Z")] } : {});
    rpc.mockResolvedValueOnce({ data: { food_log: { id: 11 } }, error: null }).mockResolvedValueOnce({ data: null, error: { message: "Daily logging limit reached" } });
    const result = await copyFoodDayAction({ requestId: REQUEST, from: "2026-12-21", to: "2026-12-22", endFast: false });
    expect(result).toEqual({ ok: false, message: "1 of 2 entries were copied. You have reached the limit of 500 entries in a day.", created: [11] });
    const sent = rpc.mock.calls.map(([, args]) => args as { p_entry: { logged_at: string }; p_client_request_id: string });
    expect(sent.map((args) => args.p_entry.logged_at)).toEqual(["2026-12-22T15:30:00.000Z", "2026-12-23T03:00:00.000Z"]);
    expect(sent.map((args) => args.p_client_request_id)).toEqual([`${REQUEST.slice(0, 24)}000000000001`, `${REQUEST.slice(0, 24)}000000000002`]);
  });

  it("changes and removes only the person's own entries, never ones a health app owns", async () => {
    const { calls } = client(({ table }) => table === "food_logs" ? { data: [{ id: 3 }] } : {});
    expect(await updateFoodAmountAction({ id: 3, quantity: 2 })).toEqual({ ok: true, message: "Amount changed." });
    expect(await deleteFoodAction([3])).toEqual({ ok: true, message: "Entry removed." });
    expect((await updateFoodAmountAction({ id: 3, quantity: 0 })).ok).toBe(false);
    for (const call of calls.filter(({ table }) => table === "food_logs")) {
      expect(call.steps).toContainEqual(["eq", "user_id", "user-1"]);
      expect(call.steps).toContainEqual(["not", "log_source", "in", "(health_connect,apple_health)"]);
    }
  });
});

describe("weigh-in actions", () => {
  it("stores kilograms for a value in pounds", async () => {
    const { steps } = client();
    expect((await logWeightAction({ value: 180, unit: "lb", date: "2026-12-21" })).ok).toBe(true);
    const row = steps("weight_logs", "insert")[0]![1] as { user_id: string; weight_kg: number };
    expect(row.user_id).toBe("user-1");
    expect(row.weight_kg).toBeCloseTo(81.65, 2);
  });

  it("refuses an unlikely weight and a future day, and deletes only the person's own", async () => {
    const { steps } = client();
    expect((await logWeightAction({ value: 18, unit: "lb", date: "2026-12-21" })).message).toMatch(/does not look right/);
    expect((await logWeightAction({ value: 80, unit: "kg", date: "2026-12-24" })).ok).toBe(false);
    expect(steps("weight_logs", "insert")).toHaveLength(0);
    await deleteWeightAction(5);
    expect(steps("weight_logs", "eq")).toContainEqual(["eq", "user_id", "user-1"]);
  });
});
