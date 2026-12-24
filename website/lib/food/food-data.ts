import "server-only";

import { loadBodyPreferences } from "@/lib/body/body-data";
import { activePlanForWeb, addDays, fixedTargetsForDays, type GoalPlan, type GoalTarget, type TargetSource } from "@/lib/body/model";
import { getDateStringInTimeZone, getZonedDayStartIso } from "@/lib/plans/planDates";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import {
  ENTRY_COLUMNS,
  MEALS,
  amountText,
  entryOption,
  isHealthSynced,
  mealAt,
  totals,
  type FoodEntryRow,
  type FoodOption,
  type Macros,
  type Meal,
} from "./entry";

type Client = { from: (table: string) => any };

export type DiaryEntry = Macros & {
  id: number;
  name: string;
  brand: string | null;
  /** Local time, "8:15 AM". */
  time: string;
  amount: string;
  quantity: number;
  /** A health app owns it and would put it back, so it is changed there. */
  readOnly: boolean;
};

export type FoodDay = {
  date: string;
  today: string;
  timeZone: string;
  enabled: boolean;
  /** null when the entries could not be read. */
  meals: Array<{ meal: Meal; entries: DiaryEntry[]; calories: number }> | null;
  totals: Macros;
  targets: { source: TargetSource; calories: number | null; protein: number | null; carbs: number | null; fat: number | null } | null;
  recent: FoodOption[];
};

const MAX_ENTRIES = 500;

/** The entries of one local day, oldest first. */
export async function readDayEntries(client: Client, userId: string, date: string, timeZone: string): Promise<FoodEntryRow[]> {
  const response = await client.from("food_logs").select(ENTRY_COLUMNS).eq("user_id", userId)
    .gte("logged_at", getZonedDayStartIso(date, timeZone)).lt("logged_at", getZonedDayStartIso(addDays(date, 1), timeZone))
    .order("logged_at", { ascending: true }).order("id", { ascending: true }).limit(MAX_ENTRIES);
  if (response.error) throw response.error;
  return response.data ?? [];
}

/** The latest entry of each food, newest first; with `words`, only foods whose name has them all. */
export async function readLoggedFoods(client: Client, userId: string, words: string[], limit: number): Promise<FoodOption[]> {
  let query = client.from("food_logs").select(ENTRY_COLUMNS).eq("user_id", userId);
  for (const word of words) query = query.ilike("food_name", `%${word}%`);
  const response = await query.order("logged_at", { ascending: false }).order("id", { ascending: false }).limit(150);
  if (response.error) throw response.error;
  const latest = new Map<string, FoodEntryRow>();
  for (const row of (response.data ?? []) as FoodEntryRow[]) {
    const key = `${row.food_name.trim().toLowerCase()}|${row.brand?.trim().toLowerCase() ?? ""}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  return [...latest.values()].slice(0, limit).map(entryOption);
}

async function readTargets(client: Client, userId: string, date: string): Promise<NonNullable<FoodDay["targets"]>> {
  const [plans, preferences] = await Promise.all([
    client.from("nutrition_goal_plans").select("id, mode, start_date, is_active").eq("user_id", userId).eq("is_active", true),
    client.from("nutrition_goal_preferences").select("follow_builder_plan").eq("user_id", userId).limit(1),
  ]);
  if (plans.error) throw plans.error;
  const plan = activePlanForWeb((plans.data ?? []) as Array<GoalPlan & { id: number }>, preferences.data?.[0]?.follow_builder_plan ?? null);
  let rows: GoalTarget[] = [];
  if (plan && !(plan.mode ?? "").startsWith("builder")) {
    const targets = await client.from("nutrition_goal_targets").select("day_index, calorie_target, protein_g, carbs_g, fat_g")
      .eq("plan_id", plan.id).eq("user_id", userId).order("day_index", { ascending: true });
    if (targets.error) throw targets.error;
    rows = targets.data ?? [];
  }
  const fixed = fixedTargetsForDays(plan, rows, [date]);
  return { source: fixed.source, calories: fixed.calories[0] ?? null, protein: fixed.protein, carbs: fixed.carbs, fat: fixed.fat };
}

async function orNull<T>(section: string, read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    reportDiagnostic(section, "failed", error);
    return null;
  }
}

/** `requested` is the day in the address; anything but a real day up to today shows today. */
export async function loadFoodDay(client: Client, userId: string, requested: string | null, now = new Date()): Promise<FoodDay> {
  const { timeZone, nutritionEnabled } = await loadBodyPreferences(client as Parameters<typeof loadBodyPreferences>[0], userId);
  const today = getDateStringInTimeZone(now, timeZone);
  const date = requested && requested <= today ? requested : today;
  const none: Macros = { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
  if (!nutritionEnabled) return { date, today, timeZone, enabled: false, meals: null, totals: none, targets: null, recent: [] };

  const [entries, targets, recent] = await Promise.all([
    orNull("food.day", readDayEntries(client, userId, date, timeZone)),
    orNull("food.targets", readTargets(client, userId, date)),
    orNull("food.recent", readLoggedFoods(client, userId, [], 12)),
  ]);

  const hourOf = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" });
  const timeOf = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const byMeal = new Map<Meal, FoodEntryRow[]>(MEALS.map((meal) => [meal, []]));
  for (const row of entries ?? []) byMeal.get(mealAt(Number(hourOf.format(new Date(row.logged_at)))))!.push(row);

  return {
    date,
    today,
    timeZone,
    enabled: true,
    meals: entries && [...byMeal].filter(([, rows]) => rows.length).map(([meal, rows]) => ({
      meal,
      calories: totals(rows).calories,
      entries: rows.map((row) => ({
        ...totals([row]),
        id: row.id,
        name: row.food_name,
        brand: row.brand,
        time: timeOf.format(new Date(row.logged_at)),
        amount: amountText(row),
        quantity: row.quantity,
        readOnly: isHealthSynced(row.log_source),
      })),
    })),
    totals: entries ? totals(entries) : none,
    targets,
    recent: recent ?? [],
  };
}
