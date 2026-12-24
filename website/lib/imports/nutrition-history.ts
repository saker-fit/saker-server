import { normalizeRecord, parseClock, parseDay, parseNumber, type CsvRecord } from "./csv.ts";

/**
 * Food and weight history from Cronometer and MyFitnessPal exports, as the
 * rows the database function import_nutrition_logs takes. A value the file
 * does not have is left out, never written as 0.
 */

/** Nutrients besides calories and macros, in grams like the food_logs columns. */
export type NutrientColumn =
  | "fiber_g" | "sugar_g" | "added_sugar_g" | "sodium_g" | "potassium_g" | "calcium_g" | "iron_g" | "magnesium_g"
  | "zinc_g" | "phosphorus_g" | "copper_g" | "manganese_g" | "selenium_g" | "iodine_g" | "chromium_g" | "molybdenum_g"
  | "chloride_g" | "cholesterol_g" | "choline_g" | "caffeine_g" | "water_g" | "fat_saturated_g" | "fat_unsaturated_g"
  | "fat_monounsaturated_g" | "fat_polyunsaturated_g" | "fat_trans_monoenoic_g" | "vitamin_a_g" | "vitamin_c_g"
  | "vitamin_d_g" | "vitamin_e_g" | "vitamin_k_g" | "b1_thiamine_g" | "b2_riboflavin_g" | "b3_niacin_g"
  | "b5_pantothenic_acid_g" | "b6_pyridoxine_g" | "b7_biotin_g" | "b9_folate_g" | "vitamin_b12_g";

export type NutritionHistoryRow = {
  log_date: string;
  /** HH:MM in the owner's time zone: from the file, or the meal's usual time. */
  log_time: string;
  food_name: string;
  serving_description?: string;
  calories: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
} & Partial<Record<NutrientColumn, number>>;

export type WeightHistoryRow = { date: string; time: string | null; value: number; unit: "kg" | "lb" };

export type HistoryFile = {
  nutrition?: NutritionHistoryRow[];
  weights?: WeightHistoryRow[];
  /** The file gives weights without a unit, so the person has to say which. */
  needsWeightUnit?: boolean;
  warnings: string[];
};

const GRAMS_PER_UNIT: Record<string, number> = { g: 1, mg: 1e-3, "µg": 1e-6, ug: 1e-6, mcg: 1e-6 };

const CRONOMETER_NUTRIENTS: Record<string, NutrientColumn> = {
  fiber: "fiber_g",
  sugars: "sugar_g",
  "added sugars": "added_sugar_g",
  sodium: "sodium_g",
  potassium: "potassium_g",
  calcium: "calcium_g",
  iron: "iron_g",
  magnesium: "magnesium_g",
  zinc: "zinc_g",
  phosphorus: "phosphorus_g",
  copper: "copper_g",
  manganese: "manganese_g",
  selenium: "selenium_g",
  iodine: "iodine_g",
  chromium: "chromium_g",
  molybdenum: "molybdenum_g",
  chloride: "chloride_g",
  cholesterol: "cholesterol_g",
  choline: "choline_g",
  caffeine: "caffeine_g",
  water: "water_g",
  saturated: "fat_saturated_g",
  monounsaturated: "fat_monounsaturated_g",
  polyunsaturated: "fat_polyunsaturated_g",
  "trans-fats": "fat_trans_monoenoic_g",
  "vitamin a": "vitamin_a_g",
  "vitamin c": "vitamin_c_g",
  "vitamin d": "vitamin_d_g",
  "vitamin e": "vitamin_e_g",
  "vitamin k": "vitamin_k_g",
  "b1 (thiamine)": "b1_thiamine_g",
  "b2 (riboflavin)": "b2_riboflavin_g",
  "b3 (niacin)": "b3_niacin_g",
  "b5 (pantothenic acid)": "b5_pantothenic_acid_g",
  "b6 (pyridoxine)": "b6_pyridoxine_g",
  "b12 (cobalamin)": "vitamin_b12_g",
  biotin: "b7_biotin_g",
  folate: "b9_folate_g",
};

// MyFitnessPal names some columns without their unit. Vitamins, calcium and
// iron are a percentage of a daily value there, not an amount, so they are
// left out rather than guessed.
const MYFITNESSPAL_NUTRIENTS: Record<string, { column: NutrientColumn; unit: string }> = {
  fiber: { column: "fiber_g", unit: "g" },
  sugar: { column: "sugar_g", unit: "g" },
  "saturated fat": { column: "fat_saturated_g", unit: "g" },
  "polyunsaturated fat": { column: "fat_polyunsaturated_g", unit: "g" },
  "monounsaturated fat": { column: "fat_monounsaturated_g", unit: "g" },
  "trans fat": { column: "fat_trans_monoenoic_g", unit: "g" },
  cholesterol: { column: "cholesterol_g", unit: "mg" },
  sodium: { column: "sodium_g", unit: "mg" },
  potassium: { column: "potassium_g", unit: "mg" },
};

/** "Calcium (mg)" → name "calcium" and unit "mg"; only the last bracket is a unit. */
function splitUnit(key: string): { name: string; unit: string | null } {
  const match = /^(.*?)\s*\(([^()]*)\)$/.exec(key);
  return match ? { name: match[1]!, unit: match[2]! } : { name: key, unit: null };
}

/** Removes floating-point noise such as 0.23500000000000001. */
const tidy = (value: number) => Number(value.toPrecision(12));

type NutrientReader = { key: string; column: NutrientColumn; factor: number };

function cronometerReaders(keys: string[]): NutrientReader[] {
  return keys.flatMap((key) => {
    const { name, unit } = splitUnit(key);
    const column = CRONOMETER_NUTRIENTS[name];
    if (!column || !unit) return [];
    // 1 IU of vitamin D is 0.025 µg. Vitamin A in IU depends on its source,
    // so it has no single conversion and is left out.
    const factor = name === "vitamin d" && unit === "iu" ? 0.025e-6 : GRAMS_PER_UNIT[unit];
    return factor ? [{ key, column, factor }] : [];
  });
}

function myFitnessPalReaders(keys: string[]): NutrientReader[] {
  return keys.flatMap((key) => {
    const { name, unit } = splitUnit(key);
    const known = MYFITNESSPAL_NUTRIENTS[name];
    const factor = known ? GRAMS_PER_UNIT[unit ?? known.unit] : undefined;
    return known && factor ? [{ key, column: known.column, factor }] : [];
  });
}

/** Where a meal without a time goes on the day; the app groups entries by time. */
export function usualMealTime(meal: string): string {
  const name = meal.toLowerCase();
  if (name.includes("breakfast")) return "08:00";
  if (name.includes("lunch")) return "12:00";
  if (name.includes("dinner") || name.includes("supper")) return "18:00";
  if (name.includes("snack")) return "15:30";
  return "12:00";
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

function readFoodRows(
  records: CsvRecord[],
  options: {
    readers: (keys: string[]) => NutrientReader[];
    energy: string[];
    carbs: string[];
    describe: (record: CsvRecord) => Pick<NutritionHistoryRow, "food_name" | "serving_description"> & { meal: string };
  },
): HistoryFile {
  const nutrition: NutritionHistoryRow[] = [];
  let unreadable = 0;
  const rows = records.map(normalizeRecord);
  const readers = options.readers(Object.keys(rows[0] ?? {}));
  const first = (row: CsvRecord, keys: string[]) => {
    for (const key of keys) if (row[key]?.trim()) return parseNumber(row[key]) ?? Number.NaN;
    return 0;
  };
  for (const row of rows) {
    const date = parseDay(row["date"] ?? row["day"]);
    const calories = first(row, options.energy);
    const protein = first(row, ["protein (g)", "protein"]);
    const carbs = first(row, options.carbs);
    const fat = first(row, ["fat (g)", "fat"]);
    const macros = [protein, carbs, fat];
    // The limits of the food log itself.
    if (!date || !(calories >= 0 && calories <= 10_000) || !macros.every((grams) => grams >= 0 && grams <= 1_000)) {
      unreadable += 1;
      continue;
    }
    const { meal, food_name, serving_description } = options.describe(row);
    const entry: NutritionHistoryRow = {
      log_date: date,
      log_time: parseClock(row["time"]) ?? usualMealTime(meal),
      food_name: food_name.trim().slice(0, 200) || "Food",
      ...(serving_description?.trim() ? { serving_description: serving_description.trim().slice(0, 100) } : {}),
      calories,
      protein_g: protein,
      carbs_g: carbs,
      fat_g: fat,
    };
    for (const { key, column, factor } of readers) {
      const amount = parseNumber(row[key]);
      if (amount !== null && amount >= 0 && amount * factor <= 100_000) entry[column] = tidy(amount * factor);
    }
    nutrition.push(entry);
  }
  return {
    nutrition,
    warnings: unreadable
      ? [`${plural(unreadable, "row has", "rows have")} a date or amount Saker can't read and will be left out.`]
      : [],
  };
}

const ENERGY_COLUMNS = ["energy (kcal)", "calories", "calories (kcal)", "energy"];

/** Cronometer's servings.csv: one row per food. */
export function parseCronometerServings(records: CsvRecord[]): HistoryFile {
  return readFoodRows(records, {
    readers: cronometerReaders,
    energy: ENERGY_COLUMNS,
    carbs: ["carbs (g)", "carbohydrates (g)"],
    describe: (row) => ({
      meal: row["group"] ?? "",
      food_name: row["food name"] ?? "",
      serving_description: row["amount"],
    }),
  });
}

/** MyFitnessPal's Nutrition-Summary: one row per meal, with that meal's totals. */
export function parseMyFitnessPalNutrition(records: CsvRecord[]): HistoryFile {
  const file = readFoodRows(records, {
    readers: myFitnessPalReaders,
    energy: ENERGY_COLUMNS,
    carbs: ["carbohydrates (g)", "carbs (g)", "carbohydrates"],
    describe: (row) => ({ meal: row["meal"] ?? "", food_name: row["meal"]?.trim() || "Meal" }),
  });
  file.warnings.unshift(
    "MyFitnessPal exports each meal's total, not the foods in it, so each meal arrives as one entry.",
  );
  return file;
}

function weightFile(rows: Array<WeightHistoryRow | null>, needsWeightUnit: boolean): HistoryFile {
  const weights = rows.filter((row): row is WeightHistoryRow => row !== null);
  const unreadable = rows.length - weights.length;
  return {
    weights,
    ...(needsWeightUnit ? { needsWeightUnit } : {}),
    warnings: unreadable ? [`${plural(unreadable, "weigh-in", "weigh-ins")} could not be read and will be left out.`] : [],
  };
}

/** Cronometer's biometrics.csv; only its weigh-ins. */
export function parseCronometerBiometrics(records: CsvRecord[]): HistoryFile {
  const rows = records.map(normalizeRecord).filter((row) => /^(body )?weight$/i.test(row["metric"]?.trim() ?? ""));
  return weightFile(
    rows.map((row) => {
      const date = parseDay(row["day"]);
      const value = parseNumber(row["amount"]);
      const unit = /^kgs?$/i.test(row["unit"] ?? "") ? "kg" : /^(lbs?|pounds?)$/i.test(row["unit"] ?? "") ? "lb" : null;
      return date && value !== null && unit ? { date, time: parseClock(row["time"]), value, unit } : null;
    }),
    false,
  );
}

/** MyFitnessPal's Measurement-Summary; its weights have no unit. */
export function parseMyFitnessPalMeasurements(records: CsvRecord[]): HistoryFile {
  const rows = records.map(normalizeRecord).filter((row) => row["weight"]?.trim());
  return weightFile(
    rows.map((row) => {
      const date = parseDay(row["date"]);
      const value = parseNumber(row["weight"]);
      return date && value !== null ? { date, time: null, value, unit: "lb" } : null;
    }),
    true,
  );
}

export type NutritionImportRow = NutritionHistoryRow & { _occurrence: number };

/** Numbers equal rows, so two identical coffees stay two and a second import adds none. */
export function nutritionImportRows(rows: NutritionHistoryRow[]): NutritionImportRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const identity = JSON.stringify(row);
    const occurrence = (seen.get(identity) ?? 0) + 1;
    seen.set(identity, occurrence);
    return { ...row, _occurrence: occurrence };
  });
}

/** Splits rows into batches the database accepts. */
export function importBatches<T>(rows: T[], maxRows = 500, maxBytes = 450 * 1024): T[][] {
  const batches: T[][] = [];
  const encoder = new TextEncoder();
  let batch: T[] = [];
  let bytes = 2;
  for (const row of rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (batch.length && (batch.length >= maxRows || bytes + size > maxBytes)) {
      batches.push(batch);
      batch = [];
      bytes = 2;
    }
    batch.push(row);
    bytes += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export function isCronometerServings(keys: Set<string>): boolean {
  return keys.has("day") && keys.has("food name") && keys.has("amount");
}

export function isCronometerBiometrics(keys: Set<string>): boolean {
  return keys.has("day") && keys.has("metric") && keys.has("amount") && keys.has("unit");
}

/** Any other Cronometer file: daily totals, exercises or notes. */
export function isOtherCronometerFile(keys: Set<string>): boolean {
  return (
    (keys.has("date") && keys.has("energy (kcal)") && (keys.has("completed") || keys.has("group"))) ||
    (keys.has("day") && keys.has("exercise") && keys.has("minutes")) ||
    (keys.has("day") && keys.has("note"))
  );
}

export function isMyFitnessPalNutrition(keys: Set<string>): boolean {
  return keys.has("date") && keys.has("meal") && keys.has("calories") && !keys.has("food name") && !keys.has("food") &&
    (keys.has("sodium (mg)") || keys.has("saturated fat") || keys.has("cholesterol"));
}

export function isMyFitnessPalMeasurements(keys: Set<string>): boolean {
  return keys.has("date") && keys.has("weight") && !keys.has("exercise") && !keys.has("reps") && !keys.has("sets");
}

export function isMyFitnessPalExercise(keys: Set<string>): boolean {
  return keys.has("date") && keys.has("exercise") && keys.has("exercise calories");
}

