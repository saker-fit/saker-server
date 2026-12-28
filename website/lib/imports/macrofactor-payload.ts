import { isValidPlanDateString } from "../plans/planDates.ts";
import type { FoodLogRow } from "../../site-pages/csvParsers";

export function macroFactorImportRows(rows: FoodLogRow[]) {
  const occurrences = new Map<string, number>();
  return rows.map((row) => {
    if (!isValidPlanDateString(row.log_date)) throw new Error("MacroFactor contains an invalid date. Correct the export before importing.");
    const numbers = [row.calories, row.protein_g, row.carbs_g, row.fat_g];
    if (numbers.some((value) => !Number.isFinite(value) || value < 0) || row.calories > 100_000 || numbers.slice(1).some((value) => value > 10_000)) {
      throw new Error("MacroFactor contains an invalid nutrition value. Correct the export before importing.");
    }
    const normalized = {
      log_date: row.log_date, meal_name: row.meal_name.slice(0, 200), food_name: row.food_name.slice(0, 200),
      calories: row.calories, protein_g: row.protein_g, carbs_g: row.carbs_g, fat_g: row.fat_g,
      // The server refuses rows without these two.
      serving_size_g: null, quantity: 1,
      quantity_unit: (row.serving_size || "serving").slice(0, 100),
    };
    const identity = JSON.stringify(normalized);
    const occurrence = (occurrences.get(identity) ?? 0) + 1;
    occurrences.set(identity, occurrence);
    return { ...normalized, _occurrence: occurrence };
  });
}
