
import { reportDiagnostic } from '../security/diagnostics.ts';
import { readAllRows, readRowsForIds } from "../data/pagination.ts";
import { addDaysToDateString, getCurrentDateString, getDateStringInTimeZone } from "../plans/planDates.ts";
import { isWarmupSetType } from "../plans/setTypes.ts";
import { buildProgressionExport } from "../progression/export.ts";
import { isProgressionEnabled } from "../progression/feature.ts";
import {
  ATHLETE_PROFILE_EXPORT_SCHEMA_VERSION,
  athleteProfileExportProgressionSchema,
  athleteProfileExportSchema,
  type AthleteProfileExport,
  type AthleteProfileExportDataQualityNote,
} from "./schema.ts";

const BODYWEIGHT_WINDOW_DAYS = 60;
const TRAINING_WINDOW_DAYS = 84;
const BODYWEIGHT_HISTORY_LIMIT = 20;
const LIFTING_EXPOSURE_LIMIT = 8;

const UUID_LIKE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_PREFIX_PATTERN = /^\d{4}-\d{2}-\d{2}/;

type SupabaseLikeClient = {
  from: (table: string) => any;
  rpc?: (functionName: string, args?: Record<string, unknown>) => unknown;
};

type UserProfileRow = {
  timezone?: string | null;
  sex?: string | null;
  unit_system?: string | null;
  height_cm?: number | string | null;
  manual_goals?: string | null;
  manual_injuries_limitations?: string | null;
  manual_training_schedule_constraints?: string | null;
  manual_equipment_constraints?: string | null;
  manual_coach_notes?: string | null;
  manual_experience_level?: string | null;
};

type UserSettingsRow = {
  preferred_effort_mode?: string | null;
};

type WeightLogRow = {
  weight_kg?: number | null;
  logged_at?: string | null;
};

type WorkoutRow = {
  id: number | string;
  workout_date?: string | null;
  logged_at?: string | null;
};

type WorkoutExerciseRow = {
  id: number | string;
  workout_id: number | string;
  exercise_id?: string | null;
  user_exercise_id?: string | null;
  order_index?: number | null;
};

type ExerciseSetRow = {
  workout_exercise_id: number | string;
  set_number?: number | null;
  reps?: number | null;
  weight_kg?: number | null;
  rpe?: number | null;
  is_completed?: boolean | null;
  set_type?: string | null;
  logged_at?: string | null;
};

type ExerciseMetadataRow = {
  id: string;
  canonical_name?: string | null;
  variation?: string | null;
  equipment?: string | null;
  primary_muscle?: string | null;
  movement_pattern?: string | null;
};

type HealthActivityRow = {
  activity_type?: string | null;
  name?: string | null;
  start_time?: string | null;
  duration_seconds?: number | null;
  distance_m?: number | null;
  calories?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  summary?: unknown;
  manual_overrides?: unknown;
};

type DataQualityCode =
  | "no_recent_bodyweight"
  | "sparse_bodyweight"
  | "no_completed_lifting_sets"
  | "sparse_lifting_evidence"
  | "no_cardio"
  | "sparse_cardio"
  | "missing_exercise_metadata"
  | "low_effort_rpe_coverage"
  | "missing_height"
  | "profile_context_unavailable"
  | "builder_preferences_unavailable"
  | "latest_bodyweight_unavailable"
  | "bodyweight_history_unavailable"
  | "lifting_export_unavailable"
  | "cardio_export_unavailable"
  | "progression_export_unavailable";

type LiftingSet = AthleteProfileExport["lifting"]["exercises"][number]["exposures"][number]["sets"][number];
type LiftingExposure = AthleteProfileExport["lifting"]["exercises"][number]["exposures"][number];
type ProgressionSignal = AthleteProfileExport["lifting"]["exercises"][number]["progression_signal"];

export interface BuildAthleteProfileExportInput {
  client: SupabaseLikeClient;
  userId: string;
  now?: Date;
}

function windowStart(now: Date, days: number) {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

function dateOnly(value: string | null | undefined) {
  const date = (value ?? "").slice(0, 10);
  return ISO_DATE_PREFIX_PATTERN.test(date) ? date : "";
}

function compareIso(left: string, right: string) {
  return left.localeCompare(right);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function positiveNumberOrNull(value: unknown, precision = 2): number | null {
  const numberValue = finiteNumber(value);
  if (numberValue == null || numberValue <= 0) {
    return null;
  }
  return roundTo(numberValue, precision);
}

function positiveIntegerOrNull(value: unknown): number | null {
  const numberValue = finiteNumber(value);
  if (numberValue == null || numberValue <= 0) {
    return null;
  }
  return Math.round(numberValue);
}

function roundTo(value: number, precision: number) {
  const scale = 10 ** precision;
  return Math.round(value * scale) / scale;
}

function safeText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed || UUID_LIKE_PATTERN.test(trimmed)) {
    return null;
  }

  return trimmed;
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function normalizeSex(value: string | null | undefined): AthleteProfileExport["profile"]["sex"] {
  if (value === "male" || value === "female" || value === "other") {
    return value;
  }
  if (value === "prefer_not_to_say") {
    return "unknown";
  }
  return null;
}

function normalizeUnitSystem(value: string | null | undefined): AthleteProfileExport["profile"]["unit_system"] {
  return value === "metric" || value === "imperial" ? value : null;
}

function normalizePreferredEffortMode(value: string | null | undefined): AthleteProfileExport["builder_preferences"]["preferred_effort_mode"] {
  return value === "rpe" || value === "rir" ? value : "none";
}

function addNote(
  notes: AthleteProfileExportDataQualityNote[],
  code: DataQualityCode,
  severity: AthleteProfileExportDataQualityNote["severity"],
  message: string,
) {
  if (notes.some((note) => note.code === code)) {
    return;
  }
  notes.push({ code, severity, message });
}

function hasNote(notes: AthleteProfileExportDataQualityNote[], code: DataQualityCode) {
  return notes.some((note) => note.code === code);
}

async function withExportFallback<T>(input: {
  section: string;
  notes: AthleteProfileExportDataQualityNote[];
  code: DataQualityCode;
  message: string;
  fallback: T;
  load: () => Promise<T>;
}) {
  try {
    return await input.load();
  } catch (error) {
    reportDiagnostic('athlete.export_section', 'failed', error);
    addNote(input.notes, input.code, "warning", input.message);
    return input.fallback;
  }
}

async function expectNoError<T>(response: { data: T; error?: unknown }, message: string): Promise<T> {
  if (response.error) {
    throw new Error(message);
  }
  return response.data;
}

async function loadProfile(client: SupabaseLikeClient, userId: string) {
  const response = await client
    .from("user_profiles")
    .select("timezone, sex, unit_system, height_cm, manual_goals, manual_injuries_limitations, manual_training_schedule_constraints, manual_equipment_constraints, manual_coach_notes, manual_experience_level")
    .eq("id", userId)
    .maybeSingle();

  return await expectNoError<UserProfileRow | null>(response, "Failed to load profile.");
}

async function loadSettings(client: SupabaseLikeClient, userId: string) {
  const response = await client
    .from("user_settings")
    .select("preferred_effort_mode")
    .eq("user_id", userId)
    .maybeSingle();

  return await expectNoError<UserSettingsRow | null>(response, "Failed to load settings.");
}

async function loadLatestBodyweight(client: SupabaseLikeClient, userId: string) {
  const response = await client
    .from("weight_logs")
    .select("weight_kg, logged_at")
    .eq("user_id", userId)
    .order("logged_at", { ascending: false })
    .limit(1);

  const rows = await expectNoError<WeightLogRow[] | null>(response, "Failed to load latest bodyweight.");
  return [...(rows ?? [])].sort((left, right) => compareIso(right.logged_at ?? "", left.logged_at ?? ""))[0] ?? null;
}

async function loadBodyweightHistory(client: SupabaseLikeClient, userId: string, now: Date, timeZone = "UTC") {
  const rows = await readAllRows<WeightLogRow>(() => client.from("weight_logs")
    .select("weight_kg, logged_at").eq("user_id", userId)
    .gte("logged_at", windowStart(now, BODYWEIGHT_WINDOW_DAYS)).order("logged_at", { ascending: false }).order("id", { ascending: false }));
  return rows.filter((row) => positiveNumberOrNull(row.weight_kg) != null && dateOnly(row.logged_at))
    .sort((a,b) => compareIso(b.logged_at ?? "", a.logged_at ?? "")).slice(0, BODYWEIGHT_HISTORY_LIMIT)
    .sort((a,b) => compareIso(a.logged_at ?? "", b.logged_at ?? ""))
    .map((row) => ({ date: getDateStringInTimeZone(new Date(row.logged_at!), timeZone), weight_kg: positiveNumberOrNull(row.weight_kg)! }));
}

function workoutDate(row: WorkoutRow, timeZone: string) {
  if (dateOnly(row.workout_date)) return dateOnly(row.workout_date);
  return row.logged_at ? getDateStringInTimeZone(new Date(row.logged_at), timeZone) : "";
}
async function loadRecentWorkouts(client: SupabaseLikeClient, userId: string, now: Date, timeZone = "UTC") {
  const fromDate = addDaysToDateString(getCurrentDateString({ now, timeZone, browserTimeZone: "UTC" }), -(TRAINING_WINDOW_DAYS - 1));
  return await readAllRows<WorkoutRow>(() => client.from("workouts").select("id, workout_date, logged_at")
    .eq("user_id", userId).gte("workout_date", fromDate).order("workout_date", { ascending: true }).order("id", { ascending: true }));
}
async function loadWorkoutExercises(client: SupabaseLikeClient, userId: string, workoutIds: Array<number | string>) {
  return await readRowsForIds<WorkoutExerciseRow>(workoutIds, (ids) => client.from("workout_exercises")
    .select("id, workout_id, exercise_id, user_exercise_id, order_index").eq("user_id", userId).in("workout_id", ids)
    .order("id", { ascending: true }));
}
async function loadExerciseSets(client: SupabaseLikeClient, ids: Array<number | string>) {
  return await readRowsForIds<ExerciseSetRow>(ids, (batch) => client.from("exercise_sets")
    .select("workout_exercise_id, set_number, reps, weight_kg, rpe, is_completed, set_type, logged_at")
    .in("workout_exercise_id", batch).eq("is_completed", true).order("id", { ascending: true }));
}
async function loadOfficialMetadata(client: SupabaseLikeClient, ids: string[]) {
  const rows = await readRowsForIds<ExerciseMetadataRow>(ids, (batch) => client.from("exercises")
    .select("id, canonical_name, variation, equipment, primary_muscle, movement_pattern").in("id", batch).order("id", { ascending: true }));
  return new Map(rows.map((row) => [row.id, row]));
}
async function loadUserExerciseMetadata(client: SupabaseLikeClient, userId: string, ids: string[]) {
  const rows = await readRowsForIds<ExerciseMetadataRow>(ids, (batch) => client.from("user_exercises")
    .select("id, canonical_name, variation, equipment, primary_muscle, movement_pattern").eq("user_id", userId).in("id", batch).order("id", { ascending: true }));
  return new Map(rows.map((row) => [row.id, row]));
}

function formatExerciseName(metadata: ExerciseMetadataRow | null, fallbackName: string | null) {
  const canonicalName = safeText(metadata?.canonical_name);
  if (!canonicalName) {
    return safeText(fallbackName);
  }

  const variation = safeText(metadata?.variation);
  if (!variation || variation.toLowerCase() === "base") {
    return canonicalName;
  }

  const readableVariation = variation.replace(/-/g, " ");
  if (canonicalName.toLowerCase().startsWith(readableVariation.toLowerCase())) {
    return canonicalName;
  }

  return `${readableVariation} ${canonicalName}`;
}

function normalizeRpe(value: number | null | undefined) {
  const numberValue = finiteNumber(value);
  if (numberValue == null || numberValue < 0 || numberValue > 10) {
    return null;
  }
  return roundTo(numberValue, 1);
}

function buildSet(row: ExerciseSetRow): LiftingSet | null {
  if (row.is_completed !== true || isWarmupSetType(row.set_type)) {
    return null;
  }

  const reps = positiveIntegerOrNull(row.reps);
  if (reps == null) {
    return null;
  }

  const setNumber = positiveIntegerOrNull(row.set_number) ?? 1;
  return {
    set_number: setNumber,
    reps,
    external_load_kg: positiveNumberOrNull(row.weight_kg),
    rpe: normalizeRpe(row.rpe),
  };
}

function summarizeExposure(exposure: LiftingExposure) {
  let best: { load: number; reps: number } | null = null;
  for (const set of exposure.sets) {
    const load = set.external_load_kg ?? 0;
    const candidate = { load, reps: set.reps };
    if (
      !best ||
      candidate.load > best.load ||
      (candidate.load === best.load && candidate.reps > best.reps)
    ) {
      best = candidate;
    }
  }
  return best;
}

function averageSummaries(summaries: Array<{ load: number; reps: number }>) {
  const count = summaries.length || 1;
  return {
    load: summaries.reduce((total, row) => total + row.load, 0) / count,
    reps: summaries.reduce((total, row) => total + row.reps, 0) / count,
  };
}

function progressionSignal(exposures: LiftingExposure[]): ProgressionSignal {
  const summaries = exposures.map(summarizeExposure).filter((row): row is { load: number; reps: number } => row != null);
  if (summaries.length < 3) {
    return "insufficient_data";
  }

  const baseline = averageSummaries(summaries.slice(0, 2));
  const recent = averageSummaries(summaries.slice(-2));
  const weighted = summaries.some((summary) => summary.load > 0);

  if (!weighted) {
    const repsDelta = recent.reps - baseline.reps;
    const repsUpThreshold = Math.max(2, baseline.reps * 0.15);
    const repsFlatThreshold = Math.max(1, baseline.reps * 0.1);
    if (repsDelta >= repsUpThreshold) {
      return "up";
    }
    if (Math.abs(repsDelta) <= repsFlatThreshold) {
      return "flat";
    }
    return "inconsistent";
  }

  const loadDelta = recent.load - baseline.load;
  const repsDelta = recent.reps - baseline.reps;
  const loadThreshold = Math.max(2.5, baseline.load * 0.05);
  const loadFlatThreshold = Math.max(2.5, baseline.load * 0.05);
  const repsUpThreshold = Math.max(2, baseline.reps * 0.15);
  const repsFlatThreshold = Math.max(1, baseline.reps * 0.1);

  if (
    (loadDelta >= loadThreshold && Math.abs(repsDelta) <= repsFlatThreshold) ||
    (Math.abs(loadDelta) <= loadFlatThreshold && repsDelta >= repsUpThreshold)
  ) {
    return "up";
  }

  if (Math.abs(loadDelta) <= loadFlatThreshold && Math.abs(repsDelta) <= repsFlatThreshold) {
    return "flat";
  }

  return "inconsistent";
}

async function buildLiftingExport(
  client: SupabaseLikeClient,
  userId: string,
  now: Date,
  notes: AthleteProfileExportDataQualityNote[],
  timeZone = "UTC",
): Promise<AthleteProfileExport["lifting"]> {
  const workouts = await loadRecentWorkouts(client, userId, now, timeZone);
  const workoutDateById = new Map(workouts.map((workout) => [workout.id, workoutDate(workout, timeZone)]));
  const workoutExercises = await loadWorkoutExercises(client, userId, workouts.map((workout) => workout.id));
  const sets = await loadExerciseSets(client, workoutExercises.map((exercise) => exercise.id));
  const setsByWorkoutExerciseId = new Map<number | string, ExerciseSetRow[]>();

  for (const set of sets) {
    const parsedSet = buildSet(set);
    if (!parsedSet) {
      continue;
    }
    const list = setsByWorkoutExerciseId.get(set.workout_exercise_id) ?? [];
    list.push(set);
    setsByWorkoutExerciseId.set(set.workout_exercise_id, list);
  }

  const officialIds = Array.from(new Set(workoutExercises.map((row) => row.exercise_id).filter((value): value is string => Boolean(value))));
  const userExerciseIds = Array.from(new Set(workoutExercises.map((row) => row.user_exercise_id).filter((value): value is string => Boolean(value))));
  const [officialMetadata, userMetadata] = await Promise.all([
    loadOfficialMetadata(client, officialIds),
    loadUserExerciseMetadata(client, userId, userExerciseIds),
  ]);

  const grouped = new Map<string, {
    sourceType: "official" | "user";
    sourceId: string;
    fallbackName: string | null;
    exposures: Map<string, LiftingSet[]>;
  }>();

  let completedSetCount = 0;
  let rpeSetCount = 0;

  for (const workoutExercise of workoutExercises) {
    const sourceType = workoutExercise.exercise_id ? "official" : workoutExercise.user_exercise_id ? "user" : null;
    const sourceId = workoutExercise.exercise_id ?? workoutExercise.user_exercise_id ?? null;
    if (!sourceType || !sourceId) {
      continue;
    }

    const date = workoutDateById.get(workoutExercise.workout_id);
    if (!date) {
      continue;
    }

    const parsedSets = (setsByWorkoutExerciseId.get(workoutExercise.id) ?? [])
      .map(buildSet)
      .filter((set): set is LiftingSet => set != null)
      .sort((left, right) => left.set_number - right.set_number);

    if (parsedSets.length === 0) {
      continue;
    }

    completedSetCount += parsedSets.length;
    rpeSetCount += parsedSets.filter((set) => set.rpe != null).length;

    const groupKey = `${sourceType}:${sourceId}`;
    const group = grouped.get(groupKey) ?? {
      sourceType,
      sourceId,
      fallbackName: null,
      exposures: new Map<string, LiftingSet[]>(),
    };

    const existingSets = group.exposures.get(date) ?? [];
    group.exposures.set(date, [...existingSets, ...parsedSets].sort((left, right) => left.set_number - right.set_number));
    grouped.set(groupKey, group);
  }

  if (completedSetCount === 0) {
    addNote(notes, "no_completed_lifting_sets", "warning", "No completed lifting sets were found in the recent training window.");
  } else if (grouped.size < 2 || Array.from(grouped.values()).reduce((total, group) => total + group.exposures.size, 0) < 3) {
    addNote(notes, "sparse_lifting_evidence", "warning", "Recent lifting evidence is sparse.");
  }

  if (completedSetCount > 0 && rpeSetCount / completedSetCount < 0.5) {
    addNote(notes, "low_effort_rpe_coverage", "info", "Most recent lifting sets do not include RPE or effort values.");
  }

  const exercises = Array.from(grouped.values())
    .map((group) => {
      const metadata = group.sourceType === "official"
        ? officialMetadata.get(group.sourceId) ?? null
        : userMetadata.get(group.sourceId) ?? null;
      const name = formatExerciseName(metadata, group.fallbackName);
      const metadataFields = {
        name,
        movement_pattern: safeText(metadata?.movement_pattern),
        primary_muscle: safeText(metadata?.primary_muscle),
        equipment: safeText(metadata?.equipment),
      };

      if (!metadataFields.name || !metadataFields.movement_pattern || !metadataFields.primary_muscle || !metadataFields.equipment) {
        addNote(notes, "missing_exercise_metadata", "info", "Some exercises are missing safe catalog metadata.");
      }

      const exposures = Array.from(group.exposures.entries())
        .map(([date, exposureSets]) => ({
          date,
          sets: exposureSets,
        }))
        .sort((left, right) => compareIso(right.date, left.date))
        .slice(0, LIFTING_EXPOSURE_LIMIT)
        .sort((left, right) => compareIso(left.date, right.date));

      return {
        sortKey: metadataFields.name ?? group.fallbackName ?? "Exercise",
        metadataFields,
        exposures,
      };
    })
    .filter((exercise) => exercise.exposures.length > 0)
    .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    .map((exercise, index) => ({
      exercise_ref: `exercise_${String(index + 1).padStart(3, "0")}`,
      ...exercise.metadataFields,
      progression_signal: progressionSignal(exercise.exposures),
      exposures: exercise.exposures,
    }));

  return { exercises };
}

function normalizeCardioModality(row: HealthActivityRow): AthleteProfileExport["cardio"]["activities"][number]["modality"] | null {
  const text = `${row.activity_type ?? ""} ${row.name ?? ""}`.toLowerCase();
  if (/\bruck\b/.test(text)) return "ruck";
  if (/\b(run|running|jog)\b/.test(text)) return "run";
  if (/\bwalk/.test(text)) return "walk";
  if (/\b(cycling|cycle|bike|bicycle|ride)\b/.test(text)) return "bike";
  if (/\b(row|rowing|erg)\b/.test(text)) return "row";
  if (/\bswim/.test(text)) return "swim";
  if (/\bhik/.test(text)) return "hike";
  if (/\b(stair|stepper|stairs)\b/.test(text)) return "stairs";
  if (/\belliptical\b/.test(text)) return "elliptical";
  if (/\b(cardio|conditioning|hiit|circuit|metcon|zone 2)\b/.test(text)) return "conditioning";
  return null;
}

function readObjectMetric(
  source: unknown,
  keys: string[],
  nestedSources: Array<{ sourceKey: string; keys: string[] }> = [],
) {
  const object = objectOrNull(source);
  if (!object) {
    return null;
  }

  for (const key of keys) {
    const value = finiteNumber(object[key]);
    if (value != null) {
      return value;
    }
  }

  for (const nested of nestedSources) {
    const nestedObject = objectOrNull(object[nested.sourceKey]);
    if (!nestedObject) {
      continue;
    }
    for (const key of nested.keys) {
      const value = finiteNumber(nestedObject[key]);
      if (value != null) {
        return value;
      }
    }
  }

  return null;
}

function healthActivityMetricCandidates(
  row: HealthActivityRow,
  directValue: unknown,
  keys: string[],
  nestedSources: Array<{ sourceKey: string; keys: string[] }> = [],
) {
  return [
    readObjectMetric(row.manual_overrides, keys, nestedSources),
    directValue,
    readObjectMetric(row.summary, keys, nestedSources),
  ];
}

function healthActivityIntegerMetric(
  row: HealthActivityRow,
  directValue: unknown,
  keys: string[],
  nestedSources: Array<{ sourceKey: string; keys: string[] }> = [],
) {
  for (const value of healthActivityMetricCandidates(row, directValue, keys, nestedSources)) {
    const metric = positiveIntegerOrNull(value);
    if (metric != null) {
      return metric;
    }
  }
  return null;
}

function healthActivityNumberMetric(
  row: HealthActivityRow,
  directValue: unknown,
  keys: string[],
  precision = 2,
  nestedSources: Array<{ sourceKey: string; keys: string[] }> = [],
) {
  for (const value of healthActivityMetricCandidates(row, directValue, keys, nestedSources)) {
    const metric = positiveNumberOrNull(value, precision);
    if (metric != null) {
      return metric;
    }
  }
  return null;
}

const heartRateNestedMetricSources = [
  {
    sourceKey: "heart_rate",
    keys: ["average", "avg", "mean", "max", "maximum", "average_bpm", "avg_bpm", "max_bpm"],
  },
  {
    sourceKey: "heartRate",
    keys: ["average", "avg", "mean", "max", "maximum", "averageBpm", "avgBpm", "maxBpm"],
  },
  {
    sourceKey: "hr",
    keys: ["average", "avg", "mean", "max", "maximum", "average_bpm", "avg_bpm", "max_bpm"],
  },
];

async function buildCardioExport(client: SupabaseLikeClient, userId: string, now: Date, notes: AthleteProfileExportDataQualityNote[]) {
  const rows = await readAllRows<HealthActivityRow>(() => client
    .from("health_activities")
    .select("activity_type, name, start_time, duration_seconds, distance_m, calories, avg_hr, max_hr, summary, manual_overrides")
    .eq("user_id", userId)
    .gte("start_time", windowStart(now, TRAINING_WINDOW_DAYS))
    .order("start_time", { ascending: true })
    .order("id", { ascending: true }));
  const activities = ([...(rows ?? [])]
    .map((row) => {
      const modality = normalizeCardioModality(row);
      if (!modality || !row.start_time) {
        return null;
      }

      return {
        started_at: row.start_time,
        modality,
        duration_seconds: healthActivityIntegerMetric(row, row.duration_seconds, ["duration_seconds", "durationSeconds"]),
        distance_m: healthActivityNumberMetric(row, row.distance_m, ["distance_m", "distanceMeters", "distance_meters"], 1),
        calories_kcal: healthActivityIntegerMetric(row, row.calories, ["calories", "calories_kcal", "caloriesKcal"]),
        avg_hr_bpm: healthActivityIntegerMetric(
          row,
          row.avg_hr,
          [
            "avg_hr",
            "avgHr",
            "avg_hr_bpm",
            "avgHrBpm",
            "average_hr",
            "averageHr",
            "average_heart_rate",
            "averageHeartRate",
            "average_bpm",
            "averageBpm",
            "heart_rate_avg",
            "heartRateAverage",
          ],
          heartRateNestedMetricSources.map((source) => ({
            sourceKey: source.sourceKey,
            keys: source.keys.filter((key) => !key.toLowerCase().startsWith("max")),
          })),
        ),
        max_hr_bpm: healthActivityIntegerMetric(
          row,
          row.max_hr,
          [
            "max_hr",
            "maxHr",
            "max_hr_bpm",
            "maxHrBpm",
            "maximum_hr",
            "maximumHr",
            "max_heart_rate",
            "maxHeartRate",
            "maximum_heart_rate",
            "maximumHeartRate",
            "max_bpm",
            "maxBpm",
          ],
          heartRateNestedMetricSources.map((source) => ({
            sourceKey: source.sourceKey,
            keys: source.keys.filter((key) => key.toLowerCase().includes("max")),
          })),
        ),
      };
    })
    .filter((row) => row != null) as AthleteProfileExport["cardio"]["activities"])
    .sort((left, right) => compareIso(left.started_at, right.started_at));

  if (activities.length === 0) {
    addNote(notes, "no_cardio", "warning", "No recent cardio activity summaries were found.");
  } else if (activities.length < 3) {
    addNote(notes, "sparse_cardio", "info", "Recent cardio activity evidence is sparse.");
  }

  return { activities };
}

export async function buildAthleteProfileExport(input: BuildAthleteProfileExportInput): Promise<AthleteProfileExport> {
  const now = input.now ?? new Date();
  const notes: AthleteProfileExportDataQualityNote[] = [];

  const profileLoad = withExportFallback({
      section: "profile",
      notes,
      code: "profile_context_unavailable",
      message: "Profile context could not be loaded, so profile fields are limited.",
      fallback: null,
      load: () => loadProfile(input.client, input.userId),
    });
  const timeZoneLoad = profileLoad.then((profile) => {
    try { new Intl.DateTimeFormat("en", { timeZone: profile?.timezone || "UTC" }); return profile?.timezone || "UTC"; }
    catch { return "UTC"; }
  });
  const [profile, settings, latestBodyweight, bodyweightHistory, lifting, cardio, progression] = await Promise.all([
    profileLoad,
    withExportFallback({
      section: "builder_preferences",
      notes,
      code: "builder_preferences_unavailable",
      message: "Builder preferences could not be loaded, so defaults were used.",
      fallback: null,
      load: () => loadSettings(input.client, input.userId),
    }),
    withExportFallback({
      section: "latest_bodyweight",
      notes,
      code: "latest_bodyweight_unavailable",
      message: "Latest bodyweight could not be loaded.",
      fallback: null,
      load: () => loadLatestBodyweight(input.client, input.userId),
    }),
    withExportFallback({
      section: "bodyweight_history",
      notes,
      code: "bodyweight_history_unavailable",
      message: "Bodyweight history could not be loaded.",
      fallback: [],
      load: async () => loadBodyweightHistory(input.client, input.userId, now, await timeZoneLoad),
    }),
    withExportFallback({
      section: "lifting",
      notes,
      code: "lifting_export_unavailable",
      message: "Recent lifting data could not be loaded.",
      fallback: { exercises: [] },
      load: async () => buildLiftingExport(input.client, input.userId, now, notes, await timeZoneLoad),
    }),
    withExportFallback({
      section: "cardio",
      notes,
      code: "cardio_export_unavailable",
      message: "Recent cardio data could not be loaded.",
      fallback: { activities: [] },
      load: () => buildCardioExport(input.client, input.userId, now, notes),
    }),
    // Derived, read-only. A database without progression omits it silently.
    withExportFallback({
      section: "progression",
      notes,
      code: "progression_export_unavailable",
      message: "Saker progression could not be loaded.",
      fallback: null,
      load: async () => {
        // The emergency switch also keeps progression out of the export.
        if (!isProgressionEnabled()) return null;
        const result = await buildProgressionExport({
          client: input.client,
          ledgerFrom: new Date(windowStart(now, TRAINING_WINDOW_DAYS)),
        });
        if (result.kind === "error") throw result.error instanceof Error ? result.error : new Error("progression export failed");
        if (result.kind !== "ok") return null;
        // An unexpected server shape loses this section only, never the whole export.
        const parsed = athleteProfileExportProgressionSchema.safeParse(result.data);
        if (!parsed.success) throw new Error("progression export shape");
        return parsed.data;
      },
    }),
  ]);

  if (bodyweightHistory.length === 0 && !hasNote(notes, "bodyweight_history_unavailable")) {
    addNote(notes, "no_recent_bodyweight", "warning", "No recent bodyweight logs were found.");
  } else if (bodyweightHistory.length < 3 && !hasNote(notes, "bodyweight_history_unavailable")) {
    addNote(notes, "sparse_bodyweight", "info", "Recent bodyweight history is sparse.");
  }

  const heightCm = positiveNumberOrNull(profile?.height_cm, 1);
  if (heightCm == null && !hasNote(notes, "profile_context_unavailable")) {
    addNote(notes, "missing_height", "info", "Height is not set in profile settings.");
  }

  const exportBody: AthleteProfileExport = {
    schema_version: ATHLETE_PROFILE_EXPORT_SCHEMA_VERSION,
    generated_at: now.toISOString(),
    windows: {
      bodyweight_days: BODYWEIGHT_WINDOW_DAYS,
      training_days: TRAINING_WINDOW_DAYS,
    },
    profile: {
      sex: normalizeSex(profile?.sex),
      height_cm: heightCm,
      unit_system: normalizeUnitSystem(profile?.unit_system),
      latest_bodyweight_kg: positiveNumberOrNull(latestBodyweight?.weight_kg),
      bodyweight_history: bodyweightHistory,
      bodyweight_history_is_sparse: bodyweightHistory.length < 3,
    },
    builder_preferences: {
      preferred_effort_mode: normalizePreferredEffortMode(settings?.preferred_effort_mode),
    },
    manual_context: {
      goals: safeText(profile?.manual_goals),
      injuries_limitations: safeText(profile?.manual_injuries_limitations),
      training_schedule_constraints: safeText(profile?.manual_training_schedule_constraints),
      equipment_constraints: safeText(profile?.manual_equipment_constraints),
      coach_notes: safeText(profile?.manual_coach_notes),
      experience_level: safeText(profile?.manual_experience_level),
    },
    lifting,
    cardio,
    progression,
    data_quality: {
      notes: notes.sort((left, right) => left.code.localeCompare(right.code)),
    },
  };

  return athleteProfileExportSchema.parse(exportBody);
}
