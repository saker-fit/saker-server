/**
 * What the website writes to and reads from the food log. The app's rule: the
 * nutrient columns hold ONE unit of the entry, and `quantity` says how many.
 * So 150 g of rice is stored per gram with quantity 150, and two eggs per egg
 * with quantity 2.
 */

export const MACRO_COLUMNS = ["calories", "protein_g", "carbs_g", "fat_g"] as const;

/** The closed set the database accepts in the nutrition snapshots. */
const SNAPSHOT_COLUMNS = [
  ...MACRO_COLUMNS, "fiber_g", "sugar_g", "added_sugar_g", "iron_g", "vitamin_d_g", "calcium_g", "magnesium_g",
  "potassium_g", "vitamin_b12_g",
] as const;

export const NUTRIENT_COLUMNS = [
  ...SNAPSHOT_COLUMNS, "caffeine_g", "vitamin_a_g", "b1_thiamine_g", "b2_riboflavin_g", "b3_niacin_g",
  "b5_pantothenic_acid_g", "b6_pyridoxine_g", "b7_biotin_g", "b9_folate_g", "vitamin_c_g", "vitamin_e_g",
  "vitamin_k_g", "chloride_g", "cholesterol_g", "choline_g", "chromium_g", "copper_g", "fat_unsaturated_g",
  "fat_monounsaturated_g", "fat_polyunsaturated_g", "fat_saturated_g", "fat_trans_monoenoic_g", "iodine_g",
  "manganese_g", "molybdenum_g", "phosphorus_g", "selenium_g", "sodium_g", "water_g", "zinc_g",
] as const;

/** Everything a copy of an entry keeps besides its nutrients. */
const DETAIL_COLUMNS = [
  "food_name", "brand", "barcode", "serving_size_g", "serving_description", "serving_basis", "nutrition_per_100g",
  "serving_nutrition", "quantity", "quantity_unit", "nutriscore_grade", "nova_group", "icon_category",
  "image_front_small_url", "is_verified", "log_source",
] as const;

export const ENTRY_COLUMNS = ["id", "logged_at", ...DETAIL_COLUMNS, ...NUTRIENT_COLUMNS].join(", ");

export type Macros = { calories: number; protein_g: number; carbs_g: number; fat_g: number };
type Values = Record<string, number>;

export type FoodEntryRow = Macros & {
  id: number;
  food_name: string;
  brand: string | null;
  logged_at: string;
  quantity: number;
  quantity_unit: string;
  serving_size_g: number | null;
  serving_description: string | null;
  log_source: string;
  [column: string]: unknown;
};

export type NewEntry = Record<string, unknown> & Macros & { food_name: string; quantity: number };

export type CatalogPortion = { portion_id: number; amount: number; unit: string; modifier: string | null; description: string; gram_weight: number };
export type CatalogFood = { catalog_id: string; name: string; default_portion_id: number | null; nutrients: Values; portions: CatalogPortion[] };
export type CustomFood = Macros & {
  id: number; food_name: string; brand: string | null; barcode: string | null;
  serving_size_g: number | null; serving_description: string | null; [column: string]: unknown;
};

/** Which stored food an amount refers to; the server reads the food itself. */
export type FoodRef = { kind: "catalog"; id: string } | { kind: "custom"; id: number } | { kind: "entry"; id: number };
export type FoodUnit = { id: string; label: string; perUnit: Macros };
export type FoodOption = { ref: FoodRef; name: string; detail: string; units: FoodUnit[]; amount: number };

/** The database's own limits. */
export const MAX_QUANTITY = 1000;
export const MAX_CALORIES = 10_000;
export const MAX_MACRO_GRAMS = 1000;

/** Entries a health sync or an import owns; a copy of one is the person's own. */
const FOREIGN_SOURCES = new Set(["health_connect", "apple_health", "macrofactor_import", "cronometer_import", "myfitnesspal_import"]);

/** The phone's health data puts these back, so only the app that wrote them can change them. */
export const isHealthSynced = (source: string) => source === "health_connect" || source === "apple_health";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const macrosOf = (values: Record<string, unknown>): Macros => ({
  calories: finite(values.calories) ? values.calories : 0,
  protein_g: finite(values.protein_g) ? values.protein_g : 0,
  carbs_g: finite(values.carbs_g) ? values.carbs_g : 0,
  fat_g: finite(values.fat_g) ? values.fat_g : 0,
});

function scaled(values: Record<string, unknown>, factor: number): Values {
  return Object.fromEntries(
    NUTRIENT_COLUMNS.flatMap((column) => (finite(values[column]) ? [[column, (values[column] as number) * factor]] : [])),
  );
}

const snapshot = (values: Values): Values =>
  Object.fromEntries(SNAPSHOT_COLUMNS.flatMap((column) => (finite(values[column]) ? [[column, values[column]!]] : [])));

export function totals(entries: ReadonlyArray<Macros & { quantity: number }>): Macros {
  const sum = (column: keyof Macros) => entries.reduce((total, entry) => total + entry[column] * entry.quantity, 0);
  return { calories: sum("calories"), protein_g: sum("protein_g"), carbs_g: sum("carbs_g"), fat_g: sum("fat_g") };
}

/** "1 large" for one; a portion the catalog gives as "2 slices" is offered per slice. */
function portionLabel(portion: CatalogPortion): string {
  if (portion.amount === 1) return portion.description.trim();
  const modifier = portion.modifier?.trim();
  return `1 ${portion.unit}${modifier ? `, ${modifier}` : ""}`;
}

function offeredPortions(food: CatalogFood) {
  const seen = new Set<string>();
  return [...food.portions]
    .sort((a, b) => Number(b.portion_id === food.default_portion_id) - Number(a.portion_id === food.default_portion_id))
    .map((portion) => ({ id: `p${portion.portion_id}`, label: portionLabel(portion), grams: portion.gram_weight / portion.amount }))
    .filter((portion) => portion.grams > 0 && Number.isFinite(portion.grams) && !seen.has(portion.label) && seen.add(portion.label));
}

const grams = (value: number) => `${Number(value.toFixed(1))} g`;

export function catalogOption(food: CatalogFood): FoodOption {
  const portions = offeredPortions(food).map((portion) => ({
    id: portion.id,
    label: `${portion.label} (${grams(portion.grams)})`,
    perUnit: macrosOf(scaled(food.nutrients, portion.grams / 100)),
  }));
  return {
    ref: { kind: "catalog", id: food.catalog_id },
    name: food.name,
    detail: `${Math.round(macrosOf(food.nutrients).calories)} kcal per 100 g`,
    units: [...portions, { id: "g", label: "grams", perUnit: macrosOf(scaled(food.nutrients, 0.01)) }],
    amount: portions.length ? 1 : 100,
  };
}

export function customOption(food: CustomFood): FoodOption {
  const size = food.serving_size_g;
  const serving = food.serving_description?.trim() || "serving";
  return {
    ref: { kind: "custom", id: food.id },
    name: food.food_name,
    detail: ["Your food", food.brand].filter(Boolean).join(" · "),
    units: [
      { id: "serving", label: size && size > 0 && !/\bg\b/.test(serving) ? `${serving} (${grams(size)})` : serving, perUnit: macrosOf(food) },
      ...(size && size > 0 ? [{ id: "g", label: "grams", perUnit: macrosOf(scaled(food, 1 / size)) }] : []),
    ],
    amount: 1,
  };
}

/** What one unit of a logged entry is called. */
function unitLabel(entry: Pick<FoodEntryRow, "quantity_unit" | "serving_description" | "serving_size_g">): string {
  if (entry.quantity_unit !== "serving" && entry.quantity_unit !== "serving(s)") return entry.quantity_unit.replace("_", " ");
  const described = entry.serving_description?.trim();
  if (!described) return entry.serving_size_g ? `serving (${grams(entry.serving_size_g)})` : "serving";
  return entry.serving_size_g && !/\bg\b/.test(described) ? `${described} (${grams(entry.serving_size_g)})` : described;
}

export function amountText(entry: Pick<FoodEntryRow, "quantity" | "quantity_unit" | "serving_description" | "serving_size_g">): string {
  const label = unitLabel(entry);
  const quantity = Number(entry.quantity.toFixed(2));
  if (entry.quantity_unit !== "serving" && entry.quantity_unit !== "serving(s)") return `${quantity} ${label}`;
  return quantity === 1 && /^\d/.test(label) ? label : `${quantity} × ${label}`;
}

export function entryOption(entry: FoodEntryRow): FoodOption {
  return {
    ref: { kind: "entry", id: entry.id },
    name: entry.food_name,
    detail: ["Logged before", entry.brand].filter(Boolean).join(" · "),
    units: [{ id: "same", label: unitLabel(entry), perUnit: macrosOf(entry) }],
    amount: entry.quantity,
  };
}

/** The entry for an amount of a catalog food, or null for a unit it does not have. */
export function entryFromCatalog(food: CatalogFood, unitId: string, quantity: number): NewEntry | null {
  const per100g = scaled(food.nutrients, 1);
  const base = { food_name: food.name.slice(0, 200), log_source: "usda_fdc", is_verified: true, nutrition_per_100g: snapshot(per100g), quantity };
  if (unitId === "g") {
    const perGram = scaled(food.nutrients, 0.01);
    return { ...base, ...perGram, ...macrosOf(perGram), quantity_unit: "g", serving_size_g: 100, serving_description: "100 g", serving_basis: "per_100g" };
  }
  const portion = offeredPortions(food).find((candidate) => candidate.id === unitId);
  if (!portion) return null;
  const perPortion = scaled(food.nutrients, portion.grams / 100);
  return {
    ...base, ...perPortion, ...macrosOf(perPortion), quantity_unit: "serving", serving_size_g: portion.grams,
    serving_description: portion.label, serving_basis: "serving", serving_nutrition: snapshot(perPortion),
  };
}

export function entryFromCustom(food: CustomFood, unitId: string, quantity: number): NewEntry | null {
  const size = food.serving_size_g;
  if (unitId !== "serving" && !(unitId === "g" && size && size > 0)) return null;
  const values = scaled(food, unitId === "g" ? 1 / (size as number) : 1);
  return {
    ...values, ...macrosOf(values), food_name: food.food_name, brand: food.brand, barcode: food.barcode, log_source: "custom",
    serving_size_g: size, serving_description: food.serving_description, serving_basis: "serving",
    quantity, quantity_unit: unitId === "g" ? "g" : "serving",
  };
}

/** A new entry with an earlier one's food and nutrition, and none of its identity. */
export function entryFromEntry(entry: FoodEntryRow, quantity = entry.quantity): NewEntry {
  const copy: Record<string, unknown> = {};
  for (const column of [...DETAIL_COLUMNS, ...NUTRIENT_COLUMNS]) if (entry[column] != null) copy[column] = entry[column];
  if (FOREIGN_SOURCES.has(entry.log_source.trim().toLowerCase())) {
    copy.log_source = "manual";
    delete copy.is_verified;
  }
  return { ...copy, ...macrosOf(entry), food_name: entry.food_name, quantity };
}

/** The meal the app would put an entry in, from its local hour. */
export const MEALS = ["Breakfast", "Lunch", "Dinner", "Night meal"] as const;
export type Meal = (typeof MEALS)[number];
export function mealAt(hour: number): Meal {
  if (hour >= 2 && hour < 11) return "Breakfast";
  if (hour >= 11 && hour < 14) return "Lunch";
  if (hour >= 14 && hour < 22) return "Dinner";
  return "Night meal";
}
