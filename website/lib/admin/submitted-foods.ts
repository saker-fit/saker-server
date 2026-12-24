import "server-only";

import { createGuardedAdminClient } from "./client";

/** Most submissions shown at once. The oldest come first, so deciding them brings up the rest. */
export const SUBMITTED_FOODS_SHOWN = 50;

const COLUMNS =
  "barcode, name, brand, calories_100g, protein_100g, carbs_100g, fat_100g, serving_size_g, serving_description, created_by, created_at, last_synced";

export interface SubmittedFood {
  barcode: string;
  name: string;
  brand: string | null;
  calories_100g: number | null;
  protein_100g: number | null;
  carbs_100g: number | null;
  fat_100g: number | null;
  serving_size_g: number | null;
  serving_description: string | null;
  created_by: string | null;
  created_at: string;
  last_synced: string;
}

/**
 * Foods people typed in and submitted for review ("Submit to Saker for
 * Review" in the app) that nobody has decided yet. When Saker's server finds
 * the product in Open Food Facts itself, it takes the mark away.
 */
export async function loadSubmittedFoods(): Promise<{ foods: SubmittedFood[]; waiting: number }> {
  const supabase = await createGuardedAdminClient();
  const { data, count, error } = await supabase
    .from("food_cache")
    .select(COLUMNS, { count: "exact" })
    .eq("is_manual_contribution", true)
    .eq("is_verified", false)
    .eq("is_quarantined", false)
    .order("created_at", { ascending: true })
    .order("barcode", { ascending: true })
    .limit(SUBMITTED_FOODS_SHOWN);
  if (error) throw new Error("Submitted foods are temporarily unavailable.");
  const foods = (data ?? []) as SubmittedFood[];
  return { foods, waiting: count ?? foods.length };
}

export interface ServingNumbers {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
}

/** The numbers for one serving, as on the label; null when no serving weight was given. */
export function perServing(food: SubmittedFood): ServingNumbers | null {
  const grams = food.serving_size_g;
  if (!grams || grams <= 0) return null;
  const scale = (value: number | null) => (value === null ? null : (value * grams) / 100);
  return {
    calories: scale(food.calories_100g),
    protein: scale(food.protein_100g),
    carbs: scale(food.carbs_100g),
    fat: scale(food.fat_100g),
  };
}
