import { readAllRowsResponse } from "@/lib/data/pagination";
import { normalizeTimeZone } from "@/lib/plans/planDates";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { loadNutritionDays } from "./nutrition-days";

import {
  activePlanForWeb,
  addDays,
  countPresent,
  dailyWeights,
  dayKey,
  dayKeysEnding,
  firstValue,
  fixedTargetsForDays,
  lastValue,
  mean,
  recentVsBaseline,
  round,
  valuesByDate,
  weekly,
  weightInUnit,
  type BodyRange,
  type Bucket,
  type GoalPlan,
  type GoalTarget,
  type RecentVsBaseline,
  type TargetSource,
  type Values,
  type WeightUnit,
} from "./model";

type Client = { from: (table: string) => any };

export type SectionState = "ready" | "empty" | "unavailable";

export interface BodyPageData {
  range: BodyRange;
  bucket: Bucket;
  /** One label per point: a day, or the first day of a week. */
  labels: string[];
  timeZone: string;
  today: string;
  /** The newest weigh-ins, whatever the range; null when they could not be read. */
  recentWeights: Array<{ id: number; value: number; when: string; removable: boolean }> | null;
  weightUnit: WeightUnit;
  weight: {
    state: SectionState;
    measured: Values;
    trend: Values;
    latest: number | null;
    /** Whether `latest` is the app's trend weight (true) or a plain weigh-in (false). */
    latestIsTrend: boolean;
    change: number | null;
    goal: number | null;
  };
  energy: {
    /** "off" when the person turned nutrition or food logging off in the app; stored expenditure is still shown. */
    state: SectionState | "off";
    intake: Values;
    expenditure: Values;
    target: Values;
    targetSource: TargetSource;
    averageIntake: number | null;
    loggedDays: number;
    totalDays: number;
    latestExpenditure: { kcal: number; confidence: string | null; asOf: string } | null;
    macros: Array<{ key: "protein" | "carbs" | "fat"; label: string; average: number | null; target: number | null }>;
  };
  recovery: {
    state: SectionState;
    sleepHours: Values;
    restingHr: Values;
    hrv: Values;
    steps: Values;
    sleep: RecentVsBaseline;
    resting: RecentVsBaseline;
    variability: RecentVsBaseline;
    stepCount: RecentVsBaseline;
  };
}

const WEIGHT_UNITS: Record<string, WeightUnit> = { kg: "kg", lb: "lb", lbs: "lb" };

export async function loadBodyPreferences(client: Client, userId: string) {
  const [settings, profile] = await Promise.all([
    client.from("user_settings").select("weight_unit, unit_system, nutrition_module_enabled, food_logging_enabled").eq("user_id", userId).limit(1),
    client.from("user_profiles").select("timezone, unit_system").eq("id", userId).limit(1),
  ]);
  const settingsRow = !settings?.error ? settings?.data?.[0] : null;
  const profileRow = !profile?.error ? profile?.data?.[0] : null;
  const system = settingsRow?.unit_system ?? profileRow?.unit_system;
  return {
    timeZone: normalizeTimeZone(profileRow?.timezone) ?? "UTC",
    weightUnit: WEIGHT_UNITS[String(settingsRow?.weight_unit ?? "")] ?? (system === "metric" ? "kg" : "lb"),
    // Either switch being off means the person is not logging food: read no intake, macros or targets.
    nutritionEnabled: settingsRow?.nutrition_module_enabled !== false && settingsRow?.food_logging_enabled !== false,
  };
}

/** Run one section's query; a failure makes that section unavailable, not the page. */
async function section<T>(read: () => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[] | null> {
  try {
    const response = await read();
    if (response.error) throw response.error;
    return response.data ?? [];
  } catch (error) {
    reportDiagnostic("body.read", "failed", error);
    return null;
  }
}

export async function loadBodyPageData(input: {
  userId: string;
  range: BodyRange;
  client?: Client;
  now?: Date;
}): Promise<BodyPageData> {
  const client = input.client ?? ((await createSupabaseServerClient()) as unknown as Client);
  const { userId, range } = input;
  const preferences = await loadBodyPreferences(client, userId);
  const { timeZone, weightUnit } = preferences;

  const today = dayKey(input.now ?? new Date(), timeZone) as string;
  const days = dayKeysEnding(today, range);
  const firstDay = days[0];
  // Instants are filtered a day wide on each side, then bucketed by local day.
  const fromInstant = `${addDays(firstDay, -1)}T00:00:00.000Z`;
  const toInstant = `${addDays(today, 2)}T00:00:00.000Z`;

  const [recentWeightRows, weightLogs, foodLogs, tdeeRows, summaries, plans, goalPreferences, weightGoals] = await Promise.all([
    section<{ id: number; weight_kg: number; logged_at: string; log_source: string }>(() =>
      client.from("weight_logs").select("id, weight_kg, logged_at, log_source").eq("user_id", userId)
        .order("logged_at", { ascending: false }).order("id", { ascending: false }).limit(5)),
    section(() =>
      readAllRowsResponse(() =>
        client.from("weight_logs").select("id, weight_kg, logged_at, log_source").eq("user_id", userId)
          .gte("logged_at", fromInstant).lt("logged_at", toInstant).order("logged_at", { ascending: true }).order("id", { ascending: true }))),
    preferences.nutritionEnabled ? loadNutritionDays({ client, userId, days, timeZone }) : Promise.resolve(null),
    section(() =>
      readAllRowsResponse(() =>
        client.from("tdee_history").select("id, measured_date, tdee_kcal, trend_weight_kg, confidence_label").eq("user_id", userId)
          .gte("measured_date", firstDay).lte("measured_date", today).order("measured_date", { ascending: true }).order("id", { ascending: true }))),
    section(() =>
      readAllRowsResponse(() =>
        client.from("health_daily_summaries").select("id, summary_date, steps, resting_hr, sleep_seconds, hrv_rmssd").eq("user_id", userId)
          .gte("summary_date", firstDay).lte("summary_date", today).order("summary_date", { ascending: true }).order("id", { ascending: true }))),
    preferences.nutritionEnabled
      ? section<GoalPlan & { id: number }>(() =>
          client.from("nutrition_goal_plans").select("id, mode, start_date, is_active").eq("user_id", userId).eq("is_active", true))
      : Promise.resolve([] as Array<GoalPlan & { id: number }>),
    section<{ follow_builder_plan?: boolean | null }>(() =>
      client.from("nutrition_goal_preferences").select("follow_builder_plan").eq("user_id", userId).limit(1)),
    section<{ target_weight_kg?: number | null }>(() =>
      client.from("weight_goals").select("target_weight_kg").eq("user_id", userId).eq("is_active", true).limit(1)),
  ]);

  const plan = plans ? activePlanForWeb(plans, goalPreferences?.[0]?.follow_builder_plan ?? null) : null;
  const targets =
    plan && !(plan.mode ?? "").startsWith("builder")
      ? await section<GoalTarget>(() =>
          client.from("nutrition_goal_targets").select("day_index, calorie_target, protein_g, carbs_g, fat_g").eq("plan_id", plan.id).eq("user_id", userId).order("day_index", { ascending: true }))
      : [];

  const bucket: Bucket = range > 90 ? "week" : "day";
  const shape = (values: Values) => (bucket === "week" ? weekly(values, days).values : values);
  const labels = bucket === "week" ? weekly(days.map(() => null), days).labels : days;

  // Weight
  const measuredKg = weightLogs ? dailyWeights(weightLogs, days, timeZone) : days.map(() => null);
  const trendKg = tdeeRows ? valuesByDate(tdeeRows as any[], days, (row) => row.measured_date, (row) => row.trend_weight_kg) : days.map(() => null);
  const inUnit = (values: Values) => values.map((value) => round(weightInUnit(value, weightUnit), 1));
  const measured = inUnit(shape(measuredKg));
  const trend = inUnit(shape(trendKg));
  // The headline is the latest trend value when the app stored one, otherwise
  // the latest weigh-in. The change is taken within that one series, so a
  // weigh-in is never compared with a trend value, and it needs two points.
  const latestIsTrend = lastValue(trend) !== null;
  const headline = latestIsTrend ? trend : measured;
  const latestWeight = lastValue(headline);
  const firstWeight = countPresent(headline) >= 2 ? firstValue(headline) : null;

  // Energy
  const nutrition = foodLogs;
  const expenditureDaily = tdeeRows ? valuesByDate(tdeeRows as any[], days, (row) => row.measured_date, (row) => row.tdee_kcal) : days.map(() => null);
  const fixed = fixedTargetsForDays(plan, targets ?? [], days);
  // The newest stored estimate, whatever order the rows arrived in.
  const latestTdee = ((tdeeRows ?? []) as any[]).reduce<any>(
    (latest, row) => (typeof row?.measured_date === "string" && (!latest || row.measured_date > latest.measured_date) ? row : latest),
    null,
  );
  const loggedDays = nutrition ? countPresent(nutrition.calories) : 0;
  const whole = (values: Values) => values.map((value) => round(value, 0));

  // Recovery
  const sleepHours = summaries ? valuesByDate(summaries as any[], days, (row) => row.summary_date, (row) => (row.sleep_seconds > 0 ? row.sleep_seconds / 3600 : null)) : days.map(() => null);
  const restingHr = summaries ? valuesByDate(summaries as any[], days, (row) => row.summary_date, (row) => (row.resting_hr > 0 ? row.resting_hr : null)) : days.map(() => null);
  const hrv = summaries ? valuesByDate(summaries as any[], days, (row) => row.summary_date, (row) => (row.hrv_rmssd > 0 ? row.hrv_rmssd : null)) : days.map(() => null);
  const steps = summaries ? valuesByDate(summaries as any[], days, (row) => row.summary_date, (row) => (row.steps > 0 ? row.steps : null)) : days.map(() => null);
  const recoveryPoints = countPresent(sleepHours) + countPresent(restingHr) + countPresent(hrv) + countPresent(steps);

  return {
    range,
    bucket,
    labels,
    timeZone,
    today,
    recentWeights: recentWeightRows && recentWeightRows.map((row) => ({
      id: row.id,
      value: round(weightInUnit(row.weight_kg, weightUnit), 1) as number,
      when: new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(row.logged_at)),
      // Health data comes back on the phone's next sync, so it is removed there.
      removable: row.log_source !== "health_connect" && row.log_source !== "apple_health",
    })),
    weightUnit,
    weight: {
      state: weightLogs === null && tdeeRows === null ? "unavailable" : countPresent(measured) + countPresent(trend) ? "ready" : "empty",
      measured,
      trend,
      latest: latestWeight,
      latestIsTrend,
      change: latestWeight !== null && firstWeight !== null ? round(latestWeight - firstWeight, 1) : null,
      goal: round(weightInUnit(weightGoals?.[0]?.target_weight_kg ?? null, weightUnit), 1),
    },
    energy: {
      state: !preferences.nutritionEnabled ? "off" : foodLogs === null ? "unavailable" : loggedDays || countPresent(expenditureDaily) ? "ready" : "empty",
      intake: whole(shape(nutrition?.calories ?? days.map(() => null))),
      expenditure: whole(shape(expenditureDaily)),
      target: whole(shape(fixed.calories)),
      targetSource: fixed.source,
      averageIntake: round(mean(nutrition?.calories ?? []), 0),
      loggedDays,
      totalDays: days.length,
      latestExpenditure:
        latestTdee && typeof latestTdee.tdee_kcal === "number" && latestTdee.tdee_kcal > 0
          ? { kcal: Math.round(latestTdee.tdee_kcal), confidence: typeof latestTdee.confidence_label === "string" ? latestTdee.confidence_label : null, asOf: String(latestTdee.measured_date) }
          : null,
      macros: [
        { key: "protein", label: "Protein", average: round(mean(nutrition?.protein ?? []), 0), target: round(fixed.protein, 0) },
        { key: "carbs", label: "Carbs", average: round(mean(nutrition?.carbs ?? []), 0), target: round(fixed.carbs, 0) },
        { key: "fat", label: "Fat", average: round(mean(nutrition?.fat ?? []), 0), target: round(fixed.fat, 0) },
      ],
    },
    recovery: {
      state: summaries === null ? "unavailable" : recoveryPoints ? "ready" : "empty",
      sleepHours: shape(sleepHours).map((value) => round(value, 1)),
      restingHr: whole(shape(restingHr)),
      hrv: whole(shape(hrv)),
      steps: whole(shape(steps)),
      sleep: recentVsBaseline(sleepHours),
      resting: recentVsBaseline(restingHr),
      variability: recentVsBaseline(hrv),
      stepCount: recentVsBaseline(steps),
    },
  };
}
