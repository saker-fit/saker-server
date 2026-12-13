import { readAllRowsResponse } from "../data/pagination.ts";
import { reportDiagnostic } from "../security/diagnostics.ts";
import { rpcByName } from "../supabase/typed.ts";
import { dailyNutrition, type DailyNutrition } from "./model.ts";

type Client = { from: (table: string) => any; rpc?: unknown };

/** The database function refuses a longer range (22023). */
const MAX_DAYS_PER_CALL = 400;

/**
 * Food intake per local day, for `days` (oldest first, consecutive).
 *
 * The database's get_my_nutrition_days(p_from, p_to) is the one rule for
 * which day a food entry belongs to (the same as the app's). Until that
 * function is on the database, the entries are read and grouped here by the
 * profile's time zone, as before. Null when neither could be read.
 */
export async function loadNutritionDays(input: { client: Client; userId: string; days: readonly string[]; timeZone: string }): Promise<DailyNutrition | null> {
  const { client, userId, days, timeZone } = input;
  const from = days[0];
  const to = days[days.length - 1];
  try {
    if (typeof client.rpc !== "function") throw Object.assign(new Error("no rpc"), { code: "PGRST202" });
    // The function answers at most 400 days at a time; a longer range is asked for in pieces.
    const listed: unknown[] = [];
    for (let start = 0; start < days.length; start += MAX_DAYS_PER_CALL) {
      const piece = days.slice(start, start + MAX_DAYS_PER_CALL);
      const { data, error } = await rpcByName(client, "get_my_nutrition_days", { p_from: piece[0], p_to: piece[piece.length - 1] });
      if (error) {
        if (error.code === "PGRST202" || error.code === "42883") throw Object.assign(new Error("missing"), { code: "PGRST202" });
        throw error;
      }
      const piecesDays = (data as { days?: unknown } | null)?.days;
      if (!Array.isArray(piecesDays)) {
        reportDiagnostic("body.nutrition_days", "invalid", null);
        return null;
      }
      listed.push(...piecesDays);
    }
    const parsed = parseNutritionDays({ days: listed }, days);
    if (parsed) return parsed;
    reportDiagnostic("body.nutrition_days", "invalid", null);
    return null;
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "PGRST202") {
      reportDiagnostic("body.nutrition_days", "failed", error);
      return null;
    }
  }

  // Fallback: entries a day wide on each side, then bucketed by the profile's day.
  const shift = (key: string, by: number) => new Date(Date.parse(`${key}T00:00:00.000Z`) + by * 86_400_000).toISOString();
  const response = await readAllRowsResponse(() =>
    client.from("food_logs").select("id, logged_at, quantity, calories, protein_g, carbs_g, fat_g").eq("user_id", userId)
      .gte("logged_at", shift(from, -1)).lt("logged_at", shift(to, 2)).order("logged_at", { ascending: true }).order("id", { ascending: true }));
  if (response.error) {
    reportDiagnostic("body.read", "failed", response.error);
    return null;
  }
  return dailyNutrition(response.data ?? [], days, timeZone);
}

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The function's days, aligned to `days`; a day it does not list had no entries (null, not zero). */
export function parseNutritionDays(raw: unknown, days: readonly string[]): DailyNutrition | null {
  const list = (raw as { days?: unknown } | null)?.days;
  if (!Array.isArray(list)) return null;
  const byDate = new Map<string, { calories: number | null; protein: number | null; carbs: number | null; fat: number | null }>();
  for (const day of list as Array<Record<string, unknown>>) {
    if (typeof day?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day.date)) return null;
    byDate.set(day.date, { calories: number(day.calories), protein: number(day.protein_g), carbs: number(day.carbs_g), fat: number(day.fat_g) });
  }
  const pick = (field: "calories" | "protein" | "carbs" | "fat") => days.map((key) => byDate.get(key)?.[field] ?? null);
  return { calories: pick("calories"), protein: pick("protein"), carbs: pick("carbs"), fat: pick("fat") };
}
