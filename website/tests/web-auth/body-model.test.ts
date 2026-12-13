import { describe, expect, it } from "vitest";

import {
  activePlanForWeb,
  dailyNutrition,
  dailyWeights,
  dayKey,
  dayKeysEnding,
  fixedTargetsForDays,
  parseBodyRange,
  recentVsBaseline,
  valuesByDate,
  weekly,
  weightInUnit,
} from "@/lib/body/model";

describe("body model", () => {
  it("accepts only the offered ranges", () => {
    expect(parseBodyRange("30")).toBe(30);
    expect(parseBodyRange("364")).toBe(364);
    expect(parseBodyRange("7")).toBe(90);
    expect(parseBodyRange(["30"])).toBe(90);
    expect(parseBodyRange(undefined)).toBe(90);
  });

  it("puts an instant on the calendar day of the person's time zone", () => {
    // 03:30 UTC on the 2nd is still the evening of the 1st in Phoenix.
    expect(dayKey("2026-11-02T03:30:00Z", "America/Phoenix")).toBe("2026-11-01");
    expect(dayKey("2026-11-02T03:30:00Z", "UTC")).toBe("2026-11-02");
    expect(dayKey("2026-11-02T03:30:00Z", "Not/AZone")).toBe("2026-11-02");
    expect(dayKey("not a date", "UTC")).toBeNull();
    expect(dayKeysEnding("2026-03-02", 4)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
  });

  it("makes one weight per day and ignores unusable rows", () => {
    const days = ["2026-11-01", "2026-11-02", "2026-11-03"];
    const logs = [
      { weight_kg: 80, logged_at: "2026-11-01T07:00:00Z" },
      { weight_kg: 81, logged_at: "2026-11-01T19:00:00Z" },
      { weight_kg: 80.5, logged_at: "2026-11-03T07:00:00Z" },
      { weight_kg: 0, logged_at: "2026-11-02T07:00:00Z" },
      { weight_kg: null, logged_at: "2026-11-02T08:00:00Z" },
    ];
    expect(dailyWeights(logs, days, "UTC")).toEqual([80.5, null, 80.5]);
    // A manual entry mirrored into the phone's health data counts once, so it does not outweigh a second reading.
    const mirrored = [
      { weight_kg: 80, logged_at: "2026-11-01T07:00:00Z", log_source: "manual" },
      { weight_kg: 80.04, logged_at: "2026-11-01T07:00:05Z", log_source: "health_connect" },
      { weight_kg: 82, logged_at: "2026-11-01T20:00:00Z", log_source: "health_connect" },
    ];
    expect(dailyWeights(mirrored, days, "UTC")[0]).toBe(81);
    // Two readings from the same source with the same value are both real.
    const repeated = [
      { weight_kg: 80, logged_at: "2026-11-01T07:00:00Z", log_source: "health_connect" },
      { weight_kg: 80, logged_at: "2026-11-01T09:00:00Z", log_source: "health_connect" },
      { weight_kg: 83, logged_at: "2026-11-01T20:00:00Z", log_source: "health_connect" },
    ];
    expect(dailyWeights(repeated, days, "UTC")[0]).toBe(81);
    expect(weightInUnit(100, "lb")).toBeCloseTo(220.46, 2);
    expect(weightInUnit(100, "kg")).toBe(100);
    expect(weightInUnit(null, "lb")).toBeNull();
  });

  it("leaves a day with nothing logged blank instead of zero", () => {
    const days = ["2026-11-01", "2026-11-02"];
    const result = dailyNutrition(
      [
        { logged_at: "2026-11-01T12:00:00Z", calories: 600, protein_g: 40, carbs_g: 50, fat_g: 20 },
        { logged_at: "2026-11-01T18:00:00Z", calories: 900, protein_g: 60, carbs_g: null, fat_g: 30 },
      ],
      days,
      "UTC",
    );
    expect(result.calories).toEqual([1500, null]);
    expect(result.protein).toEqual([100, null]);
    expect(result.carbs).toEqual([50, null]);
  });

  it("counts each entry as its per-unit nutrients times its quantity, as the app does", () => {
    const result = dailyNutrition(
      [
        // 113 g of something stored per gram.
        { logged_at: "2026-11-01T12:00:00Z", quantity: 113, calories: 1.88, protein_g: 0.1, carbs_g: 0.2, fat_g: 0.05 },
        // 1.5 servings stored per serving.
        { logged_at: "2026-11-01T18:00:00Z", quantity: 1.5, calories: 200, protein_g: 10, carbs_g: 20, fat_g: 8 },
        // No quantity: counted once.
        { logged_at: "2026-11-01T20:00:00Z", quantity: null, calories: 100, protein_g: 1, carbs_g: 1, fat_g: 1 },
      ],
      ["2026-11-01"],
      "UTC",
    );
    expect(result.calories[0]).toBeCloseTo(212.44 + 300 + 100, 2);
    expect(result.protein[0]).toBeCloseTo(11.3 + 15 + 1, 2);
  });

  it("aligns stored daily values to the range and averages weeks from the end", () => {
    const days = dayKeysEnding("2026-11-14", 9);
    const rows = [
      { d: "2026-11-14", v: 2800 },
      { d: "2026-11-08", v: 2600 },
      { d: "2026-01-01", v: 1 },
      { d: "bad", v: 5 },
    ];
    const values = valuesByDate(rows, days, (row) => row.d, (row) => row.v);
    expect(values).toEqual([null, null, 2600, null, null, null, null, null, 2800]);
    // 9 days make one whole week ending on the last day; the 2 odd days at the start are dropped.
    expect(weekly(values, days)).toEqual({ labels: ["2026-11-08"], values: [2700] });
  });

  it("compares the last 7 days with the person's own earlier average", () => {
    const values = [...Array(10).fill(60), ...Array(7).fill(55)];
    expect(recentVsBaseline(values)).toEqual({ recent: 55, baseline: 60, delta: -5 });
    // Too little earlier data: no baseline is claimed.
    expect(recentVsBaseline([60, 60, 55, 55, 55, 55, 55, 55, 55])).toEqual({ recent: 55, baseline: null, delta: null });
    expect(recentVsBaseline([null, null])).toEqual({ recent: null, baseline: null, delta: null });
  });

  it("shows a calorie target only when the plan stores a fixed one", () => {
    const days = ["2026-11-01", "2026-11-02", "2026-11-03"];
    const targets = [
      { day_index: 0, calorie_target: 2400, protein_g: 180, carbs_g: 250, fat_g: 70 },
      { day_index: 1, calorie_target: 2800, protein_g: 180, carbs_g: 330, fat_g: 70 },
    ];
    // A fixed plan repeats from its start date.
    expect(fixedTargetsForDays({ mode: "manual", start_date: "2026-10-31" }, targets, days)).toEqual({
      source: "fixed",
      calories: [2800, 2400, 2800],
      protein: 180,
      carbs: 330,
      fat: 70,
    });
    // A plan that follows the Builder works its targets out in the app.
    expect(fixedTargetsForDays({ mode: "builder_dynamic", start_date: "2026-10-31" }, targets, days).source).toBe("in_app");
    expect(fixedTargetsForDays({ mode: "builder_dynamic", start_date: "2026-10-31" }, targets, days).calories).toEqual([null, null, null]);
    // Days before the plan started have no target; a plan with no stored calories has none at all.
    expect(fixedTargetsForDays({ mode: "manual", start_date: "2026-11-02" }, targets, days).calories).toEqual([null, 2400, 2800]);
    expect(fixedTargetsForDays({ mode: "manual", start_date: "2026-10-31" }, [{ day_index: 0, calorie_target: null }], days).source).toBe("none");
    expect(fixedTargetsForDays(null, targets, days).source).toBe("none");
  });

  it("picks a plan only when the stored rows make the choice certain", () => {
    const fixed = { mode: "manual", is_active: true };
    const builder = { mode: "builder_dynamic", is_active: true };
    expect(activePlanForWeb([fixed, builder], true)).toBe(builder);
    expect(activePlanForWeb([fixed, builder], false)).toBe(fixed);
    expect(activePlanForWeb([fixed, { ...fixed }], false)).toBeNull();
    expect(activePlanForWeb([{ mode: "manual", is_active: false }], false)).toBeNull();
    expect(activePlanForWeb([builder], null)).toBe(builder);
    // An unknown preference is not a "no": with both kinds active, nothing is chosen.
    expect(activePlanForWeb([fixed, builder], null)).toBeNull();
    // A single active plan needs no preference at all.
    expect(activePlanForWeb([fixed], true)).toBe(fixed);
  });
});
