/**
 * Turns a person's logged workouts into what the three strength pages show:
 * the overview, one exercise over time, and one session. Pure: no reads here.
 */
import type { CompletedPlannerActivity } from "../activities/completedActivities.ts";
import { activityHref } from "../activities/activity-model.ts";
import { addDays, daysBetween, round, weightInUnit, type WeightUnit } from "../body/model.ts";
import {
  buildExerciseHistories,
  conservativeEstimatedOneRepMaxKg,
  exerciseKey,
  exerciseRecords,
  exerciseSessionStats,
  isWorkingSet,
  loggedVolumeKg,
  muscleSetCounts,
  recordSessionIds,
  sessionHeadline,
  weeklyTotals,
  workingSetCount,
  type ExerciseHistory,
  type ExerciseMetric,
  type ExerciseSession,
  type SetSummary,
} from "./model.ts";

export const STRENGTH_RANGES = ["90", "364", "all"] as const;
export type StrengthRange = (typeof STRENGTH_RANGES)[number];
export const STRENGTH_RANGE_LABELS: Record<StrengthRange, string> = { "90": "90 days", "364": "12 months", all: "All time" };

export function parseStrengthRange(value: unknown): StrengthRange {
  return (STRENGTH_RANGES as readonly unknown[]).includes(value) ? (value as StrengthRange) : "90";
}

/** The first day of a range that ends today; null for all time. */
export function rangeStart(range: StrengthRange, today: string): string | null {
  return range === "all" ? null : addDays(today, -(Number(range) - 1));
}

export interface StrengthHistory {
  today: string;
  weightUnit: WeightUnit;
  /** Logged workouts, oldest first, one per session. */
  workouts: CompletedPlannerActivity[];
  histories: Map<string, ExerciseHistory>;
}

export function buildStrengthHistory(input: { workouts: readonly CompletedPlannerActivity[]; today: string; weightUnit: WeightUnit }): StrengthHistory {
  const workouts = input.workouts
    .filter((workout) => workout.source === "logged_workout" && !workout.duplicateOf)
    .sort((left, right) => left.completedAt.localeCompare(right.completedAt) || left.id.localeCompare(right.id));
  return { today: input.today, weightUnit: input.weightUnit, workouts, histories: buildExerciseHistories(workouts) };
}

const exerciseHref = (key: string) => `/strength/${key}`;
const display = (kg: number | null | undefined, unit: WeightUnit, decimals = 1) => round(weightInUnit(kg ?? null, unit), decimals);

/** The followed number in display units: weight converted, reps and seconds as they are. */
function headline(session: ExerciseSession, metric: ExerciseMetric, unit: WeightUnit): number | null {
  const value = sessionHeadline(session.stats, metric);
  return metric === "weight" || metric === "load" ? display(value, unit) : value;
}

export const METRIC_LABEL: Record<ExerciseMetric, string> = {
  weight: "Estimated 1RM",
  load: "Heaviest set",
  reps: "Most reps in a set",
  time: "Longest set",
};

/** The same number as a "best": written out so "1RM" keeps its capitals. */
export const METRIC_BEST_LABEL: Record<ExerciseMetric, string> = {
  weight: "Best estimated 1RM",
  load: "Heaviest set",
  reps: "Most reps in a set",
  time: "Longest set",
};

export function metricUnit(metric: ExerciseMetric, unit: WeightUnit) {
  return metric === "weight" || metric === "load" ? unit : metric === "reps" ? "reps" : "s";
}

export interface ExerciseRow {
  key: string;
  href: string;
  name: string;
  primaryMuscle: string | null;
  metric: ExerciseMetric;
  sessions: number;
  workingSets: number;
  lastDate: string;
  /** Best followed number in the range, in display units. */
  best: number | null;
  /** Latest minus first in the range; null with fewer than two sessions. */
  change: number | null;
}

export interface StrengthOverview {
  range: StrengthRange;
  weightUnit: WeightUnit;
  sessions: number;
  workingSets: number;
  volume: number | null;
  exerciseCount: number;
  weeks: { labels: string[]; sets: number[]; sessions: number[] };
  setsPerWeek: number | null;
  muscles: Array<{ muscle: string; sets: number; perWeek: number }>;
  exercises: ExerciseRow[];
  recent: Array<{ id: string; href: string; date: string; title: string; workingSets: number; volume: number | null; exerciseCount: number; durationMinutes: number | null }>;
}

const MAX_WEEKS = 156;

export function buildStrengthOverview(history: StrengthHistory, range: StrengthRange): StrengthOverview {
  const { today, weightUnit } = history;
  const start = rangeStart(range, today);
  const inRange = history.workouts.filter((workout) => workout.date <= today && (!start || workout.date >= start));
  const firstDay = start ?? inRange[0]?.date ?? today;
  const weekCount = Math.min(MAX_WEEKS, Math.max(1, Math.ceil((daysBetween(firstDay, today) + 1) / 7)));

  const sets = weeklyTotals(inRange, (workout) => workout.date, (workout) => workingSetCount(workout), today, weekCount);
  const sessions = weeklyTotals(inRange, (workout) => workout.date, () => 1, today, weekCount);
  const workingSets = inRange.reduce((total, workout) => total + workingSetCount(workout), 0);
  const volumeKg = inRange.reduce((total, workout) => total + (loggedVolumeKg(workout) ?? 0), 0);
  const weeksSpan = Math.max(1, (daysBetween(firstDay, today) + 1) / 7);

  const exercises: ExerciseRow[] = [];
  for (const item of history.histories.values()) {
    const sessionsInRange = item.sessions.filter((session) => session.date <= today && (!start || session.date >= start));
    if (!sessionsInRange.length) continue;
    const values = sessionsInRange.map((session) => headline(session, item.metric, weightUnit)).filter((value): value is number => value !== null);
    exercises.push({
      key: item.key,
      href: exerciseHref(item.key),
      name: item.name,
      primaryMuscle: item.primaryMuscle,
      metric: item.metric,
      sessions: sessionsInRange.length,
      workingSets: sessionsInRange.reduce((total, session) => total + session.stats.workingSets, 0),
      lastDate: sessionsInRange[sessionsInRange.length - 1].date,
      best: values.length ? Math.max(...values) : null,
      change: values.length >= 2 ? round(values[values.length - 1] - values[0], 1) : null,
    });
  }
  exercises.sort((left, right) => right.sessions - left.sessions || right.lastDate.localeCompare(left.lastDate) || left.name.localeCompare(right.name));

  return {
    range,
    weightUnit,
    sessions: inRange.length,
    workingSets,
    volume: volumeKg > 0 ? display(volumeKg, weightUnit, 0) : null,
    exerciseCount: exercises.length,
    weeks: { labels: sets.labels, sets: sets.values, sessions: sessions.values },
    setsPerWeek: inRange.length ? round(workingSets / weeksSpan, 1) : null,
    muscles: muscleSetCounts(inRange).map(({ muscle, sets: count }) => ({ muscle, sets: count, perWeek: round(count / weeksSpan, 1) as number })),
    exercises,
    recent: [...inRange]
      .reverse()
      .slice(0, 8)
      .map((workout) => ({
        id: workout.id,
        href: activityHref(workout.id) as string,
        date: workout.date,
        title: workout.title,
        workingSets: workingSetCount(workout),
        volume: display(loggedVolumeKg(workout), weightUnit, 0),
        exerciseCount: workout.details.exercises.length,
        durationMinutes: workout.durationMinutes,
      })),
  };
}

export interface DisplaySet {
  weight: number | null;
  reps: number | null;
  timeSeconds: number | null;
}

const displaySet = (set: SetSummary | null, unit: WeightUnit): DisplaySet | null =>
  set ? { weight: display(set.weightKg, unit), reps: set.reps, timeSeconds: set.timeSeconds } : null;

export interface ExerciseSessionRow {
  activityId: string;
  href: string;
  date: string;
  title: string;
  workingSets: number;
  /** Working sets as logged, in display units. */
  sets: DisplaySet[];
  volume: number | null;
  headline: number | null;
  topWeight: number | null;
  isRecord: boolean;
}

export interface ExercisePageData {
  key: string;
  name: string;
  primaryMuscle: string | null;
  equipment: string | null;
  metric: ExerciseMetric;
  range: StrengthRange;
  weightUnit: WeightUnit;
  /** Sessions in the range, oldest first. */
  sessions: ExerciseSessionRow[];
  totalSessions: number;
  best: number | null;
  latest: number | null;
  change: number | null;
  lastDate: string | null;
  /** All-time bests, whatever range is shown. */
  records: Array<{ label: string; value: number; unit: string; detail: string | null; date: string; href: string }>;
}

function setDetail(set: DisplaySet | null, unit: WeightUnit): string | null {
  if (!set || set.weight === null || set.reps === null) return null;
  return `${set.weight.toLocaleString("en-US")} ${unit} × ${set.reps}`;
}

export function buildExercisePage(history: StrengthHistory, key: string, range: StrengthRange): ExercisePageData | null {
  const item = history.histories.get(key);
  if (!item) return null;
  const { today, weightUnit } = history;
  const start = rangeStart(range, today);
  const records = recordSessionIds(item);
  const sessions: ExerciseSessionRow[] = item.sessions
    .filter((session) => session.date <= today && (!start || session.date >= start))
    .map((session) => ({
      activityId: session.activityId,
      href: activityHref(session.activityId) as string,
      date: session.date,
      title: session.title,
      workingSets: session.stats.workingSets,
      sets: session.sets.filter(isWorkingSet).map((set) => ({
        weight: display(set.weightKg && set.weightKg > 0 ? set.weightKg : null, weightUnit),
        reps: set.reps && set.reps > 0 ? set.reps : null,
        timeSeconds: set.timeSeconds ?? null,
      })),
      volume: session.stats.volumeKg > 0 ? display(session.stats.volumeKg, weightUnit, 0) : null,
      headline: headline(session, item.metric, weightUnit),
      topWeight: display(session.stats.topSet?.weightKg, weightUnit),
      isRecord: records.has(session.activityId),
    }));
  const values = sessions.map((session) => session.headline).filter((value): value is number => value !== null);

  const all = exerciseRecords(item.sessions);
  const recordRows: ExercisePageData["records"] = [];
  const add = (label: string, record: typeof all.bestE1rm, value: number | null, unit: string, detail: string | null) => {
    if (record && value !== null) recordRows.push({ label, value, unit, detail, date: record.date, href: activityHref(record.activityId) as string });
  };
  add("Estimated 1RM", all.bestE1rm, display(all.bestE1rm?.value, weightUnit), weightUnit, setDetail(displaySet(all.bestE1rm?.set ?? null, weightUnit), weightUnit));
  add("Heaviest set", all.heaviest, display(all.heaviest?.value, weightUnit), weightUnit, setDetail(displaySet(all.heaviest?.set ?? null, weightUnit), weightUnit));
  // Reps in one set are a best worth keeping only when the exercise is followed by reps.
  if (item.metric === "reps") add("Most reps in a set", all.mostReps, all.mostReps?.value ?? null, "reps", null);
  if (item.metric === "time") add("Longest set", all.longest, all.longest?.value ?? null, "s", null);
  add("Most volume in a session", all.mostVolume, display(all.mostVolume?.value, weightUnit, 0), weightUnit, null);

  return {
    key: item.key,
    name: item.name,
    primaryMuscle: item.primaryMuscle,
    equipment: item.equipment,
    metric: item.metric,
    range,
    weightUnit,
    sessions,
    totalSessions: item.sessions.length,
    best: values.length ? Math.max(...values) : null,
    // The latest session's own number, blank when that session has none (only sets above 10 reps).
    latest: sessions.length ? sessions[sessions.length - 1].headline : null,
    change: values.length >= 2 ? round(values[values.length - 1] - values[0], 1) : null,
    lastDate: item.sessions[item.sessions.length - 1]?.date ?? null,
    records: recordRows,
  };
}

export interface SessionSetRow {
  number: number | null;
  warmUp: boolean;
  weight: number | null;
  reps: number | null;
  timeSeconds: number | null;
  distanceMeters: number | null;
  rpe: number | null;
  /** Estimated 1RM for this set, in display units; only for working sets of 1 to 10 reps. */
  estimate: number | null;
  isBest: boolean;
}

export interface SessionExercise {
  id: string;
  key: string | null;
  href: string | null;
  name: string;
  primaryMuscle: string | null;
  notes: string | null;
  metric: ExerciseMetric;
  sets: SessionSetRow[];
  workingSets: number;
  volume: number | null;
  headline: number | null;
  /** The last earlier session of this exercise, for comparison. */
  previous: { date: string; href: string; headline: number | null; delta: number | null } | null;
  isRecord: boolean;
}

export interface SessionPageData {
  id: string;
  title: string;
  date: string;
  completedAt: string;
  /** When the workout began, if known; otherwise only the stored time is shown. */
  startedAt: string | null;
  durationMinutes: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  notes: string | null;
  weightUnit: WeightUnit;
  workingSets: number;
  volume: number | null;
  records: number;
  muscles: Array<{ muscle: string; sets: number }>;
  exercises: SessionExercise[];
  older: { href: string; title: string; date: string } | null;
  newer: { href: string; title: string; date: string } | null;
}

export function buildSessionPage(history: StrengthHistory, id: string): SessionPageData | null {
  const index = history.workouts.findIndex((workout) => workout.id === id);
  if (index < 0) return null;
  const workout = history.workouts[index];
  const { weightUnit } = history;

  const exercises: SessionExercise[] = workout.details.exercises.map((exercise) => {
    const key = exerciseKey(exercise);
    const item = key ? history.histories.get(key) : undefined;
    const position = item ? item.sessions.findIndex((session) => session.activityId === workout.id) : -1;
    const current = item && position >= 0 ? item.sessions[position] : null;
    const earlier = item && position > 0 ? item.sessions[position - 1] : null;
    const stats = exerciseSessionStats(exercise.sets);
    const metric: ExerciseMetric = item?.metric ?? (stats.bestE1rmKg !== null ? "weight" : stats.topSet ? "load" : stats.mostReps ? "reps" : "time");
    // An exercise done twice in a workout is compared as one session, so both blocks show the same headline.
    const now = current ? headline(current, metric, weightUnit) : null;
    const before = earlier ? headline(earlier, metric, weightUnit) : null;
    let bestEstimate: number | null = null;
    let workingNumber = 0;
    const sets: SessionSetRow[] = exercise.sets.map((set) => {
      const working = isWorkingSet(set);
      if (working) workingNumber += 1;
      const estimateKg = working && set.weightKg && set.reps ? conservativeEstimatedOneRepMaxKg(set.weightKg, set.reps) : null;
      if (estimateKg !== null && (bestEstimate === null || estimateKg > bestEstimate)) bestEstimate = estimateKg;
      return {
        // Working sets are numbered on their own, so a warm-up does not make the first working set "2".
        number: working ? workingNumber : null,
        warmUp: !working,
        weight: display(set.weightKg && set.weightKg > 0 ? set.weightKg : null, weightUnit),
        reps: set.reps && set.reps > 0 ? set.reps : null,
        timeSeconds: set.timeSeconds ?? null,
        distanceMeters: set.distanceMeters ?? null,
        rpe: set.rpe,
        estimate: display(estimateKg, weightUnit),
        isBest: false,
      };
    });
    const best = display(bestEstimate, weightUnit);
    const firstBest = best === null ? -1 : sets.findIndex((set) => set.estimate === best);
    if (firstBest >= 0) sets[firstBest].isBest = true;
    return {
      id: exercise.id,
      key,
      href: key && item ? exerciseHref(key) : null,
      name: exercise.name,
      primaryMuscle: exercise.primaryMuscle ?? null,
      notes: exercise.notes,
      metric,
      sets,
      workingSets: stats.workingSets,
      volume: stats.volumeKg > 0 ? display(stats.volumeKg, weightUnit, 0) : null,
      headline: now,
      previous: earlier
        ? { date: earlier.date, href: activityHref(earlier.activityId) as string, headline: before, delta: now !== null && before !== null ? round(now - before, 1) : null }
        : null,
      isRecord: Boolean(item && recordSessionIds(item).has(workout.id)),
    };
  });

  const link = (other: CompletedPlannerActivity | undefined) =>
    other ? { href: activityHref(other.id) as string, title: other.title, date: other.date } : null;
  const recordKeys = new Set(exercises.filter((exercise) => exercise.isRecord).map((exercise) => exercise.key ?? exercise.id));

  return {
    id: workout.id,
    title: workout.title,
    date: workout.date,
    completedAt: workout.completedAt,
    startedAt: workout.details.startedAt,
    durationMinutes: workout.durationMinutes,
    avgHrBpm: workout.avgHrBpm,
    maxHrBpm: workout.maxHrBpm,
    notes: workout.details.notes,
    weightUnit,
    workingSets: workingSetCount(workout),
    volume: display(loggedVolumeKg(workout), weightUnit, 0),
    records: recordKeys.size,
    muscles: muscleSetCounts([workout]),
    exercises,
    older: link(history.workouts[index - 1]),
    newer: link(history.workouts[index + 1]),
  };
}
