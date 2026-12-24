import { describe, expect, it } from "vitest";

import { calorieTarget, lowestTarget, type CalorieInput } from "@/lib/calculators/calories";
import { RACE_DISTANCES, evenSplits, formatTime, paceFor, parseTime, predictTime, timeFor } from "@/lib/calculators/running";
import { PLATES, brzyckiOneRepMax, epleyOneRepMax, platesForTotal, weightForReps } from "@/lib/calculators/strength";

const weigh = (load: { perSide: { plate: number; count: number }[] } | null, bar: number) =>
  load && bar + 2 * load.perSide.reduce((sum, item) => sum + item.plate * item.count, 0);

describe("one-rep max", () => {
  it("matches the published formulas and refuses sets it can't judge", () => {
    expect(epleyOneRepMax(225, 5)).toBeCloseTo(262.5);
    expect(brzyckiOneRepMax(225, 5)).toBeCloseTo(253.125);
    expect(epleyOneRepMax(300, 1)).toBe(300);
    expect(weightForReps(262.5, 5)).toBeCloseTo(225);
    for (const reps of [0, 16, 2.5]) expect(epleyOneRepMax(225, reps)).toBeNull();
    expect(epleyOneRepMax(-5, 5)).toBeNull();
  });
});

describe("plates", () => {
  it("loads an exact weight", () => {
    expect(platesForTotal(225, 45, PLATES.lb).exact?.perSide).toEqual([{ plate: 45, count: 2 }]);
    expect(weigh(platesForTotal(102.5, 20, PLATES.kg).exact, 20)).toBe(102.5);
    expect(platesForTotal(45, 45, PLATES.lb).exact?.perSide).toEqual([]);
  });

  it("offers the nearest loads when the plates can't make it", () => {
    const result = platesForTotal(227, 45, PLATES.lb);
    expect(result.exact).toBeNull();
    expect([result.lower?.total, result.higher?.total]).toEqual([225, 230]);
    expect(weigh(result.higher, 45)).toBe(230);
    // Biggest plate first would leave 60 kg a side short here: 25 + 25, then nothing fits.
    expect(platesForTotal(140, 20, [25, 20]).exact?.perSide).toEqual([{ plate: 20, count: 3 }]);
  });

  it("has no answer below the bar", () => {
    expect(platesForTotal(40, 45, PLATES.lb)).toEqual({ exact: null, lower: null, higher: null });
  });
});

describe("running", () => {
  it("reads and writes times", () => {
    expect([parseTime("25:30"), parseTime("1:45:00"), parseTime("25")]).toEqual([1530, 6300, 1500]);
    for (const bad of ["", "abc", "1:75", "1:2:3:4", "-5:00"]) expect(parseTime(bad)).toBeNull();
    expect([formatTime(59.7), formatTime(3599.6), formatTime(6300)]).toEqual(["1:00", "1:00:00", "1:45:00"]);
  });

  it("works out pace, time and splits", () => {
    expect(formatTime(paceFor(42195, 4 * 3600, "mi")!)).toBe("9:09");
    expect(formatTime(timeFor(5000, 300, "km")!)).toBe("25:00");
    const splits = evenSplits(42195, 14400, "mi");
    expect(splits).toHaveLength(27);
    expect(splits.at(-1)).toEqual({ label: "Finish", seconds: 14400 });
    expect(evenSplits(5000, 1500, "km")).toHaveLength(5);
  });

  it("predicts by Riegel's formula", () => {
    expect(formatTime(predictTime(5000, 1500, 10000)!)).toBe("52:07");
    expect(predictTime(5000, 0, 10000)).toBeNull();
    expect(RACE_DISTANCES.map((distance) => distance.id)).toContain("half");
  });
});

describe("calories", () => {
  const base: CalorieInput = { weightKg: 80, heightCm: 180, age: 30, sex: "male", activity: "moderate", goal: "maintain" };

  it("uses Mifflin-St Jeor and the app's activity factors", () => {
    expect(calorieTarget(base)).toMatchObject({ resting: 1780, maintenance: 2670, target: 2670, floored: false });
    expect(calorieTarget({ ...base, goal: "lose" })!.target).toBeLessThan(2670);
  });

  it("is for adults, and never goes under the lowest target", () => {
    expect(calorieTarget({ ...base, age: 17 })).toBeNull();
    const woman = { ...base, sex: "female", activity: "sedentary", goal: "lose" } as const;
    const held = calorieTarget({ ...woman, weightKg: 65, heightCm: 160, age: 40 })!;
    expect(held.floored).toBe(true);
    expect(held.target).toBe(lowestTarget("female"));
    // Someone who burns less than that is held at what they burn, not told to eat more.
    const small = calorieTarget({ ...woman, weightKg: 50, heightCm: 150, age: 65 })!;
    expect(small.target).toBe(small.maintenance);
  });

  it("does not plan weight loss for someone who is underweight", () => {
    const thin = calorieTarget({ ...base, weightKg: 50, heightCm: 180, goal: "lose" })!;
    expect(thin.target).toBeGreaterThanOrEqual(thin.maintenance);
  });
});
