import { z } from 'zod';
import { opsPage, opsPageRange } from './pagination';
import { createGuardedAdminClient } from "./client";

export interface FlaggedFoodSummary {
  barcode: string;
  food_name: string | null;
  food_brand: string | null;
  is_verified: boolean;
  flag_count: number;
  first_flagged_at: string;
  last_flagged_at: string;
  review_status: string | null;
}

export interface FoodCacheRecord {
  barcode: string;
  name: string;
  brand: string | null;
  is_manual_contribution: boolean;
  image_url: string | null;
  nova_group: number | null;
  nutriscore_grade: string | null;
  calories_100g: number | null;
  protein_100g: number | null;
  carbs_100g: number | null;
  fat_100g: number | null;
  fiber_100g: number | null;
  sodium_100g: number | null;
  potassium_100g: number | null;
  iron_100g: number | null;
  calcium_100g: number | null;
  serving_size_g: number | null;
  serving_description: string | null;
  sugar_100g: number | null;
  added_sugar_100g: number | null;
  magnesium_100g: number | null;
  vitamin_d_100g: number | null;
  vitamin_b12_100g: number | null;
  is_verified: boolean;
  created_at: string;
  last_synced: string;
}

export interface FoodFlagRecord {
  id: string;
  barcode: string;
  user_id: string;
  reason: string;
  details: string | null;
  created_at: string;
}

export interface FoodFlagReviewRecord {
  barcode: string;
  status: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

/** Typed server-only aggregate: no raw SQL or silently truncated client grouping. */
export async function getFlaggedFoodsSummary(filters: {
  search?: string; status?: string; page?: number;
}): Promise<FlaggedFoodSummary[]> {
  const input = z.object({
    search: z.string().trim().max(100).default(''),
    status: z.enum(['', 'open', 'resolved', 'ignored']).default(''),
    page: z.number().int().min(1).max(1000000),
  }).parse({ search: filters.search, status: filters.status, page: opsPage(filters.page) });
  const { data, error } = await (await createGuardedAdminClient()).rpc('admin_flagged_foods_summary', {
    p_search: input.search || null, p_status: input.status || null, p_page: input.page,
  });
  if (error) throw new Error('Flagged-food summaries are unavailable. Retry after the server summary contract is ready.');
  const timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
  const rows = z.array(z.strictObject({
    barcode: z.string().min(1), food_name: z.string().nullable(), food_brand: z.string().nullable(),
    is_verified: z.boolean(), flag_count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    first_flagged_at: timestamp, last_flagged_at: timestamp, review_status: z.string().min(1),
  })).max(51).parse(data);
  return rows.map(row => ({ ...row, food_name: row.food_name ?? null, food_brand: row.food_brand ?? null }));
}
/**
 * Fetch full food_cache record for a barcode.
 */
export async function getFoodCacheByBarcode(barcode: string): Promise<FoodCacheRecord | null> {
  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("food_cache")
    .select("*")
    .eq("barcode", barcode)
    .maybeSingle();

  if (error) {
    throw new Error("Food cache is temporarily unavailable.");
  }

  return data as FoodCacheRecord | null;
}

/**
 * Fetch raw flag history for a barcode.
 */
function readOptionalDetails(row: object): string | null {
  const details = (row as { details?: unknown }).details;
  return typeof details === "string" ? details : null;
}

export async function getFoodFlagsByBarcode(barcode: string, page = 1): Promise<FoodFlagRecord[]> {
  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("food_flags")
    .select("*")
    .eq("barcode", barcode)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(...opsPageRange(page));

  if (error) {
    throw new Error("Food flag history is temporarily unavailable.");
  }

  // The authoritative legacy table has no details column; preserve it if a later schema adds it.
  return (data ?? []).map(row => ({ id: row.id, barcode: row.barcode, user_id: row.user_id, reason: row.reason ?? "", details: readOptionalDetails(row), created_at: row.created_at }));
}

/**
 * Fetch the review record for a barcode.
 */
export async function getFoodFlagReview(barcode: string): Promise<FoodFlagReviewRecord | null> {
  const supabase = await createGuardedAdminClient();
  const { data, error } = await supabase
    .from("food_flag_reviews")
    .select("barcode, status, reviewed_by, reviewed_at, notes, created_at, updated_at")
    .eq("barcode", barcode)
    .maybeSingle();

  if (error) {
    throw new Error("Food flag review is temporarily unavailable.");
  }

  return data as FoodFlagReviewRecord | null;
}

/**
 * Count of unresolved (open) flagged barcodes for the dashboard.
 */
export async function getOpenFlaggedFoodCount(): Promise<number> {
  const { data, error } = await (await createGuardedAdminClient()).rpc("admin_open_flagged_food_count");
  if (error) throw new Error("Open flagged-food count is temporarily unavailable.");
  return z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(data);
}
