import "server-only";

import { loadCompletedPlannerActivityResult } from "@/lib/activities/completedActivities";
import { loadBodyPreferences } from "@/lib/body/body-data";
import { dailyWeights, dayKey, valuesByDate, weightInUnit, type WeightUnit } from "@/lib/body/model";
import { loadNutritionDays } from "@/lib/body/nutrition-days";
import { readAllRowsResponse } from "@/lib/data/pagination";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  compare,
  comparedPeriods,
  daysWithData,
  periodMean,
  planAdherence,
  TRACKED_SPORTS,
  trainingTotals,
  weeklyMinutes,
  type Comparison,
  type Period,
  type PlannedRow,
  type TrendRange,
} from "./model";

type Client = { from: (table: string) => any };
type WeightRow = { weight_kg: number | null; logged_at: string | null; log_source: string | null };
type SummaryRow = { summary_date: string; steps: number | null; resting_hr: number | null; sleep_seconds: number | null };
const positive = (value: number | null) => (value !== null && value > 0 ? value : null);

/** A section's data, or null when it could not be read (shown as unavailable, never as zero). */
type Section<T> = T | null;

export interface TrendsData {
  range: TrendRange;
  today: string;
  current: Pick<Period, "start" | "end">;
  previous: Pick<Period, "start" | "end">;
  weightUnit: WeightUnit;
  training: Section<{
    sessions: Comparison;
    minutes: Comparison;
    sports: Array<{ sport: string; sessions: Comparison; minutes: Comparison; distanceKm: Comparison | null }>;
    /** Weekly minutes, current period and the period before, aligned week by week. */
    weekly: { labels: string[]; current: number[]; previous: number[] };
  }>;
  plan: Section<{ current: { due: number; done: number } | null; previous: { due: number; done: number } | null }>;
  body: Section<{
    weight: Comparison;
    weightDays: { current: number; previous: number };
    /** null when food logging is off; "unavailable" when it could not be read. */
    intake: Comparison | null | "unavailable";
    intakeDays: { current: number; previous: number };
    sleepHours: Comparison;
    restingHr: Comparison;
    steps: Comparison;
  }>;
}

async function rows<T>(read: () => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[] | null> {
  try {
    const response = await read();
    if (response.error) throw response.error;
    return response.data ?? [];
  } catch (error) {
    reportDiagnostic("trends.read", "failed", error);
    return null;
  }
}

const SPORT_LABELS: Record<string, string> = { run: "Running", bike: "Cycling", swim: "Swimming", walk: "Walking", strength: "Strength" };
const DISTANCE_SPORTS = new Set(["run", "bike", "swim", "walk"]);

export async function loadTrendsData(input: { userId: string; range: TrendRange; client?: Client; now?: Date }): Promise<TrendsData> {
  const client = input.client ?? ((await createSupabaseServerClient()) as unknown as Client);
  const { userId, range } = input;
  const preferences = await loadBodyPreferences(client, userId);
  const { timeZone, weightUnit } = preferences;
  const today = dayKey(input.now ?? new Date(), timeZone) as string;
  const { current, previous } = comparedPeriods(today, range);
  const allDays = [...previous.days, ...current.days];
  const fromInstant = `${previous.start}T00:00:00.000Z`;
  // A day wide on each side, then bucketed by local day.
  const fromWide = new Date(Date.parse(fromInstant) - 86_400_000).toISOString();
  const toWide = new Date(Date.parse(`${today}T00:00:00.000Z`) + 2 * 86_400_000).toISOString();

  const [activityResult, planned, weights, food, summaries] = await Promise.all([
    loadCompletedPlannerActivityResult({ client, userId, lookbackDate: previous.start, timeZone }).catch((error) => {
      reportDiagnostic("trends.activities", "failed", error);
      return null;
    }),
    rows<PlannedRow>(() =>
      readAllRowsResponse(() =>
        client.from("planned_workouts")
          .select("scheduled_date, is_completed, is_skipped, completed_workout_id, completed_health_activity_id")
          .eq("user_id", userId).eq("is_current", true)
          .gte("scheduled_date", previous.start).lte("scheduled_date", today)
          .order("scheduled_date", { ascending: true }).order("id", { ascending: true }))),
    rows<WeightRow>(() =>
      readAllRowsResponse(() =>
        client.from("weight_logs").select("id, weight_kg, logged_at, log_source").eq("user_id", userId)
          .gte("logged_at", fromWide).lt("logged_at", toWide).order("logged_at", { ascending: true }).order("id", { ascending: true }))),
    preferences.nutritionEnabled ? loadNutritionDays({ client, userId, days: allDays, timeZone }) : Promise.resolve(null),
    rows<SummaryRow>(() =>
      readAllRowsResponse(() =>
        client.from("health_daily_summaries").select("id, summary_date, steps, resting_hr, sleep_seconds").eq("user_id", userId)
          .gte("summary_date", previous.start).lte("summary_date", today).order("summary_date", { ascending: true }).order("id", { ascending: true }))),
  ]);

  // Training: unavailable when any activity source failed, since a partial count would understate it.
  const activitiesReadable = activityResult && !Object.values(activityResult.sourceStatus).includes("error");
  let training: TrendsData["training"] = null;
  if (activitiesReadable) {
    const activities = activityResult.activities;
    const now = trainingTotals(activities, current);
    const before = trainingTotals(activities, previous);
    const thisWeeks = weeklyMinutes(activities, current);
    const priorWeeks = weeklyMinutes(activities, previous);
    const offset = thisWeeks.length * 7 - current.days.length;
    training = {
      sessions: compare(now.sessions, before.sessions),
      minutes: compare(Math.round(now.minutes), Math.round(before.minutes)),
      sports: TRACKED_SPORTS.filter((sport) => now.bySport[sport].sessions + before.bySport[sport].sessions > 0).map((sport) => ({
        sport: SPORT_LABELS[sport] ?? sport,
        sessions: compare(now.bySport[sport].sessions, before.bySport[sport].sessions),
        minutes: compare(Math.round(now.bySport[sport].minutes), Math.round(before.bySport[sport].minutes)),
        distanceKm: DISTANCE_SPORTS.has(sport)
          ? compare(Math.round(now.bySport[sport].distanceKm * 10) / 10, Math.round(before.bySport[sport].distanceKm * 10) / 10)
          : null,
      })),
      weekly: {
        // Each label is the first day of that week in the current period.
        labels: thisWeeks.map((_, week) => current.days[Math.max(0, week * 7 - offset)]),
        current: thisWeeks.map(Math.round),
        previous: priorWeeks.map(Math.round),
      },
    };
  }

  const plan: TrendsData["plan"] = planned
    ? { current: planAdherence(planned, current, today), previous: planAdherence(planned, previous, today) }
    : null;

  let body: TrendsData["body"] = null;
  if (weights && summaries) {
    const weightKg = dailyWeights(weights, allDays, timeZone);
    const weight = weightKg.map((value) => weightInUnit(value, weightUnit));
    const calories = food ? food.calories : null;
    const sleep = valuesByDate(summaries, allDays, (row) => row.summary_date, (row) => (positive(row.sleep_seconds) ?? 0) / 3600 || null);
    const resting = valuesByDate(summaries, allDays, (row) => row.summary_date, (row) => positive(row.resting_hr));
    const steps = valuesByDate(summaries, allDays, (row) => row.summary_date, (row) => positive(row.steps));
    const both = (values: Array<number | null>) => compare(periodMean(values, allDays, current), periodMean(values, allDays, previous));
    body = {
      weight: both(weight),
      weightDays: { current: daysWithData(weight, allDays, current), previous: daysWithData(weight, allDays, previous) },
      intake: !preferences.nutritionEnabled ? null : calories ? both(calories) : "unavailable",
      intakeDays: calories
        ? { current: daysWithData(calories, allDays, current), previous: daysWithData(calories, allDays, previous) }
        : { current: 0, previous: 0 },
      sleepHours: both(sleep),
      restingHr: both(resting),
      steps: both(steps),
    };
  }

  return {
    range,
    today,
    current: { start: current.start, end: current.end },
    previous: { start: previous.start, end: previous.end },
    weightUnit,
    training,
    plan,
    body,
  };
}
