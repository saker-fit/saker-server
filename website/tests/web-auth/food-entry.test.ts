import { describe, expect, it } from "vitest";

import {
  amountText,
  catalogOption,
  customOption,
  entryFromCatalog,
  entryFromCustom,
  entryFromEntry,
  mealAt,
  totals,
  type CatalogFood,
  type CustomFood,
  type FoodEntryRow,
} from "@/lib/food/entry";
import { queryWords, rankCatalog } from "@/lib/food/search";
import { getZonedInstantIso } from "@/lib/plans/planDates";

const egg: CatalogFood = {
  catalog_id: "fdc:1",
  name: "Egg, whole, raw",
  default_portion_id: 12,
  nutrients: { calories: 143, protein_g: 12.6, carbs_g: 0.7, fat_g: 9.5, sodium_g: 0.142 },
  portions: [
    { portion_id: 11, amount: 1, unit: "cup", modifier: null, description: "1 cup", gram_weight: 243 },
    { portion_id: 12, amount: 2, unit: "large", modifier: null, description: "2 large", gram_weight: 100 },
  ],
};
const shake: CustomFood = {
  id: 4, food_name: "Shake", brand: "Mine", barcode: null, serving_size_g: 40, serving_description: "1 scoop",
  calories: 160, protein_g: 30, carbs_g: 4, fat_g: 2,
};

describe("food entries", () => {
  it("stores one unit of a catalog food and how many of it", () => {
    // The default portion comes first, offered per single egg although the catalog lists two.
    expect(catalogOption(egg).units.map((unit) => unit.label)).toEqual(["1 large (50 g)", "1 cup (243 g)", "grams"]);
    expect(entryFromCatalog(egg, "p12", 2)).toMatchObject({
      calories: 71.5, protein_g: 6.3, sodium_g: 0.071, quantity: 2, quantity_unit: "serving", serving_size_g: 50, serving_basis: "serving",
      log_source: "usda_fdc", nutrition_per_100g: { calories: 143 },
    });
    expect(entryFromCatalog(egg, "g", 150)).toMatchObject({ calories: 1.43, quantity: 150, quantity_unit: "g", serving_basis: "per_100g" });
    expect(entryFromCatalog(egg, "p99", 1)).toBeNull();
  });

  it("weighs a custom food only when its serving has a weight", () => {
    expect(customOption(shake).units.map((unit) => unit.id)).toEqual(["serving", "g"]);
    expect(entryFromCustom(shake, "g", 20)).toMatchObject({ calories: 4, quantity: 20, quantity_unit: "g" });
    expect(entryFromCustom({ ...shake, serving_size_g: null }, "g", 20)).toBeNull();
  });

  it("copies an imported entry as the person's own, without its identity", () => {
    const row: FoodEntryRow = {
      id: 9, food_name: "Oats", brand: null, logged_at: "2026-12-01T15:00:00Z", calories: 380, protein_g: 13, carbs_g: 60, fat_g: 7,
      quantity: 1, quantity_unit: "serving", serving_size_g: null, serving_description: "80 g", log_source: "cronometer_import",
      is_verified: true, sync_id: "abc", external_id: "x",
    };
    const copy = entryFromEntry(row, 2);
    expect(copy).toMatchObject({ food_name: "Oats", calories: 380, quantity: 2, log_source: "manual" });
    for (const column of ["id", "logged_at", "sync_id", "external_id", "is_verified"]) expect(copy).not.toHaveProperty(column);
  });

  it("adds up a day and words amounts", () => {
    expect(totals([{ calories: 71.5, protein_g: 6, carbs_g: 0, fat_g: 5, quantity: 2 }, { calories: 1.3, protein_g: 0, carbs_g: 0.28, fat_g: 0, quantity: 150 }]).calories).toBeCloseTo(338);
    expect(amountText({ quantity: 150, quantity_unit: "g", serving_description: "100 g", serving_size_g: 100 })).toBe("150 g");
    expect(amountText({ quantity: 1, quantity_unit: "serving", serving_description: "1 large", serving_size_g: 50 })).toBe("1 large (50 g)");
    expect(amountText({ quantity: 2, quantity_unit: "serving", serving_description: null, serving_size_g: null })).toBe("2 × serving");
    expect([1, 2, 11, 14, 22].map(mealAt)).toEqual(["Night meal", "Breakfast", "Lunch", "Dinner", "Night meal"]);
  });
});

describe("food search", () => {
  it("folds case, accents and plurals, and keeps wildcards out of the filter", () => {
    expect(queryWords("Jalapeño EGGS, 100%_")).toEqual(["jalapeno", "egg", "100"]);
  });

  it("puts foods that start with the word first, then shorter names, once each", () => {
    const row = (catalog_id: string, name: string) => ({ catalog_id, name, search_text: name.toLowerCase(), nutrients: {}, default_portion_id: null });
    const plain = row("a", "Rice, cooked");
    expect(rankCatalog([row("b", "Fried rice"), row("c", "Rice, white, long-grain"), plain, plain], ["rice"]).map((food) => food.catalog_id)).toEqual(["a", "c", "b"]);
  });
});

describe("local times", () => {
  it("finds the instant of a wall-clock time on both sides of a clock change", () => {
    expect(getZonedInstantIso("2026-03-07", "08:00", "America/New_York")).toBe("2026-03-07T13:00:00.000Z");
    expect(getZonedInstantIso("2026-03-08", "08:00", "America/New_York")).toBe("2026-03-08T12:00:00.000Z");
    expect(getZonedInstantIso("2026-12-22", "23:30", "America/Phoenix")).toBe("2026-12-23T06:30:00.000Z");
  });
});
