import { z } from "zod";

export const ATHLETE_PROFILE_EXPORT_SCHEMA_VERSION = "athlete_profile_export.v1" as const;

const isoDateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoDateTimeStringSchema = z.string().min(1);

const dataQualityNoteSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(["info", "warning"]),
  message: z.string().min(1),
}).strict();

const bodyweightEntrySchema = z.object({
  date: isoDateStringSchema,
  weight_kg: z.number().positive(),
}).strict();

const liftingSetSchema = z.object({
  set_number: z.number().int().positive(),
  reps: z.number().int().positive(),
  external_load_kg: z.number().positive().nullable(),
  rpe: z.number().min(0).max(10).nullable(),
}).strict();

const liftingExposureSchema = z.object({
  date: isoDateStringSchema,
  sets: z.array(liftingSetSchema),
}).strict();

const liftingExerciseSchema = z.object({
  exercise_ref: z.string().regex(/^exercise_\d{3}$/),
  name: z.string().min(1).nullable(),
  movement_pattern: z.string().min(1).nullable(),
  primary_muscle: z.string().min(1).nullable(),
  equipment: z.string().min(1).nullable(),
  progression_signal: z.enum([
    "insufficient_data",
    "up",
    "flat",
    "inconsistent",
  ]),
  exposures: z.array(liftingExposureSchema).max(8),
}).strict();

const cardioActivitySchema = z.object({
  started_at: isoDateTimeStringSchema,
  modality: z.enum([
    "run",
    "walk",
    "bike",
    "row",
    "swim",
    "hike",
    "stairs",
    "elliptical",
    "ruck",
    "conditioning",
  ]),
  duration_seconds: z.number().int().positive().nullable(),
  distance_m: z.number().positive().nullable(),
  calories_kcal: z.number().positive().nullable(),
  avg_hr_bpm: z.number().int().positive().nullable(),
  max_hr_bpm: z.number().int().positive().nullable(),
}).strict();

const progressionLevelSchema = z.object({
  level: z.number().int().positive(),
  xp: z.number().int().nonnegative(),
  level_start_xp: z.number().int().nonnegative(),
  next_level_xp: z.number().int().nonnegative(),
  xp_to_next_level: z.number().int().nonnegative(),
}).strict();

/**
 * Saker progression (XP, levels, server badges): derived by Saker from the
 * athlete's training, read-only, never importable. Null when the database has
 * no progression yet.
 */
export const athleteProfileExportProgressionSchema = z.object({
  derived: z.literal(true),
  read_only: z.literal(true),
  schema_version: z.literal(1),
  status: z.enum(["ready", "pending"]),
  rule_version: z.number().int().nullable(),
  saker_level: progressionLevelSchema.extend({
    title: z.string().min(1),
    title_key: z.string().min(1),
  }).strict().nullable(),
  tracks: z.object({
    run: progressionLevelSchema,
    ride: progressionLevelSchema,
    strength: progressionLevelSchema,
    move: progressionLevelSchema,
  }).strict().nullable(),
  general_xp: z.number().int().nonnegative().nullable(),
  badges: z.array(z.object({
    key: z.string().min(1),
    name: z.string().min(1),
    tiers: z.array(z.object({
      tier_index: z.number().int().nonnegative(),
      title: z.string().min(1),
      rarity: z.string().min(1),
      xp: z.number().int().nonnegative(),
      xp_pending_evidence: z.boolean(),
      earned_at: isoDateTimeStringSchema.nullable(),
      achieved_on: isoDateStringSchema.nullable(),
    }).strict()),
  }).strict()),
  ledger: z.array(z.object({
    occurred_at: isoDateTimeStringSchema,
    local_day: isoDateStringSchema.nullable(),
    source_kind: z.string().min(1),
    track: z.string().min(1),
    xp: z.number().int(),
    ranked: z.boolean(),
    evidence_class: z.string().min(1).nullable(),
    rule_version: z.number().int().nullable(),
    title: z.string().min(1),
    details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  }).strict()),
  ledger_from: isoDateTimeStringSchema,
  ledger_complete: z.boolean(),
  updated_at: isoDateTimeStringSchema.nullable(),
}).strict();

export const athleteProfileExportSchema = z.object({
  schema_version: z.literal(ATHLETE_PROFILE_EXPORT_SCHEMA_VERSION),
  generated_at: isoDateTimeStringSchema,
  windows: z.object({
    bodyweight_days: z.literal(60),
    training_days: z.literal(84),
  }).strict(),
  profile: z.object({
    sex: z.enum(["male", "female", "other", "unknown"]).nullable(),
    height_cm: z.number().positive().nullable(),
    unit_system: z.enum(["metric", "imperial"]).nullable(),
    latest_bodyweight_kg: z.number().positive().nullable(),
    bodyweight_history: z.array(bodyweightEntrySchema).max(20),
    bodyweight_history_is_sparse: z.boolean(),
  }).strict(),
  builder_preferences: z.object({
    preferred_effort_mode: z.enum(["none", "rpe", "rir"]),
  }).strict(),
  manual_context: z.object({
    goals: z.string().min(1).nullable(),
    injuries_limitations: z.string().min(1).nullable(),
    training_schedule_constraints: z.string().min(1).nullable(),
    equipment_constraints: z.string().min(1).nullable(),
    coach_notes: z.string().min(1).nullable(),
    experience_level: z.string().min(1).nullable(),
  }).strict(),
  lifting: z.object({
    exercises: z.array(liftingExerciseSchema),
  }).strict(),
  cardio: z.object({
    activities: z.array(cardioActivitySchema),
  }).strict(),
  progression: athleteProfileExportProgressionSchema.nullable(),
  data_quality: z.object({
    notes: z.array(dataQualityNoteSchema),
  }).strict(),
}).strict();

export type AthleteProfileExport = z.infer<typeof athleteProfileExportSchema>;
export type AthleteProfileExportDataQualityNote = z.infer<typeof dataQualityNoteSchema>;
