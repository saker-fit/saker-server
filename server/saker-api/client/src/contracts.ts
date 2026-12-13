// Portable application contract shared by the server projection and private client.
// Decoders deliberately copy declared fields so internal metadata cannot escape.
export type Decoder<T> = (value: unknown) => T;
export type Decoded<D> = D extends Decoder<infer T> ? T : never;
function fail(): never {
  throw new TypeError('Invalid Saker API response.');
}
export function object<S extends Record<string, Decoder<unknown>>>(
  shape: S,
): Decoder<{ [K in keyof S]: Decoded<S[K]> }> {
  return (value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
      return fail();
    const input = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(shape).map(([key, decode]) => [key, decode(input[key])]),
    ) as { [K in keyof S]: Decoded<S[K]> };
  };
}
export const text: Decoder<string> = (v) =>
  typeof v === 'string' && v.length <= 65536 ? v : fail();
export const number: Decoder<number> = (v) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fail();
export const boolean: Decoder<boolean> = (v) =>
  typeof v === 'boolean' ? v : fail();
export const id: Decoder<string> = (v) =>
  typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    v,
  )
    ? v
    : fail();
export const timestamp: Decoder<string> = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
  Number.isFinite(Date.parse(v))
    ? v
    : fail();
export const date: Decoder<string> = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
    ? v
    : fail();
export const nullable =
  <T>(decode: Decoder<T>): Decoder<T | null> =>
  (v) =>
    v === null ? null : decode(v);
export const array =
  <T>(decode: Decoder<T>, maximum = 1000): Decoder<T[]> =>
  (v) =>
    Array.isArray(v) && v.length <= maximum ? v.map(decode) : fail();
export const meDecoder = object({
  id,
  instance_id: id,
  permissions: array(text, 32),
});
export const weightDecoder = object({
  id,
  weight_kg: number,
  logged_at: timestamp,
  source: text,
});
export const workoutShape = {
  id,
  name: text,
  logged_at: timestamp,
  workout_date: nullable(date),
  duration_seconds: nullable(number),
  completion_status: text,
};
export const workoutDecoder = object(workoutShape);
export const workoutDetailDecoder = object({
  ...workoutShape,
  notes: nullable(text),
  exercises: array(
    object({
      id,
      name: text,
      equipment: nullable(text),
      sets: array(
        object({
          id,
          set_number: number,
          set_type: nullable(text),
          reps: nullable(number),
          weight_kg: nullable(number),
          effective_resistance_kg: nullable(number),
          duration_seconds: nullable(number),
          distance_m: nullable(number),
          rpe: nullable(number),
          completed: boolean,
        }),
      ),
    }),
  ),
});
export const plannerDecoder = object({
  id,
  kind: (v) => (v === 'workout' || v === 'recovery' ? v : fail()),
  name: text,
  scheduled_date: date,
  duration_minutes: nullable(number),
  completed: boolean,
  skipped: boolean,
  workout_id: nullable(id),
});
export const recoveryDecoder = object({
  id,
  type: text,
  started_at: timestamp,
  ended_at: timestamp,
  duration_seconds: number,
  source: text,
  temperature_celsius: nullable(number),
  notes: nullable(text),
});
export const nutritionDecoder = object({
  from: timestamp,
  to: timestamp,
  entry_count: number,
  energy_kcal: number,
  protein_g: number,
  carbs_g: number,
  fat_g: number,
});
// Sync revision of the stored record; a change preview names it as expected_version.
export const version: Decoder<number> = (v) =>
  typeof v === 'number' &&
  Number.isSafeInteger(v) &&
  v >= 1 &&
  v <= 9007199254740991
    ? v
    : fail();
const optionalNumber = nullable(number);
const optionalText = nullable(text);
export const contextDecoder = object({
  units: nullable(
    object({
      system: text,
      weight: text,
      distance: text,
      height: text,
      temperature: text,
    }),
  ),
  time_zone: optionalText,
  weight_goal: nullable(
    object({
      starting_weight_kg: number,
      target_weight_kg: number,
      start_date: date,
      target_date: date,
      mode: text,
    }),
  ),
  nutrition_targets: nullable(
    object({
      mode: text,
      goal_direction: text,
      goal_pace: text,
      start_date: nullable(date),
      end_date: nullable(date),
      same_every_day: boolean,
      days: array(
        object({
          day_index: number,
          energy_kcal: optionalNumber,
          protein_g: optionalNumber,
          carbs_g: optionalNumber,
          fat_g: optionalNumber,
        }),
        7,
      ),
    }),
  ),
  program: nullable(
    object({
      id,
      name: text,
      start_date: nullable(date),
      week_count: number,
      current_phase: optionalText,
      version,
    }),
  ),
  training: nullable(
    object({
      window_start: optionalText,
      window_end: optionalText,
      experience_level: optionalText,
      goals: optionalText,
      injuries_limitations: optionalText,
      schedule_constraints: optionalText,
      equipment_constraints: optionalText,
      max_heart_rate_bpm: optionalNumber,
      preferred_effort_mode: optionalText,
    }),
  ),
});
export const healthSummaryDecoder = object({
  id,
  date,
  steps: optionalNumber,
  sleep_seconds: optionalNumber,
  resting_hr: optionalNumber,
  hrv_rmssd: optionalNumber,
  active_kcal: optionalNumber,
  total_kcal: optionalNumber,
  source: optionalText,
  version,
});
export const healthActivityDecoder = object({
  id,
  type: text,
  name: optionalText,
  started_at: timestamp,
  duration_seconds: optionalNumber,
  distance_m: optionalNumber,
  calories: optionalNumber,
  avg_hr: optionalNumber,
  max_hr: optionalNumber,
  source: optionalText,
  version,
});
export const programDecoder = object({
  id,
  name: text,
  description: optionalText,
  active: boolean,
  start_date: nullable(date),
  week_count: number,
  current_phase: optionalText,
  version,
});
export const routineDecoder = object({
  id,
  name: text,
  folder: optionalText,
  exercises: array(
    object({
      id,
      name: text,
      equipment: optionalText,
      order: optionalNumber,
      target_sets: optionalNumber,
      target_reps: optionalNumber,
      rest_seconds: optionalNumber,
      notes: optionalText,
      sets: array(
        object({
          id,
          set_number: number,
          set_type: optionalText,
          target_reps: optionalNumber,
          target_weight_kg: optionalNumber,
          target_rpe: optionalNumber,
        }),
      ),
    }),
  ),
  version,
});
// Nutrients are entry totals (stored per-unit value times quantity).
export const foodLogDecoder = object({
  id,
  name: text,
  brand: optionalText,
  logged_at: timestamp,
  quantity: number,
  quantity_unit: text,
  serving_size_g: optionalNumber,
  serving_description: optionalText,
  energy_kcal: number,
  protein_g: number,
  carbs_g: number,
  fat_g: number,
  fiber_g: optionalNumber,
  sugar_g: optionalNumber,
  sodium_g: optionalNumber,
  source: text,
  version,
});
export const waterDecoder = object({
  id,
  amount_ml: number,
  logged_at: timestamp,
  version,
});
export const fastingDecoder = object({
  id,
  started_at: timestamp,
  ended_at: nullable(timestamp),
  target_hours: number,
  ended_reason: optionalText,
  active: boolean,
  version,
});
export interface Page<T> {
  readonly items: T[];
  readonly has_more: boolean;
  readonly next_page_token?: string;
}
export function pageDecoder<T>(decode: Decoder<T>): Decoder<Page<T>> {
  return (v) => {
    const base = object({ items: array(decode, 100), has_more: boolean })(v);
    const token = (v as Record<string, unknown>).next_page_token;
    if (base.has_more) {
      if (
        base.items.length === 0 ||
        typeof token !== 'string' ||
        !/^[A-Za-z0-9_-]{1,512}$/.test(token)
      )
        return fail();
      return { ...base, next_page_token: token };
    }
    if (token !== undefined) return fail();
    return base;
  };
}
export type Me = Decoded<typeof meDecoder>;
export type WeightEntry = Decoded<typeof weightDecoder>;
export type Workout = Decoded<typeof workoutDecoder>;
export type WorkoutDetail = Decoded<typeof workoutDetailDecoder>;
export type PlannerEntry = Decoded<typeof plannerDecoder>;
export type RecoverySession = Decoded<typeof recoveryDecoder>;
export type NutritionSummary = Decoded<typeof nutritionDecoder>;
export type TrainingContext = Decoded<typeof contextDecoder>;
export type HealthSummary = Decoded<typeof healthSummaryDecoder>;
export type HealthActivity = Decoded<typeof healthActivityDecoder>;
export type TrainingProgramSummary = Decoded<typeof programDecoder>;
export type Routine = Decoded<typeof routineDecoder>;
export type FoodLogEntry = Decoded<typeof foodLogDecoder>;
export type WaterEntry = Decoded<typeof waterDecoder>;
export type FastingSession = Decoded<typeof fastingDecoder>;

// PROG-04 progression (docs/PROGRESSION_CLIENT_CONTRACT.md, schema_version 1).
// Advertised as progression_v1 only when the instance enables it. Unknown keys
// are ignored so additive server fields never break a client; `details` is a
// loose per-kind record and is copied as-is.
export const progressionCapability = 'progression_v1';
const schemaVersion: Decoder<1> = (v) => (v === 1 ? v : fail());
export const integer: Decoder<number> = (v) =>
  typeof v === 'number' && Number.isSafeInteger(v) ? v : fail();
const looseRecord: Decoder<Readonly<Record<string, unknown>>> = (v) => {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return fail();
  return { ...(v as Record<string, unknown>) };
};
const numberRecord: Decoder<Readonly<Record<string, number>>> = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return fail();
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([key, value]) => [
      key,
      number(value),
    ]),
  );
};
export const progressionTrackDecoder = object({
  xp: integer,
  level: integer,
  level_start_xp: integer,
  next_level_xp: integer,
  xp_into_level: integer,
  xp_to_next_level: integer,
  level_progress: number,
});
export const xpEventDecoder = object({
  id: integer,
  source_kind: text,
  source_ref: optionalText,
  track: text,
  xp: integer,
  ranked: boolean,
  evidence_class: optionalText,
  occurred_at: timestamp,
  local_day: date,
  rule_version: integer,
  title: optionalText,
  details: looseRecord,
});
const pendingProgressionDecoder = object({
  schema_version: schemaVersion,
  status: (v): 'pending' => (v === 'pending' ? v : fail()),
  queued: boolean,
  rule_version: integer,
});
const readyProgressionDecoder = object({
  schema_version: schemaVersion,
  status: (v): 'ready' => (v === 'ready' ? v : fail()),
  queued: boolean,
  rule_version: integer,
  total_xp: integer,
  xp: integer,
  level: integer,
  level_start_xp: integer,
  next_level_xp: integer,
  xp_into_level: integer,
  xp_to_next_level: integer,
  level_progress: number,
  title: text,
  title_key: text,
  tracks: object({
    run: progressionTrackDecoder,
    ride: progressionTrackDecoder,
    strength: progressionTrackDecoder,
    move: progressionTrackDecoder,
  }),
  general_xp: integer,
  ranked_xp_week: integer,
  ranked_xp_30d: integer,
  this_week: object({
    week_start: date,
    xp: integer,
    ranked_xp: integer,
    active_days: integer,
    by_track: numberRecord,
    by_source: numberRecord,
  }),
  consistency: object({
    current_week_met: boolean,
    streak_weeks: integer,
    rest_passes_used: integer,
    min_active_days: integer,
  }),
  badges: object({ earned_tiers: integer, total_tiers: integer }),
  next_badges: array(
    object({
      badge_key: text,
      badge_name: text,
      tier_index: integer,
      title: text,
      rarity: text,
      threshold: number,
      unit: text,
      value: number,
      progress: number,
      xp: integer,
    }),
    100,
  ),
  recent_events: array(xpEventDecoder, 100),
  first_computed_at: nullable(timestamp),
  updated_at: nullable(timestamp),
  last_computed_at: nullable(timestamp),
});
export const progressionSummaryDecoder: Decoder<
  PendingProgression | ReadyProgression
> = (v) =>
  (v as Record<string, unknown> | null)?.status === 'pending'
    ? pendingProgressionDecoder(v)
    : readyProgressionDecoder(v);
export const xpEventsPageDecoder = object({
  schema_version: schemaVersion,
  events: array(xpEventDecoder, 200),
  next_cursor: nullable(
    object({ before_occurred_at: timestamp, before_id: integer }),
  ),
});
export type ProgressionTrack = Decoded<typeof progressionTrackDecoder>;
export type XpEvent = Decoded<typeof xpEventDecoder>;
export type PendingProgression = Decoded<typeof pendingProgressionDecoder>;
export type ReadyProgression = Decoded<typeof readyProgressionDecoder>;
export type ProgressionSummary = PendingProgression | ReadyProgression;
export type XpEventsPage = Decoded<typeof xpEventsPageDecoder>;
export type XpEventsCursor = NonNullable<XpEventsPage['next_cursor']>;
