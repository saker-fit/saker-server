-- Migration: enforce exactly one exercise reference source on planned workout rows
-- Scope in this pass is limited to XOR integrity only. Existing FK delete behavior
-- remains unchanged until an explicit exercise retention/deletion policy is implemented.

ALTER TABLE public.planned_workout_exercises
  DROP CONSTRAINT IF EXISTS chk_exercise_ref;

ALTER TABLE public.planned_workout_exercises
  DROP CONSTRAINT IF EXISTS chk_planned_exercise_ref;

ALTER TABLE public.planned_workout_exercises
  ADD CONSTRAINT chk_planned_workout_exercise_source_xor
  CHECK (num_nonnulls(exercise_id, user_exercise_id) = 1);
