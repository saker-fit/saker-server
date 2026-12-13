import { z } from "zod";
// Public semantic DTO only. Domain validation and mutation remain in Saker API.
const id = z.uuid();
const version = z.number().int().safe().min(0);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = z.string().max(4000);
const set = z.strictObject({
  id,
  set_number: version,
  target_reps: version,
  target_weight_kg: z.number().nullable(),
  target_rpe: z.number().min(0).max(10).nullable(),
  target_rir: z.number().min(0).max(10).nullable(),
  set_type: text.nullable(),
  target_duration_seconds: version.nullable(),
}).refine(value => value.target_rpe === null || value.target_rir === null, { message: "Choose RPE or RIR; explicitly set the other to null." });
const exercise = z.strictObject({
  id,
  catalog_exercise_id: id.nullable(),
  custom_exercise_id: id.nullable(),
  name: text,
  rest_seconds: version.nullable(),
  warmup_rest_seconds: version.nullable(),
  notes: text.nullable(),
  sets: z.array(set).max(100),
});
const exercises = z.array(exercise).max(100);
const fields = {
  name: text.optional(),
  workout_type: text.optional(),
  scheduled_date: date.optional(),
  duration_minutes: z.number().nullable().optional(),
  notes: text.nullable().optional(),
  target_distance_m: z.number().nullable().optional(),
  target_pace_sec_per_km: z.number().nullable().optional(),
  target_hr_zone: z.number().nullable().optional(),
};
const target = {
  id,
  expected_version: version.describe(
    "Exact version from get_planned_workout. Zero only for add.",
  ),
};
export const previewInput = z.strictObject({
  request_id: id.describe(
    "New operation UUID; retain unchanged on transport retries.",
  ),
  actions: z
    .array(
      z.discriminatedUnion("action", [
        z.strictObject({
          ...target,
          action: z.literal("move"),
          scheduled_date: date,
        }),
        z.strictObject({ ...target, action: z.literal("remove") }),
        z.strictObject({
          ...target,
          action: z.literal("update"),
          workout: z.strictObject(fields),
          exercises: exercises.optional(),
        }),
        z.strictObject({
          ...target,
          action: z.literal("add"),
          workout: z.strictObject({
            ...fields,
            name: text,
            workout_type: text,
            scheduled_date: date,
            program_id: id.nullable(),
          }),
          exercises,
        }),
        z.strictObject({
          ...target,
          action: z.literal("replace_exercises"),
          exercises,
        }),
      ]),
    )
    .min(1)
    .max(20),
});
export const applyInput = z.strictObject({
  preview_id: id.describe(
    "Saved preview explicitly approved on its Saker review page.",
  ),
});
