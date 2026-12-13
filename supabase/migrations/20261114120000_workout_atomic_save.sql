-- P0-1 / P0-2 (audits/MOBILE_PRODUCTION_READINESS_2026-11-13.md): one
-- transaction per workout save, workout edit and routine save.
--
-- Before this migration the Cloud client wrote a workout as 2N+2 separate
-- requests (header, then each exercise, then its sets) and edited one by
-- deleting every exercise first and re-inserting them one request at a time.
-- Any failure in between left a partial or empty workout, and a retry after a
-- lost response created a second workout. Routines had the same edit pattern.
--
-- These functions write exactly the rows the client wrote before, in one
-- transaction:
--   public.saker_save_workout(uuid, jsonb)      new workout, idempotent by the
--                                                client's UUID (workouts.sync_id)
--   public.saker_replace_workout(bigint, jsonb) header + children of one workout
--   public.saker_save_routine(jsonb, bigint, timestamptz)
--                                                create, or replace with an
--                                                optional updated_at check
--
-- Security model: SECURITY INVOKER. Every statement runs as the caller, so the
-- owner RLS policies on workouts / workout_exercises / exercise_sets / routines
-- / routine_exercises / routine_sets, the saker_live_account restrictive
-- policies, the account write barrier and every existing row trigger apply
-- exactly as they did to the client's direct inserts. The owner is always
-- auth.uid(): no payload field names a user, and a payload that carries
-- user_id is refused. EXECUTE is granted to authenticated only.
--
-- Idempotency key: workouts.sync_id already exists (20260914000641) with a
-- default of gen_random_uuid(), a global UNIQUE constraint and the owner-scoped
-- unique index workouts_owner_sync_id (user_id, sync_id) (20261027005530). The
-- Cloud client never set it before, so every existing row keeps its random
-- value; a new Cloud save stores the client's UUID there, as food_logs.sync_id
-- does for food. No new column is needed.
--
-- Size caps (all three functions): 40 exercises, 50 sets per exercise, 150
-- sets in total, 512 KB (workout) or 256 KB (routine) of payload text; see the
-- timing note in saker_save_workout. Larger saves get 54000 and write nothing.
--
-- workouts has no updated_at column, so a workout edit cannot be refused as
-- stale; it stays last-write-wins (as before) but is now atomic. routines has
-- updated_at, so a routine replace can be refused with SQLSTATE PT409
-- (PostgREST answers HTTP 409) when the caller's expected value is stale.
--
-- Deleting a workout is unchanged (two client calls: un-complete linked plans
-- through the planner RPC, then delete). A failure between them leaves the
-- workout intact, so it is not data loss; folding it into one call would mean
-- re-implementing the planner completion contract here.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = 'public.workouts'::regclass
      AND a.attname = 'sync_id'
      AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'workouts.sync_id is required (20260914000641).';
  END IF;
  -- ON CONFLICT (user_id, sync_id) below needs this exact unique index.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_index i
    WHERE i.indrelid = 'public.workouts'::regclass
      AND i.indisunique
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND i.indkey::text = (
        SELECT pg_catalog.format(
          '%s %s',
          (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public.workouts'::regclass AND attname = 'user_id'),
          (SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = 'public.workouts'::regclass AND attname = 'sync_id')
        )
      )
  ) THEN
    RAISE EXCEPTION 'A unique index on workouts (user_id, sync_id) is required (20261027005530).';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- New workout: header, exercises and sets in one transaction.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.saker_save_workout(p_client_id uuid, p_workout jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_exercises jsonb;
  v_exercise jsonb;
  v_position bigint;
  v_set_total integer;
  v_max_sets integer;
  v_logged_at timestamptz;
  v_workout_id bigint;
  v_workout_exercise_id bigint;
  v_created boolean := true;
  v_exercise_count integer;
  v_set_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'p_client_id is required.';
  END IF;

  -- Shape and size. The existing per-row capture triggers rebuild the whole
  -- workout for every inserted row, so one save costs roughly the square of
  -- its row count, all inside one statement_timeout (8 s for authenticated).
  -- Measured locally: 150 sets 1.8 s, 200 sets 3.3 s, 300 sets 8 s. The caps
  -- keep the largest accepted save near a fifth of the budget; the client
  -- saves anything larger through its request-per-row path.
  IF p_workout IS NULL OR pg_catalog.jsonb_typeof(p_workout) <> 'object' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'The workout must be a JSON object.';
  END IF;
  IF pg_catalog.octet_length(p_workout::text) > 524288 THEN
    RAISE EXCEPTION 'Workout payload is too large.' USING ERRCODE = '54000';
  END IF;
  IF p_workout ? 'user_id' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'The owner is the caller; user_id is not accepted.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_workout -> 'name') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'name must be a string.';
  END IF;
  v_exercises := COALESCE(NULLIF(p_workout -> 'exercises', 'null'::jsonb), '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_exercises) <> 'array' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'exercises must be an array.';
  END IF;
  IF pg_catalog.jsonb_array_length(v_exercises) > 40 THEN
    RAISE EXCEPTION 'Workout payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 40 exercises.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    WHERE pg_catalog.jsonb_typeof(e.value) <> 'object'
      OR e.value ? 'user_id'
      OR pg_catalog.jsonb_typeof(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'Each exercise must be an object with a sets array.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) AS s(value)
    WHERE pg_catalog.jsonb_typeof(s.value) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'Each set must be an object.';
  END IF;
  SELECT
    COALESCE(MAX(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0),
    COALESCE(SUM(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0)
  INTO v_max_sets, v_set_total
  FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value);
  IF v_max_sets > 50 OR v_set_total > 150 THEN
    RAISE EXCEPTION 'Workout payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 50 sets per exercise and 150 sets in total.';
  END IF;

  -- A repeat with the same client UUID by the same caller returns the
  -- workout the first call committed and writes nothing.
  SELECT w.id INTO v_workout_id
  FROM public.workouts AS w
  WHERE w.user_id = v_uid AND w.sync_id = p_client_id;

  IF v_workout_id IS NULL THEN
    v_logged_at := COALESCE((p_workout ->> 'logged_at')::timestamptz, pg_catalog.now());
    -- user_id comes from the column default / trg_set_uid_workouts
    -- (auth.uid()), exactly as for the client's direct insert. Column
    -- defaults are restated for keys the client may omit.
    INSERT INTO public.workouts (
      sync_id, name, planned_workout_id, workout_date, duration_seconds,
      average_hr, max_hr, completion_status, metrics_sync_state,
      hr_sample_count, hr_source, hr_source_id, hr_source_name,
      hr_source_metadata, hr_last_reconcile_at, notes, logged_at,
      external_source
    )
    VALUES (
      p_client_id,
      p_workout ->> 'name',
      (p_workout ->> 'planned_workout_id')::bigint,
      (p_workout ->> 'workout_date')::date,
      COALESCE((p_workout ->> 'duration_seconds')::integer, 0),
      (p_workout ->> 'average_hr')::integer,
      (p_workout ->> 'max_hr')::integer,
      COALESCE(p_workout ->> 'completion_status', 'active'),
      COALESCE(p_workout ->> 'metrics_sync_state', 'pending'),
      COALESCE((p_workout ->> 'hr_sample_count')::integer, 0),
      p_workout ->> 'hr_source',
      p_workout ->> 'hr_source_id',
      p_workout ->> 'hr_source_name',
      NULLIF(p_workout -> 'hr_source_metadata', 'null'::jsonb),
      (p_workout ->> 'hr_last_reconcile_at')::timestamptz,
      COALESCE(p_workout ->> 'notes', ''),
      v_logged_at,
      CASE
        WHEN pg_catalog.btrim(COALESCE(p_workout ->> 'external_source', '')) <> ''
          THEN p_workout ->> 'external_source'
        ELSE 'manual'
      END
    )
    -- A concurrent repeat waits for the first transaction here; if it
    -- commits, this insert does nothing and the lookup below returns its row.
    -- A UUID held by another account still raises 23505 on workouts_sync_id_key.
    ON CONFLICT (user_id, sync_id) DO NOTHING
    RETURNING id INTO v_workout_id;

    IF v_workout_id IS NULL THEN
      v_created := false;
      SELECT w.id INTO v_workout_id
      FROM public.workouts AS w
      WHERE w.user_id = v_uid AND w.sync_id = p_client_id;
      IF v_workout_id IS NULL THEN
        RAISE EXCEPTION 'Workout save conflicted; retry.' USING ERRCODE = '40001';
      END IF;
    ELSE
      FOR v_exercise, v_position IN
        SELECT e.value, e.ordinality - 1
        FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
        ORDER BY e.ordinality
      LOOP
        INSERT INTO public.workout_exercises (
          workout_id, exercise_id, user_exercise_id, order_index, notes,
          equipment_brand_id
        )
        VALUES (
          v_workout_id,
          (v_exercise ->> 'exercise_id')::uuid,
          (v_exercise ->> 'user_exercise_id')::uuid,
          v_position::integer,
          COALESCE(v_exercise ->> 'notes', ''),
          (v_exercise ->> 'equipment_brand_id')::smallint
        )
        RETURNING id INTO v_workout_exercise_id;

        INSERT INTO public.exercise_sets (
          workout_exercise_id, set_number, reps, weight_kg, entered_weight,
          entered_unit, time_seconds, distance_meters, calories, rpe,
          is_completed, notes, set_type, logged_at, equipment_instance_id,
          equipment_model_id, entry_mode, entered_value_kg,
          added_total_resistance_kg, effective_total_resistance_kg,
          base_resistance_snapshot_kg, calculator_version, equipment_snapshot,
          calculation_snapshot
        )
        SELECT
          v_workout_exercise_id,
          s.ordinality::integer,
          COALESCE((s.value ->> 'reps')::integer, 0),
          COALESCE((s.value ->> 'weight_kg')::double precision, 0),
          COALESCE((s.value ->> 'entered_weight')::double precision, 0),
          COALESCE(s.value ->> 'entered_unit', 'lb'),
          (s.value ->> 'time_seconds')::integer,
          (s.value ->> 'distance_meters')::double precision,
          (s.value ->> 'calories')::double precision,
          (s.value ->> 'rpe')::double precision,
          COALESCE((s.value ->> 'is_completed')::boolean, false),
          COALESCE(s.value ->> 'notes', ''),
          s.value ->> 'set_type',
          v_logged_at,
          (s.value ->> 'equipment_instance_id')::uuid,
          (s.value ->> 'equipment_model_id')::uuid,
          s.value ->> 'entry_mode',
          (s.value ->> 'entered_value_kg')::numeric,
          (s.value ->> 'added_total_resistance_kg')::numeric,
          (s.value ->> 'effective_total_resistance_kg')::numeric,
          (s.value ->> 'base_resistance_snapshot_kg')::numeric,
          COALESCE((s.value ->> 'calculator_version')::integer, 1),
          NULLIF(s.value -> 'equipment_snapshot', 'null'::jsonb),
          NULLIF(s.value -> 'calculation_snapshot', 'null'::jsonb)
        FROM pg_catalog.jsonb_array_elements(
          COALESCE(NULLIF(v_exercise -> 'sets', 'null'::jsonb), '[]'::jsonb)
        ) WITH ORDINALITY AS s(value, ordinality)
        ORDER BY s.ordinality;
      END LOOP;
    END IF;
  ELSE
    v_created := false;
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_exercise_count
  FROM public.workout_exercises AS we
  WHERE we.workout_id = v_workout_id;
  SELECT pg_catalog.count(*)::integer INTO v_set_count
  FROM public.exercise_sets AS es
  JOIN public.workout_exercises AS we ON we.id = es.workout_exercise_id
  WHERE we.workout_id = v_workout_id;

  RETURN pg_catalog.jsonb_build_object(
    'workout_id', v_workout_id,
    'sync_id', p_client_id,
    'created', v_created,
    'exercise_count', v_exercise_count,
    'set_count', v_set_count
  );
END;
$function$;

COMMENT ON FUNCTION public.saker_save_workout(uuid, jsonb) IS
  'Creates one complete workout (header, exercises, sets) in one transaction for auth.uid(). p_client_id is stored as workouts.sync_id; a repeat call by the same caller with the same UUID returns the existing workout with created=false and writes nothing. SECURITY INVOKER: owner RLS and every row trigger apply. Returns {workout_id, sync_id, created, exercise_count, set_count}.';

-- ---------------------------------------------------------------------------
-- Edit: replace one workout's header fields and all of its children.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.saker_replace_workout(p_workout_id bigint, p_workout jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_exercises jsonb;
  v_exercise jsonb;
  v_position bigint;
  v_set_total integer;
  v_max_sets integer;
  v_logged_at timestamptz;
  v_workout_exercise_id bigint;
  v_exercise_count integer;
  v_set_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_workout_id IS NULL THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'p_workout_id is required.';
  END IF;
  IF p_workout IS NULL OR pg_catalog.jsonb_typeof(p_workout) <> 'object' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'The workout must be a JSON object.';
  END IF;
  IF pg_catalog.octet_length(p_workout::text) > 524288 THEN
    RAISE EXCEPTION 'Workout payload is too large.' USING ERRCODE = '54000';
  END IF;
  IF p_workout ? 'user_id' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'The owner is the caller; user_id is not accepted.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_workout -> 'name') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'name must be a string.';
  END IF;
  v_exercises := COALESCE(NULLIF(p_workout -> 'exercises', 'null'::jsonb), '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_exercises) <> 'array' THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'exercises must be an array.';
  END IF;
  IF pg_catalog.jsonb_array_length(v_exercises) > 40 THEN
    RAISE EXCEPTION 'Workout payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 40 exercises.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    WHERE pg_catalog.jsonb_typeof(e.value) <> 'object'
      OR e.value ? 'user_id'
      OR pg_catalog.jsonb_typeof(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'Each exercise must be an object with a sets array.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) AS s(value)
    WHERE pg_catalog.jsonb_typeof(s.value) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Invalid workout payload.'
      USING ERRCODE = '22023', DETAIL = 'Each set must be an object.';
  END IF;
  SELECT
    COALESCE(MAX(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0),
    COALESCE(SUM(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0)
  INTO v_max_sets, v_set_total
  FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value);
  IF v_max_sets > 50 OR v_set_total > 150 THEN
    RAISE EXCEPTION 'Workout payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 50 sets per exercise and 150 sets in total.';
  END IF;

  -- Lock the caller's own row; another caller's or a missing id is not found.
  PERFORM 1
  FROM public.workouts AS w
  WHERE w.id = p_workout_id AND w.user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workout not found.' USING ERRCODE = 'P0002';
  END IF;

  -- Same header contract as the client's former PATCH: these six fields are
  -- always written (a null planned_workout_id clears the link); average_hr
  -- and max_hr only when present and not null; completion and metrics
  -- state, HR provenance, sync_id and external_source are never touched.
  v_logged_at := COALESCE((p_workout ->> 'logged_at')::timestamptz, pg_catalog.now());
  UPDATE public.workouts AS w
  SET
    name = p_workout ->> 'name',
    planned_workout_id = (p_workout ->> 'planned_workout_id')::bigint,
    workout_date = (p_workout ->> 'workout_date')::date,
    duration_seconds = COALESCE((p_workout ->> 'duration_seconds')::integer, 0),
    notes = COALESCE(p_workout ->> 'notes', ''),
    logged_at = v_logged_at,
    average_hr = CASE
      WHEN pg_catalog.jsonb_typeof(p_workout -> 'average_hr') = 'number'
        THEN (p_workout ->> 'average_hr')::integer
      ELSE w.average_hr
    END,
    max_hr = CASE
      WHEN pg_catalog.jsonb_typeof(p_workout -> 'max_hr') = 'number'
        THEN (p_workout ->> 'max_hr')::integer
      ELSE w.max_hr
    END
  WHERE w.id = p_workout_id AND w.user_id = v_uid;

  -- ON DELETE CASCADE removes the sets. If anything below fails, the whole
  -- transaction, this delete included, rolls back.
  DELETE FROM public.workout_exercises AS we WHERE we.workout_id = p_workout_id;

  FOR v_exercise, v_position IN
    SELECT e.value, e.ordinality - 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
    ORDER BY e.ordinality
  LOOP
    INSERT INTO public.workout_exercises (
      workout_id, exercise_id, user_exercise_id, order_index, notes,
      equipment_brand_id
    )
    VALUES (
      p_workout_id,
      (v_exercise ->> 'exercise_id')::uuid,
      (v_exercise ->> 'user_exercise_id')::uuid,
      v_position::integer,
      COALESCE(v_exercise ->> 'notes', ''),
      (v_exercise ->> 'equipment_brand_id')::smallint
    )
    RETURNING id INTO v_workout_exercise_id;

    INSERT INTO public.exercise_sets (
      workout_exercise_id, set_number, reps, weight_kg, entered_weight,
      entered_unit, time_seconds, distance_meters, calories, rpe,
      is_completed, notes, set_type, logged_at, equipment_instance_id,
      equipment_model_id, entry_mode, entered_value_kg,
      added_total_resistance_kg, effective_total_resistance_kg,
      base_resistance_snapshot_kg, calculator_version, equipment_snapshot,
      calculation_snapshot
    )
    SELECT
      v_workout_exercise_id,
      s.ordinality::integer,
      COALESCE((s.value ->> 'reps')::integer, 0),
      COALESCE((s.value ->> 'weight_kg')::double precision, 0),
      COALESCE((s.value ->> 'entered_weight')::double precision, 0),
      COALESCE(s.value ->> 'entered_unit', 'lb'),
      (s.value ->> 'time_seconds')::integer,
      (s.value ->> 'distance_meters')::double precision,
      (s.value ->> 'calories')::double precision,
      (s.value ->> 'rpe')::double precision,
      COALESCE((s.value ->> 'is_completed')::boolean, false),
      COALESCE(s.value ->> 'notes', ''),
      s.value ->> 'set_type',
      v_logged_at,
      (s.value ->> 'equipment_instance_id')::uuid,
      (s.value ->> 'equipment_model_id')::uuid,
      s.value ->> 'entry_mode',
      (s.value ->> 'entered_value_kg')::numeric,
      (s.value ->> 'added_total_resistance_kg')::numeric,
      (s.value ->> 'effective_total_resistance_kg')::numeric,
      (s.value ->> 'base_resistance_snapshot_kg')::numeric,
      COALESCE((s.value ->> 'calculator_version')::integer, 1),
      NULLIF(s.value -> 'equipment_snapshot', 'null'::jsonb),
      NULLIF(s.value -> 'calculation_snapshot', 'null'::jsonb)
    FROM pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(v_exercise -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) WITH ORDINALITY AS s(value, ordinality)
    ORDER BY s.ordinality;
  END LOOP;

  SELECT pg_catalog.count(*)::integer INTO v_exercise_count
  FROM public.workout_exercises AS we
  WHERE we.workout_id = p_workout_id;
  SELECT pg_catalog.count(*)::integer INTO v_set_count
  FROM public.exercise_sets AS es
  JOIN public.workout_exercises AS we ON we.id = es.workout_exercise_id
  WHERE we.workout_id = p_workout_id;

  RETURN pg_catalog.jsonb_build_object(
    'workout_id', p_workout_id,
    'exercise_count', v_exercise_count,
    'set_count', v_set_count
  );
END;
$function$;

COMMENT ON FUNCTION public.saker_replace_workout(bigint, jsonb) IS
  'Replaces one of the caller''s workouts in one transaction: header (name, planned_workout_id, workout_date, duration_seconds, notes, logged_at; average_hr/max_hr only when given) and every exercise and set. A failure leaves the previous workout intact. workouts has no updated_at, so there is no stale-edit check. SECURITY INVOKER. Raises P0002 when the workout is missing or not the caller''s.';

-- ---------------------------------------------------------------------------
-- Routines: create (p_routine_id NULL) or replace, in one transaction.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.saker_save_routine(
  p_routine jsonb,
  p_routine_id bigint DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_exercises jsonb;
  v_exercise jsonb;
  v_position bigint;
  v_set_total integer;
  v_max_sets integer;
  v_routine_id bigint;
  v_current_updated_at timestamptz;
  v_created_at timestamptz;
  v_updated_at timestamptz;
  v_routine_exercise_id bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_routine IS NULL OR pg_catalog.jsonb_typeof(p_routine) <> 'object' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'The routine must be a JSON object.';
  END IF;
  IF pg_catalog.octet_length(p_routine::text) > 262144 THEN
    RAISE EXCEPTION 'Routine payload is too large.' USING ERRCODE = '54000';
  END IF;
  IF p_routine ? 'user_id' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'The owner is the caller; user_id is not accepted.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_routine -> 'name') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'name must be a string.';
  END IF;
  v_exercises := COALESCE(NULLIF(p_routine -> 'exercises', 'null'::jsonb), '[]'::jsonb);
  IF pg_catalog.jsonb_typeof(v_exercises) <> 'array' THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'exercises must be an array.';
  END IF;
  IF pg_catalog.jsonb_array_length(v_exercises) > 40 THEN
    RAISE EXCEPTION 'Routine payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 40 exercises.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    WHERE pg_catalog.jsonb_typeof(e.value) <> 'object'
      OR e.value ? 'user_id'
      OR pg_catalog.jsonb_typeof(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)) <> 'array'
  ) THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'Each exercise must be an object with a sets array.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) AS s(value)
    WHERE pg_catalog.jsonb_typeof(s.value) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Invalid routine payload.'
      USING ERRCODE = '22023', DETAIL = 'Each set must be an object.';
  END IF;
  SELECT
    COALESCE(MAX(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0),
    COALESCE(SUM(pg_catalog.jsonb_array_length(COALESCE(NULLIF(e.value -> 'sets', 'null'::jsonb), '[]'::jsonb))), 0)
  INTO v_max_sets, v_set_total
  FROM pg_catalog.jsonb_array_elements(v_exercises) AS e(value);
  IF v_max_sets > 50 OR v_set_total > 150 THEN
    RAISE EXCEPTION 'Routine payload is too large.'
      USING ERRCODE = '54000', DETAIL = 'At most 50 sets per exercise and 150 sets in total.';
  END IF;

  IF p_routine_id IS NULL THEN
    -- Same columns as the client's former insert; user_id from the default.
    INSERT INTO public.routines (name, folder, sort_order, is_shared)
    VALUES (
      p_routine ->> 'name',
      p_routine ->> 'folder',
      COALESCE((p_routine ->> 'sort_order')::integer, 0),
      COALESCE((p_routine ->> 'is_shared')::boolean, false)
    )
    RETURNING id, created_at, updated_at
    INTO v_routine_id, v_created_at, v_updated_at;
  ELSE
    SELECT r.updated_at INTO v_current_updated_at
    FROM public.routines AS r
    WHERE r.id = p_routine_id AND r.user_id = v_uid
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Routine not found.' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_updated_at IS NOT NULL
      AND v_current_updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'The routine changed since it was opened.'
        USING ERRCODE = 'PT409',
          DETAIL = 'Reload the routine and apply the edit again.';
    END IF;

    UPDATE public.routines AS r
    SET
      name = p_routine ->> 'name',
      folder = p_routine ->> 'folder',
      sort_order = COALESCE((p_routine ->> 'sort_order')::integer, 0),
      is_shared = COALESCE((p_routine ->> 'is_shared')::boolean, false),
      -- clock_timestamp(): two edits never share a value, even in one
      -- transaction, so the next caller's expected value always differs.
      updated_at = pg_catalog.clock_timestamp()
    WHERE r.id = p_routine_id AND r.user_id = v_uid
    RETURNING r.id, r.created_at, r.updated_at
    INTO v_routine_id, v_created_at, v_updated_at;

    -- ON DELETE CASCADE removes routine_sets; rolls back with any failure.
    DELETE FROM public.routine_exercises AS re WHERE re.routine_id = p_routine_id;
  END IF;

  FOR v_exercise, v_position IN
    SELECT e.value, e.ordinality - 1
    FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
    ORDER BY e.ordinality
  LOOP
    INSERT INTO public.routine_exercises (
      routine_id, exercise_id, user_exercise_id, exercise_name, order_index,
      rest_timer_seconds, warmup_rest_timer_seconds, target_sets,
      target_reps, notes
    )
    VALUES (
      v_routine_id,
      (v_exercise ->> 'exercise_id')::uuid,
      (v_exercise ->> 'user_exercise_id')::uuid,
      COALESCE(v_exercise ->> 'exercise_name', ''),
      v_position::integer,
      COALESCE((v_exercise ->> 'rest_timer_seconds')::integer, 90),
      COALESCE((v_exercise ->> 'warmup_rest_timer_seconds')::integer, 60),
      COALESCE((v_exercise ->> 'target_sets')::integer, 3),
      COALESCE((v_exercise ->> 'target_reps')::integer, 10),
      COALESCE(v_exercise ->> 'notes', '')
    )
    RETURNING id INTO v_routine_exercise_id;

    INSERT INTO public.routine_sets (
      routine_exercise_id, set_number, target_reps, target_weight_kg,
      target_rpe, set_type
    )
    SELECT
      v_routine_exercise_id,
      s.ordinality::integer,
      COALESCE((s.value ->> 'target_reps')::integer, 10),
      COALESCE((s.value ->> 'target_weight_kg')::double precision, 0),
      (s.value ->> 'target_rpe')::double precision,
      s.value ->> 'set_type'
    FROM pg_catalog.jsonb_array_elements(
      COALESCE(NULLIF(v_exercise -> 'sets', 'null'::jsonb), '[]'::jsonb)
    ) WITH ORDINALITY AS s(value, ordinality)
    ORDER BY s.ordinality;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'routine_id', v_routine_id,
    'created', p_routine_id IS NULL,
    'created_at', v_created_at,
    'updated_at', v_updated_at
  );
END;
$function$;

COMMENT ON FUNCTION public.saker_save_routine(jsonb, bigint, timestamptz) IS
  'Creates (p_routine_id NULL) or replaces one of the caller''s routines with all exercises and sets in one transaction. On replace, a non-null p_expected_updated_at that differs from routines.updated_at raises PT409 (HTTP 409) and writes nothing. SECURITY INVOKER. Returns {routine_id, created, created_at, updated_at}.';

REVOKE ALL ON FUNCTION public.saker_save_workout(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.saker_replace_workout(bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.saker_save_routine(jsonb, bigint, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_save_workout(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.saker_replace_workout(bigint, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.saker_save_routine(jsonb, bigint, timestamptz) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
