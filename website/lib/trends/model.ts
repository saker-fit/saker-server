/**
 * Pure rules for the Trends page: which two periods are compared, and how a
 * metric is summed or averaged in each. Nothing here reads the database.
 *
 * A metric with no data in a period is null, never zero, so "nothing was
 * logged" is not shown as "you did nothing", and a change is only given when
 * both periods have a value.
 */
import { activitySport, type ActivitySport } from "../activities/activity-model.ts";
import type { CompletedPlannerActivity } from "../activities/completedActivities.ts";
import { addDays, dayKeysEnding, mean } from "../body/model.ts";

export const TREND_RANGES = [28, 84, 364] as const;
export type TrendRange = (typeof TREND_RANGES)[number];
export const DEFAULT_TREND_RANGE: TrendRange = 28;

export function parseTrendRange(value: unknown): TrendRange {
  const raw = Array.isArray(value) ? value[0] : value;
  const number = Number(raw);
  return (TREND_RANGES as readonly number[]).includes(number) ? (number as TrendRange) : DEFAULT_TREND_RANGE;
}

export interface Period {
  start: string;
  end: string;
  days: string[];
}

/** The last `range` days ending today, and the same number of days before them. */
export function comparedPeriods(today: string, range: TrendRange): { current: Period; previous: Period } {
  const currentDays = dayKeysEnding(today, range);
  const previousEnd = addDays(currentDays[0], -1);
  const previousDays = dayKeysEnding(previousEnd, range);
  return {
    current: { start: currentDays[0], end: today, days: currentDays },
    previous: { start: previousDays[0], end: previousEnd, days: previousDays },
  };
}

export interface Comparison {
  current: number | null;
  previous: number | null;
  /** current − previous, when both exist. */
  change: number | null;
  /** The change as a share of the previous value, when that is not zero. */
  percent: number | null;
}

export function compare(current: number | null, previous: number | null): Comparison {
  const change = current !== null && previous !== null ? current - previous : null;
  const percent = change !== null && previous !== null && previous !== 0 ? (change / Math.abs(previous)) * 100 : null;
  return { current, previous, change, percent };
}

const inPeriod = (date: string, period: Period) => date >= period.start && date <= period.end;

export const TRACKED_SPORTS: readonly ActivitySport[] = ["run", "bike", "swim", "walk", "strength"];

export interface TrainingTotals {
  sessions: number;
  minutes: number;
  bySport: Record<ActivitySport, { sessions: number; minutes: number; distanceKm: number }>;
}

/**
 * Sessions, time and distance in one period. A second record of a session
 * already counted (`duplicateOf`) is left out, as on every other page.
 */
export function trainingTotals(activities: readonly CompletedPlannerActivity[], period: Period): TrainingTotals {
  const empty = () => ({ sessions: 0, minutes: 0, distanceKm: 0 });
  const bySport = Object.fromEntries(
    (["run", "bike", "swim", "walk", "strength", "mobility", "recovery", "other"] as ActivitySport[]).map((sport) => [sport, empty()]),
  ) as TrainingTotals["bySport"];
  let sessions = 0;
  let minutes = 0;
  for (const activity of activities) {
    if (activity.duplicateOf || !inPeriod(activity.date, period)) continue;
    const sport = activitySport(activity);
    const duration = activity.durationMinutes ?? 0;
    sessions += 1;
    minutes += duration;
    bySport[sport].sessions += 1;
    bySport[sport].minutes += duration;
    bySport[sport].distanceKm += (activity.distanceMeters ?? 0) / 1000;
  }
  return { sessions, minutes, bySport };
}

/**
 * Training minutes per week across a period, oldest week first. Weeks end on
 * the period's last day, so the latest bucket is always a full seven days.
 */
export function weeklyMinutes(activities: readonly CompletedPlannerActivity[], period: Period): number[] {
  const weeks = Math.ceil(period.days.length / 7);
  const totals = new Array<number>(weeks).fill(0);
  const index = new Map(period.days.map((day, position) => [day, position]));
  const offset = weeks * 7 - period.days.length;
  for (const activity of activities) {
    const position = index.get(activity.date);
    if (activity.duplicateOf || position === undefined) continue;
    totals[Math.floor((position + offset) / 7)] += activity.durationMinutes ?? 0;
  }
  return totals;
}

export interface PlannedRow {
  scheduled_date: string | null;
  is_completed: boolean | null;
  is_skipped: boolean | null;
  completed_workout_id: number | string | null;
  completed_health_activity_id: number | string | null;
}

/**
 * Planned sessions that were due in a period (up to today) and how many were
 * done. A skipped session counts as due and not done. Null when nothing was due.
 */
export function planAdherence(rows: readonly PlannedRow[], period: Period, today: string): { due: number; done: number } | null {
  let due = 0;
  let done = 0;
  for (const row of rows) {
    if (!row.scheduled_date || !inPeriod(row.scheduled_date, period) || row.scheduled_date > today) continue;
    due += 1;
    if (row.is_skipped !== true && (row.is_completed === true || row.completed_workout_id != null || row.completed_health_activity_id != null)) done += 1;
  }
  return due === 0 ? null : { due, done };
}

/** The mean of the values that fall in a period; `values` is aligned with `days`. */
export function periodMean(values: ReadonlyArray<number | null>, days: readonly string[], period: Period): number | null {
  return mean(values.filter((_, position) => inPeriod(days[position], period)));
}

/** How many days in the period have a value. */
export function daysWithData(values: ReadonlyArray<number | null>, days: readonly string[], period: Period): number {
  return values.filter((value, position) => value !== null && inPeriod(days[position], period)).length;
}
