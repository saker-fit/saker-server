import { describe, expect, it } from "vitest";

import { loadNutritionDays, parseNutritionDays } from "@/lib/body/nutrition-days";

const DAYS = ["2026-11-13", "2026-11-14", "2026-11-15"];

function client(rpcAnswer: { data: unknown; error: unknown } | null, foodRows: unknown[] = []) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      ...(rpcAnswer ? { rpc: async (name: string) => (calls.push(`rpc:${name}`), rpcAnswer) } : {}),
      from: (table: string) => {
        calls.push(`from:${table}`);
        const chain: any = {};
        for (const method of ["select", "eq", "gte", "lt", "order"]) chain[method] = () => chain;
        chain.then = (resolve: (value: unknown) => void) => resolve({ data: foodRows, error: null });
        return chain;
      },
    },
  };
}

describe("nutrition by day", () => {
  it("uses the database's days when the function exists; a missing day is null, not zero", async () => {
    const { client: db, calls } = client({
      data: { timezone: "America/Phoenix", days: [{ date: "2026-11-14", calories: 2100, protein_g: 150, carbs_g: 220, fat_g: 70, entries: 6 }] },
      error: null,
    });
    const result = await loadNutritionDays({ client: db, userId: "me", days: DAYS, timeZone: "UTC" });
    expect(result?.calories).toEqual([null, 2100, null]);
    expect(result?.protein).toEqual([null, 150, null]);
    expect(calls).toEqual(["rpc:get_my_nutrition_days"]);
  });

  it("asks for a long range in pieces of at most 400 days", async () => {
    const asked: Array<[string, string]> = [];
    const days = Array.from({ length: 728 }, (_, index) => new Date(Date.UTC(2024, 10, 18) + index * 86_400_000).toISOString().slice(0, 10));
    const db = {
      rpc: async (_: string, args: { p_from: string; p_to: string }) => {
        asked.push([args.p_from, args.p_to]);
        return { data: { timezone: "UTC", days: [{ date: args.p_to, calories: 1000, protein_g: 1, carbs_g: 1, fat_g: 1, entries: 1 }] }, error: null };
      },
      from: () => { throw new Error("should not read food_logs"); },
    };
    const result = await loadNutritionDays({ client: db, userId: "me", days, timeZone: "UTC" });
    expect(asked).toEqual([[days[0], days[399]], [days[400], days[727]]]);
    expect(result?.calories[399]).toBe(1000);
    expect(result?.calories[727]).toBe(1000);
    expect(result?.calories.filter((value) => value !== null)).toHaveLength(2);
  });

  it("groups food entries itself while the function is not on the database", async () => {
    const { client: db, calls } = client({ data: null, error: { code: "PGRST202", message: "not found" } }, [
      { logged_at: "2026-11-15T12:00:00Z", calories: 500, protein_g: 30, carbs_g: 50, fat_g: 10 },
      { logged_at: "2026-11-15T18:00:00Z", calories: 700, protein_g: 40, carbs_g: 60, fat_g: 20 },
    ]);
    const result = await loadNutritionDays({ client: db, userId: "me", days: DAYS, timeZone: "UTC" });
    expect(result?.calories).toEqual([null, null, 1200]);
    expect(calls).toEqual(["rpc:get_my_nutrition_days", "from:food_logs"]);
  });

  it("reports a failed or malformed answer as unavailable instead of falling back silently", async () => {
    expect(await loadNutritionDays({ client: client({ data: null, error: { code: "57014", message: "timeout" } }).client, userId: "me", days: DAYS, timeZone: "UTC" })).toBeNull();
    expect(await loadNutritionDays({ client: client({ data: { days: "nope" }, error: null }).client, userId: "me", days: DAYS, timeZone: "UTC" })).toBeNull();
    expect(parseNutritionDays({ days: [{ date: "14/11/2026" }] }, DAYS)).toBeNull();
  });
});
