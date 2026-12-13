-- SPEC-01: supersets survive saving.
--
-- One nullable superset number on workout and routine exercises. Exercises of
-- the same workout (or routine) next to each other with the same number form
-- one superset; NULL means none. The three atomic writers renumber whatever
-- the client sends, so a run of one or a split run never forms a bad group, and
-- get_workouts_with_details returns the number.
--
-- Old builds send no key and save NULL. An old build that edits a workout or
-- routine through a replace clears its supersets; raising the minimum build
-- after both stores carry this feature closes that gap (see the spec).
--
-- Function bodies are the live definitions (identical to
-- 20261114120000_workout_atomic_save.sql and the baseline reader, checked by
-- hash against production on 2026-12-04) with only the superset lines added.
-- CREATE OR REPLACE keeps each function's owner, grants and settings.

ALTER TABLE public.workout_exercises
  ADD COLUMN IF NOT EXISTS superset_group smallint;
ALTER TABLE public.routine_exercises
  ADD COLUMN IF NOT EXISTS superset_group smallint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'workout_exercises_superset_group_check'
  ) THEN
    ALTER TABLE public.workout_exercises
      ADD CONSTRAINT workout_exercises_superset_group_check
      CHECK (superset_group IS NULL OR superset_group BETWEEN 1 AND 50);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'routine_exercises_superset_group_check'
  ) THEN
    ALTER TABLE public.routine_exercises
      ADD CONSTRAINT routine_exercises_superset_group_check
      CHECK (superset_group IS NULL OR superset_group BETWEEN 1 AND 50);
  END IF;
END $$;

COMMENT ON COLUMN public.workout_exercises.superset_group IS
  'Superset number within the workout (1, 2, 3 in order). Neighbouring exercises with the same number form one superset; NULL is none.';
COMMENT ON COLUMN public.routine_exercises.superset_group IS
  'Superset number within the routine (1, 2, 3 in order). Neighbouring exercises with the same number form one superset; NULL is none.';

CREATE OR REPLACE FUNCTION public.saker_save_workout(p_client_id uuid, p_workout jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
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

  -- Superset groups (SPEC-01). The client's numbers are not trusted: only
  -- neighbouring exercises with the same incoming value form a superset, a run
  -- of one is none, and supersets are renumbered 1, 2, 3 in order.
  SELECT COALESCE(pg_catalog.jsonb_agg(
           CASE WHEN g.grp IS NULL THEN g.value - 'superset_group'
                ELSE g.value || pg_catalog.jsonb_build_object('superset_group', g.grp)
           END ORDER BY g.ord), '[]'::jsonb)
  INTO v_exercises
  FROM (
    SELECT r.value, r.ord,
      CASE WHEN r.run_size > 1
        THEN pg_catalog.dense_rank() OVER (ORDER BY CASE WHEN r.run_size > 1 THEN r.run END)
      END AS grp
    FROM (
      SELECT b.value, b.ord, b.run,
        CASE WHEN b.tag IS NULL THEN 0
             ELSE pg_catalog.count(*) OVER (PARTITION BY b.run) END AS run_size
      FROM (
        SELECT t.value, t.ord, t.tag,
          pg_catalog.sum(CASE WHEN t.tag IS NOT NULL AND t.tag = t.prev_tag THEN 0 ELSE 1 END)
            OVER (ORDER BY t.ord) AS run
        FROM (
          SELECT e.value, e.ordinality AS ord,
            NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb) AS tag,
            pg_catalog.lag(NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb))
              OVER (ORDER BY e.ordinality) AS prev_tag
          FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
        ) AS t
      ) AS b
    ) AS r
  ) AS g;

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
          equipment_brand_id, superset_group
        )
        VALUES (
          v_workout_id,
          (v_exercise ->> 'exercise_id')::uuid,
          (v_exercise ->> 'user_exercise_id')::uuid,
          v_position::integer,
          COALESCE(v_exercise ->> 'notes', ''),
          (v_exercise ->> 'equipment_brand_id')::smallint,
          (v_exercise ->> 'superset_group')::smallint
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

CREATE OR REPLACE FUNCTION public.saker_replace_workout(p_workout_id bigint, p_workout jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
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

  -- Superset groups (SPEC-01). The client's numbers are not trusted: only
  -- neighbouring exercises with the same incoming value form a superset, a run
  -- of one is none, and supersets are renumbered 1, 2, 3 in order.
  SELECT COALESCE(pg_catalog.jsonb_agg(
           CASE WHEN g.grp IS NULL THEN g.value - 'superset_group'
                ELSE g.value || pg_catalog.jsonb_build_object('superset_group', g.grp)
           END ORDER BY g.ord), '[]'::jsonb)
  INTO v_exercises
  FROM (
    SELECT r.value, r.ord,
      CASE WHEN r.run_size > 1
        THEN pg_catalog.dense_rank() OVER (ORDER BY CASE WHEN r.run_size > 1 THEN r.run END)
      END AS grp
    FROM (
      SELECT b.value, b.ord, b.run,
        CASE WHEN b.tag IS NULL THEN 0
             ELSE pg_catalog.count(*) OVER (PARTITION BY b.run) END AS run_size
      FROM (
        SELECT t.value, t.ord, t.tag,
          pg_catalog.sum(CASE WHEN t.tag IS NOT NULL AND t.tag = t.prev_tag THEN 0 ELSE 1 END)
            OVER (ORDER BY t.ord) AS run
        FROM (
          SELECT e.value, e.ordinality AS ord,
            NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb) AS tag,
            pg_catalog.lag(NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb))
              OVER (ORDER BY e.ordinality) AS prev_tag
          FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
        ) AS t
      ) AS b
    ) AS r
  ) AS g;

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
      equipment_brand_id, superset_group
    )
    VALUES (
      p_workout_id,
      (v_exercise ->> 'exercise_id')::uuid,
      (v_exercise ->> 'user_exercise_id')::uuid,
      v_position::integer,
      COALESCE(v_exercise ->> 'notes', ''),
      (v_exercise ->> 'equipment_brand_id')::smallint,
          (v_exercise ->> 'superset_group')::smallint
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

CREATE OR REPLACE FUNCTION public.saker_save_routine(p_routine jsonb, p_routine_id bigint DEFAULT NULL::bigint, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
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

  -- Superset groups (SPEC-01). The client's numbers are not trusted: only
  -- neighbouring exercises with the same incoming value form a superset, a run
  -- of one is none, and supersets are renumbered 1, 2, 3 in order.
  SELECT COALESCE(pg_catalog.jsonb_agg(
           CASE WHEN g.grp IS NULL THEN g.value - 'superset_group'
                ELSE g.value || pg_catalog.jsonb_build_object('superset_group', g.grp)
           END ORDER BY g.ord), '[]'::jsonb)
  INTO v_exercises
  FROM (
    SELECT r.value, r.ord,
      CASE WHEN r.run_size > 1
        THEN pg_catalog.dense_rank() OVER (ORDER BY CASE WHEN r.run_size > 1 THEN r.run END)
      END AS grp
    FROM (
      SELECT b.value, b.ord, b.run,
        CASE WHEN b.tag IS NULL THEN 0
             ELSE pg_catalog.count(*) OVER (PARTITION BY b.run) END AS run_size
      FROM (
        SELECT t.value, t.ord, t.tag,
          pg_catalog.sum(CASE WHEN t.tag IS NOT NULL AND t.tag = t.prev_tag THEN 0 ELSE 1 END)
            OVER (ORDER BY t.ord) AS run
        FROM (
          SELECT e.value, e.ordinality AS ord,
            NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb) AS tag,
            pg_catalog.lag(NULLIF(NULLIF(e.value -> 'superset_group', 'null'::jsonb), '""'::jsonb))
              OVER (ORDER BY e.ordinality) AS prev_tag
          FROM pg_catalog.jsonb_array_elements(v_exercises) WITH ORDINALITY AS e(value, ordinality)
        ) AS t
      ) AS b
    ) AS r
  ) AS g;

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
      target_reps, notes, superset_group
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
      COALESCE(v_exercise ->> 'notes', ''),
      (v_exercise ->> 'superset_group')::smallint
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

CREATE OR REPLACE FUNCTION public.get_workouts_with_details(p_limit integer DEFAULT 10, p_workout_id integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  calling_uid uuid := auth.uid();
BEGIN
  RETURN (
    SELECT COALESCE(jsonb_agg(w_obj ORDER BY w_logged DESC), '[]'::jsonb)
    FROM (
      SELECT
        w.logged_at AS w_logged,
        jsonb_build_object(
          'id',                   w.id,
          'planned_workout_id',   w.planned_workout_id,
          'name',                 COALESCE(w.name, ''),
          'workout_date',         COALESCE(w.workout_date::text, ''),
          'duration_seconds',     COALESCE(w.duration_seconds, 0),
          'average_hr',           w.average_hr,
          'max_hr',               w.max_hr,
          'completion_status',    COALESCE(w.completion_status, 'finalized'),
          'metrics_sync_state',   COALESCE(w.metrics_sync_state, 'unavailable'),
          'hr_sample_count',      COALESCE(w.hr_sample_count, 0),
          'hr_source',            w.hr_source,
          'hr_source_id',         w.hr_source_id,
          'hr_source_name',       w.hr_source_name,
          'hr_source_metadata',   w.hr_source_metadata,
          'hr_last_reconcile_at', w.hr_last_reconcile_at,
          'notes',                COALESCE(w.notes, ''),
          'created_at',           w.created_at,
          'logged_at',            w.logged_at,
          'exercises',            COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key',     COALESCE(
                                      'exercise:' || we.exercise_id::text,
                                      'user_exercise:' || we.user_exercise_id::text,
                                      'label:' || public.resolve_exercise_display_name(
                                        COALESCE(e.canonical_name, ue.canonical_name),
                                        COALESCE(e.variation, ue.variation)
                                      ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                                    ),
                'display_name',     public.resolve_exercise_display_name(
                                      COALESCE(e.canonical_name, ue.canonical_name),
                                      COALESCE(e.variation, ue.variation)
                                    ),
                'exercise_name',    public.resolve_exercise_display_name(
                                      COALESCE(e.canonical_name, ue.canonical_name),
                                      COALESCE(e.variation, ue.variation)
                                    ),
                'exercise_id',      we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment',        COALESCE(e.equipment, ue.equipment, ''),
                'notes',            COALESCE(we.notes, ''),
                'superset_group',   we.superset_group,
                'sets',             COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'id',                             es.id,
                      'set_number',                     es.set_number,
                      'reps',                           COALESCE(es.reps, 0),
                      'weight_kg',                      COALESCE(es.weight_kg, 0),
                      'entered_weight',                 COALESCE(es.entered_weight, 0),
                      'entered_unit',                   COALESCE(es.entered_unit, 'lb'),
                      'rpe',                            es.rpe,
                      'is_completed',                   COALESCE(es.is_completed, false),
                      'notes',                          COALESCE(es.notes, ''),
                      'set_type',                       es.set_type,
                      'logged_at',                      es.logged_at,
                      'time_seconds',                   es.time_seconds,
                      'distance_meters',                es.distance_meters,
                      'calories',                       es.calories,
                      'equipment_instance_id',          es.equipment_instance_id,
                      'equipment_model_id',             es.equipment_model_id,
                      'entry_mode',                     es.entry_mode,
                      'entered_value_kg',               es.entered_value_kg,
                      'added_total_resistance_kg',      es.added_total_resistance_kg,
                      'effective_total_resistance_kg',  es.effective_total_resistance_kg,
                      'base_resistance_snapshot_kg',    es.base_resistance_snapshot_kg,
                      'calculator_version',             COALESCE(es.calculator_version, 1),
                      'equipment_snapshot',             es.equipment_snapshot,
                      'calculation_snapshot',           es.calculation_snapshot
                    )
                    ORDER BY es.set_number
                  )
                  FROM public.exercise_sets es
                  WHERE es.workout_exercise_id = we.id
                ), '[]'::jsonb)
              )
              ORDER BY we.order_index
            )
            FROM public.workout_exercises we
            LEFT JOIN public.exercises e ON e.id = we.exercise_id
            LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
            WHERE we.workout_id = w.id
          ), '[]'::jsonb)
        ) AS w_obj
      FROM public.workouts w
      WHERE w.user_id = calling_uid
        AND (p_workout_id IS NULL OR w.id = p_workout_id)
      ORDER BY w.logged_at DESC
      LIMIT p_limit
    ) sub
  );
END;
$function$;

NOTIFY pgrst, 'reload schema';
