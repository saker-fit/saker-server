/**
 * Pure helpers for strength analysis: what counts as a working set, estimated
 * one-rep max, and how one exercise changes from session to session.
 *
 * Everything is worked out from the sets a person logged in the app. Weights
 * stay in kilograms here; pages convert for display.
 */
import {
  isWarmupSetType,
  type CompletedPlannerActivity,
  type CompletedPlannerActivityExerciseDetail,
  type CompletedPlannerActivitySetDetail,
} from "../activities/completedActivities.ts";

type Activity = Pick<CompletedPlannerActivity, "id" | "source" | "date" | "completedAt" | "title" | "details">;
type Exercise = CompletedPlannerActivityExerciseDetail;
type WorkoutSet = CompletedPlannerActivitySetDetail;

const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/**
 * Estimated one-rep max, as the lower of the Epley and Brzycki formulas, for
 * sets of 1 to 10 reps. Longer sets are not used: the estimate gets too loose.
 */
export function conservativeEstimatedOneRepMaxKg(weightKg: number, reps: number) {
  if (!Number.isFinite(weightKg) || !Number.isFinite(reps) || weightKg <= 0 || reps < 1 || reps > 10) {
    return null;
  }
  if (reps === 1) return weightKg;
  const epley = weightKg * (1 + reps / 30);
  const brzycki = weightKg * (36 / (37 - reps));
  return Math.round(Math.min(epley, brzycki) * 10) / 10;
}

/** A completed set that is not a warm-up. Scores, volume and set counts all use this one rule. */
export function isWorkingSet(set: Pick<WorkoutSet, "isCompleted" | "setType">) {
  return set.isCompleted !== false && !isWarmupSetType(set.setType);
}

export function workingSets(exercise: Pick<Exercise, "sets">): WorkoutSet[] {
  return exercise.sets.filter(isWorkingSet);
}

export function setVolumeKg(set: Pick<WorkoutSet, "reps" | "weightKg">) {
  return positive(set.reps) && positive(set.weightKg) ? set.reps * set.weightKg : 0;
}

/** Volume of the logged working sets, in kilograms; null when nothing with a weight was logged. */
export function loggedVolumeKg(activity: Pick<Activity, "details">): number | null {
  let total = 0;
  for (const exercise of activity.details.exercises) for (const set of workingSets(exercise)) total += setVolumeKg(set);
  return total > 0 ? total : null;
}

export function workingSetCount(activity: Pick<Activity, "details">) {
  return activity.details.exercises.reduce((total, exercise) => total + workingSets(exercise).length, 0);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `ex-<id>` for a library exercise, `my-<id>` for one the person created. Safe in a URL. */
export function exerciseKey(exercise: Pick<Exercise, "exerciseRef">): string | null {
  const ref = exercise.exerciseRef;
  if (!ref || !UUID.test(ref.id)) return null;
  return `${ref.kind === "custom" ? "my" : "ex"}-${ref.id.toLowerCase()}`;
}

export function parseExerciseKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(ex|my)-(.+)$/.exec(value);
  return match && UUID.test(match[2]) ? `${match[1]}-${match[2].toLowerCase()}` : null;
}

/**
 * What an exercise is followed by: "weight" is estimated 1RM, "load" is the
 * heaviest set (for a weighted exercise never done for 10 reps or fewer, where
 * no estimate exists), "reps" is the most reps in a set, "time" the longest set.
 */
export type ExerciseMetric = "weight" | "load" | "reps" | "time";

export interface SetSummary {
  weightKg: number | null;
  reps: number | null;
  timeSeconds: number | null;
}

export interface ExerciseSessionStats {
  workingSets: number;
  reps: number;
  volumeKg: number;
  /** The heaviest working set; for equal weights, the one with more reps. */
  topSet: SetSummary | null;
  bestE1rmKg: number | null;
  bestE1rmSet: SetSummary | null;
  mostReps: number | null;
  longestSeconds: number | null;
}

const summary = (set: WorkoutSet): SetSummary => ({
  weightKg: positive(set.weightKg) ? set.weightKg : null,
  reps: positive(set.reps) ? set.reps : null,
  timeSeconds: positive(set.timeSeconds) ? set.timeSeconds : null,
});

export function exerciseSessionStats(sets: readonly WorkoutSet[]): ExerciseSessionStats {
  const working = sets.filter(isWorkingSet);
  let topSet: WorkoutSet | null = null;
  let bestE1rmSet: WorkoutSet | null = null;
  let bestE1rmKg: number | null = null;
  let mostReps: number | null = null;
  let longestSeconds: number | null = null;
  let reps = 0;
  let volumeKg = 0;
  for (const set of working) {
    if (positive(set.reps)) {
      reps += set.reps;
      mostReps = Math.max(mostReps ?? 0, set.reps);
    }
    if (positive(set.timeSeconds)) longestSeconds = Math.max(longestSeconds ?? 0, set.timeSeconds);
    volumeKg += setVolumeKg(set);
    if (positive(set.weightKg) && positive(set.reps)) {
      if (!topSet || set.weightKg > (topSet.weightKg as number) || (set.weightKg === topSet.weightKg && set.reps > (topSet.reps as number))) {
        topSet = set;
      }
      const estimate = conservativeEstimatedOneRepMaxKg(set.weightKg, set.reps);
      if (estimate !== null && (bestE1rmKg === null || estimate > bestE1rmKg)) {
        bestE1rmKg = estimate;
        bestE1rmSet = set;
      }
    }
  }
  return {
    workingSets: working.length,
    reps,
    volumeKg,
    topSet: topSet ? summary(topSet) : null,
    bestE1rmKg,
    bestE1rmSet: bestE1rmSet ? summary(bestE1rmSet) : null,
    mostReps,
    longestSeconds,
  };
}

export interface ExerciseSession {
  activityId: string;
  date: string;
  completedAt: string;
  title: string;
  sets: WorkoutSet[];
  stats: ExerciseSessionStats;
}

export interface ExerciseHistory {
  key: string;
  name: string;
  primaryMuscle: string | null;
  equipment: string | null;
  /** What the exercise is measured in, from what was actually logged. */
  metric: ExerciseMetric;
  /** Oldest first. An exercise done twice in one workout is one session. */
  sessions: ExerciseSession[];
}

function metricFor(sessions: readonly ExerciseSession[]): ExerciseMetric {
  if (sessions.some((session) => session.stats.bestE1rmKg !== null)) return "weight";
  if (sessions.some((session) => session.stats.topSet)) return "load";
  if (sessions.some((session) => session.stats.mostReps)) return "reps";
  return sessions.some((session) => session.stats.longestSeconds) ? "time" : "reps";
}

/** Every exercise with at least one working set, each with its sessions oldest first. */
export function buildExerciseHistories(activities: readonly Activity[]): Map<string, ExerciseHistory> {
  const ordered = [...activities]
    .filter((activity) => activity.source === "logged_workout")
    .sort((left, right) => left.completedAt.localeCompare(right.completedAt) || left.id.localeCompare(right.id));
  const histories = new Map<string, ExerciseHistory>();
  for (const activity of ordered) {
    const setsByKey = new Map<string, { exercise: Exercise; sets: WorkoutSet[] }>();
    for (const exercise of activity.details.exercises) {
      const key = exerciseKey(exercise);
      if (!key) continue;
      const entry = setsByKey.get(key) ?? { exercise, sets: [] };
      entry.sets.push(...exercise.sets);
      setsByKey.set(key, entry);
    }
    for (const [key, { exercise, sets }] of setsByKey) {
      const stats = exerciseSessionStats(sets);
      if (!stats.workingSets) continue;
      const history =
        histories.get(key) ??
        ({ key, name: exercise.name, primaryMuscle: null, equipment: null, metric: "weight", sessions: [] } satisfies ExerciseHistory);
      // The latest session's naming wins, in case the library entry was renamed.
      history.name = exercise.name;
      history.primaryMuscle = exercise.primaryMuscle ?? history.primaryMuscle;
      history.equipment = exercise.equipment ?? history.equipment;
      history.sessions.push({ activityId: activity.id, date: activity.date, completedAt: activity.completedAt, title: activity.title, sets, stats });
      histories.set(key, history);
    }
  }
  for (const history of histories.values()) history.metric = metricFor(history.sessions);
  return histories;
}

/**
 * The number an exercise is followed by in one session. An estimated 1RM is
 * never filled in with a raw weight: a session with only sets above 10 reps
 * has no estimate, and showing its bar weight as one would read as a drop.
 */
export function sessionHeadline(stats: ExerciseSessionStats, metric: ExerciseMetric): number | null {
  if (metric === "weight") return stats.bestE1rmKg;
  if (metric === "load") return stats.topSet?.weightKg ?? null;
  return metric === "reps" ? stats.mostReps : stats.longestSeconds;
}

export interface ExerciseRecord {
  value: number;
  date: string;
  activityId: string;
  set: SetSummary | null;
}

export interface ExerciseRecords {
  bestE1rm: ExerciseRecord | null;
  heaviest: ExerciseRecord | null;
  mostReps: ExerciseRecord | null;
  longest: ExerciseRecord | null;
  mostVolume: ExerciseRecord | null;
}

/** Bests across the given sessions. The earliest session holding a best keeps it. */
export function exerciseRecords(sessions: readonly ExerciseSession[]): ExerciseRecords {
  const records: ExerciseRecords = { bestE1rm: null, heaviest: null, mostReps: null, longest: null, mostVolume: null };
  const consider = (slot: keyof ExerciseRecords, value: number | null | undefined, session: ExerciseSession, set: SetSummary | null) => {
    if (!positive(value)) return;
    const current = records[slot];
    if (!current || value > current.value) records[slot] = { value, date: session.date, activityId: session.activityId, set };
  };
  for (const session of sessions) {
    consider("bestE1rm", session.stats.bestE1rmKg, session, session.stats.bestE1rmSet);
    consider("heaviest", session.stats.topSet?.weightKg, session, session.stats.topSet);
    consider("mostReps", session.stats.mostReps, session, null);
    consider("longest", session.stats.longestSeconds, session, null);
    consider("mostVolume", session.stats.volumeKg, session, null);
  }
  return records;
}

/**
 * The sessions in which the followed number beat everything before it. The
 * first session of an exercise is a starting point, not a record.
 */
export function recordSessionIds(history: ExerciseHistory): Set<string> {
  const ids = new Set<string>();
  let best: number | null = null;
  for (const session of history.sessions) {
    const value = sessionHeadline(session.stats, history.metric);
    if (value === null) continue;
    if (best !== null && value > best) ids.add(session.activityId);
    if (best === null || value > best) best = value;
  }
  return ids;
}

/** Working sets per primary muscle, most first. Secondary muscles are not counted. */
export function muscleSetCounts(activities: readonly Pick<Activity, "details">[]): Array<{ muscle: string; sets: number }> {
  const counts = new Map<string, number>();
  for (const activity of activities) {
    for (const exercise of activity.details.exercises) {
      const sets = workingSets(exercise).length;
      if (!sets) continue;
      const muscle = exercise.primaryMuscle?.trim() || "Not set";
      counts.set(muscle, (counts.get(muscle) ?? 0) + sets);
    }
  }
  return [...counts].map(([muscle, sets]) => ({ muscle, sets })).sort((left, right) => right.sets - left.sets || left.muscle.localeCompare(right.muscle));
}

/**
 * Totals for 7-day weeks that end on `endDay`, oldest first. Days are YYYY-MM-DD
 * keys; `weeks` is how many buckets to return.
 */
export function weeklyTotals<Item>(
  items: readonly Item[],
  dayOf: (item: Item) => string,
  valueOf: (item: Item) => number,
  endDay: string,
  weeks: number,
): { labels: string[]; values: number[] } {
  const toDayNumber = (key: string) => {
    const [year, month, day] = key.split("-").map(Number);
    return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
  };
  const end = toDayNumber(endDay);
  const values = Array.from({ length: weeks }, () => 0);
  for (const item of items) {
    const age = end - toDayNumber(dayOf(item));
    if (!Number.isFinite(age) || age < 0) continue;
    const index = weeks - 1 - Math.floor(age / 7);
    if (index >= 0) values[index] += valueOf(item);
  }
  const labels = values.map((_, index) => new Date((end - (weeks - 1 - index) * 7 - 6) * 86_400_000).toISOString().slice(0, 10));
  return { labels, values };
}
