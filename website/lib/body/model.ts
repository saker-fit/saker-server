/**
 * Pure helpers for the Body page: weight, energy, macros and recovery over a
 * date range. Everything here reads values the app already stored. Nothing is
 * re-derived: expenditure, trend weight and confidence come from tdee_history
 * as written by the app, and a calorie target is shown only when the plan
 * stores a fixed one.
 */

export const BODY_RANGES = [30, 90, 364] as const;
export type BodyRange = (typeof BODY_RANGES)[number];
export const DEFAULT_BODY_RANGE: BodyRange = 90;

export type WeightUnit = "kg" | "lb";
export type Bucket = "day" | "week";
export type Values = Array<number | null>;

const LB_PER_KG = 2.2046226218;
const DAY_MS = 86_400_000;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function parseBodyRange(value: unknown): BodyRange {
  const number = typeof value === "string" ? Number(value) : NaN;
  return (BODY_RANGES as readonly number[]).includes(number) ? (number as BodyRange) : DEFAULT_BODY_RANGE;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone; null for an unreadable instant. */
export function dayKey(instant: string | Date | null | undefined, timeZone: string): string | null {
  if (!instant) return null;
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return null;
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    } catch {
      formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
    }
    formatters.set(timeZone, formatter);
  }
  return formatter.format(date);
}

export function addDays(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(fromKey: string, toKey: string): number {
  const parse = (key: string) => {
    const [year, month, day] = key.split("-").map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((parse(toKey) - parse(fromKey)) / DAY_MS);
}

/** `count` consecutive day keys ending on `endKey`, oldest first. */
export function dayKeysEnding(endKey: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => addDays(endKey, index - (count - 1)));
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function mean(values: ReadonlyArray<number | null | undefined>): number | null {
  const present = values.filter(finite);
  return present.length ? present.reduce((sum, value) => sum + value, 0) / present.length : null;
}

export function lastValue(values: Values): number | null {
  for (let index = values.length - 1; index >= 0; index--) if (finite(values[index])) return values[index];
  return null;
}

export function firstValue(values: Values): number | null {
  return values.find(finite) ?? null;
}

export function countPresent(values: Values): number {
  return values.filter(finite).length;
}

export function weightInUnit(kg: number | null, unit: WeightUnit): number | null {
  if (!finite(kg)) return null;
  return unit === "lb" ? kg * LB_PER_KG : kg;
}

/**
 * Mean weight per local day, in kilograms.
 *
 * A weight typed into the app is also copied into the phone's health data and
 * comes back as a second row. As in the app and the calendar, a manual entry
 * and a health-data entry with the same value on the same day count once.
 */
export function dailyWeights(
  logs: ReadonlyArray<{ weight_kg?: number | null; logged_at?: string | null; log_source?: string | null }>,
  days: readonly string[],
  timeZone: string,
): Values {
  const byDay = new Map<string, Map<string, { value: number; sources: Set<string>; count: number }>>();
  for (const log of logs) {
    const key = dayKey(log.logged_at, timeZone);
    if (!key || !finite(log.weight_kg) || log.weight_kg <= 0) continue;
    const sameValue = log.weight_kg.toFixed(1);
    const day = byDay.get(key) ?? new Map();
    const group = day.get(sameValue) ?? { value: log.weight_kg, sources: new Set<string>(), count: 0 };
    group.sources.add(log.log_source ?? "unknown");
    group.count += 1;
    day.set(sameValue, group);
    byDay.set(key, day);
  }
  return days.map((day) => {
    const values: number[] = [];
    for (const group of byDay.get(day)?.values() ?? []) {
      const mirrored = group.sources.has("manual") && group.sources.has("health_connect");
      for (let index = 0; index < (mirrored ? 1 : group.count); index++) values.push(group.value);
    }
    return mean(values);
  });
}

export interface DailyNutrition {
  calories: Values;
  protein: Values;
  carbs: Values;
  fat: Values;
}

/**
 * Intake per local day. A day with no entries is null, not zero: nothing was
 * logged, which is different from eating nothing, and it stays out of averages.
 *
 * A food entry stores its nutrients per unit plus a quantity (113 g of
 * something stored per gram, 1.5 servings of something stored per serving),
 * and the app always counts value × quantity. A missing quantity counts as 1.
 */
export function dailyNutrition(
  logs: ReadonlyArray<{
    logged_at?: string | null;
    quantity?: number | null;
    calories?: number | null;
    protein_g?: number | null;
    carbs_g?: number | null;
    fat_g?: number | null;
  }>,
  days: readonly string[],
  timeZone: string,
): DailyNutrition {
  const totals = new Map<string, { calories: number; protein: number; carbs: number; fat: number }>();
  for (const log of logs) {
    const key = dayKey(log.logged_at, timeZone);
    if (!key) continue;
    const day = totals.get(key) ?? { calories: 0, protein: 0, carbs: 0, fat: 0 };
    const quantity = finite(log.quantity) && log.quantity >= 0 ? log.quantity : 1;
    day.calories += finite(log.calories) ? log.calories * quantity : 0;
    day.protein += finite(log.protein_g) ? log.protein_g * quantity : 0;
    day.carbs += finite(log.carbs_g) ? log.carbs_g * quantity : 0;
    day.fat += finite(log.fat_g) ? log.fat_g * quantity : 0;
    totals.set(key, day);
  }
  const pick = (field: "calories" | "protein" | "carbs" | "fat") => days.map((day) => totals.get(day)?.[field] ?? null);
  return { calories: pick("calories"), protein: pick("protein"), carbs: pick("carbs"), fat: pick("fat") };
}

/** Values stored against a calendar date (tdee_history, health_daily_summaries), aligned to `days`. */
export function valuesByDate<Row>(
  rows: readonly Row[],
  days: readonly string[],
  dateOf: (row: Row) => string | null | undefined,
  valueOf: (row: Row) => number | null | undefined,
): Values {
  const byDate = new Map<string, number>();
  for (const row of rows) {
    const date = dateOf(row);
    const value = valueOf(row);
    if (date && DATE_KEY.test(date) && finite(value)) byDate.set(date, value);
  }
  return days.map((day) => byDate.get(day) ?? null);
}

/** Group days into 7-day buckets that end on the last day; each bucket is the mean of its present values. */
export function weekly(values: Values, days: readonly string[]): { labels: string[]; values: Values } {
  const labels: string[] = [];
  const out: Values = [];
  const offset = days.length % 7;
  for (let start = offset; start < days.length; start += 7) {
    labels.push(days[start]);
    out.push(mean(values.slice(start, start + 7)));
  }
  return { labels, values: out };
}

export interface RecentVsBaseline {
  recent: number | null;
  baseline: number | null;
  delta: number | null;
}

/**
 * The last 7 days against the person's own earlier values in the range. This
 * is a comparison with their baseline, not a readiness score.
 */
export function recentVsBaseline(values: Values, recentDays = 7, minimumBaselineDays = 7): RecentVsBaseline {
  const recent = mean(values.slice(-recentDays));
  const earlier = values.slice(0, Math.max(0, values.length - recentDays));
  const baseline = countPresent(earlier) >= minimumBaselineDays ? mean(earlier) : null;
  return { recent, baseline, delta: recent !== null && baseline !== null ? recent - baseline : null };
}

export interface GoalPlan {
  mode?: string | null;
  start_date?: string | null;
  is_active?: boolean | null;
}
export interface GoalTarget {
  day_index?: number | null;
  calorie_target?: number | null;
  protein_g?: number | null;
  carbs_g?: number | null;
  fat_g?: number | null;
}

export type TargetSource = "fixed" | "in_app" | "none";

/**
 * A fixed calorie target for a day, when the plan stores one. Plans that follow
 * the Builder ("builder_*" modes) work their targets out in the app from
 * current expenditure, so the web shows none for them instead of guessing.
 * A fixed plan repeats its targets from its start date, as the app does.
 */
export function fixedTargetsForDays(
  plan: GoalPlan | null,
  targets: readonly GoalTarget[],
  days: readonly string[],
): { source: TargetSource; calories: Values; protein: number | null; carbs: number | null; fat: number | null } {
  const none = { calories: days.map(() => null), protein: null, carbs: null, fat: null };
  if (!plan) return { source: "none", ...none };
  if ((plan.mode ?? "").startsWith("builder")) return { source: "in_app", ...none };
  const ordered = [...targets]
    .filter((target) => finite(target.day_index))
    .sort((a, b) => (a.day_index as number) - (b.day_index as number));
  if (!ordered.length || !plan.start_date || !DATE_KEY.test(plan.start_date)) return { source: "none", ...none };
  const start = plan.start_date;
  const forDay = (day: string) => {
    const since = daysBetween(start, day);
    return since < 0 ? null : ordered[since % ordered.length];
  };
  const calories = days.map((day) => {
    const value = forDay(day)?.calorie_target;
    return finite(value) && value > 0 ? value : null;
  });
  if (!countPresent(calories)) return { source: "none", ...none };
  const today = forDay(days[days.length - 1]);
  const positive = (value: number | null | undefined) => (finite(value) && value > 0 ? value : null);
  return {
    source: "fixed",
    calories,
    protein: positive(today?.protein_g),
    carbs: positive(today?.carbs_g),
    fat: positive(today?.fat_g),
  };
}

/** Choose the plan the app would use, or null when that is not certain from the stored rows alone. */
export function activePlanForWeb<Plan extends GoalPlan>(plans: readonly Plan[], followBuilderPlan: boolean | null): Plan | null {
  const active = plans.filter((plan) => plan.is_active === true);
  const builder = active.filter((plan) => (plan.mode ?? "").startsWith("builder"));
  const fixed = active.filter((plan) => !(plan.mode ?? "").startsWith("builder"));
  if (active.length === 1) return active[0];
  // With more than one active plan, only an explicit preference decides. An
  // unknown preference (no row, or a failed read) is not a "no".
  if (followBuilderPlan === true && builder.length === 1) return builder[0];
  if (followBuilderPlan === false && fixed.length === 1) return fixed[0];
  return null;
}

export function round(value: number | null, decimals = 0): number | null {
  if (!finite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
