-- Forward only: exercise detail history shows the newest workouts, warm-ups stop counting as
-- bests, and each personal record names the workout where it was set.
--
-- 1. History: the old query ordered DISTINCT ON (w.id) by the workout id and then took LIMIT 50,
--    so a person with more than 50 sessions of one exercise saw their 50 oldest sessions. It now
--    takes the 50 newest by workout date, then log time, then id.
-- 2. The graph trend had the same problem (the 100 oldest days); it now keeps the 100 newest,
--    still oldest first. Bests and the trend leave out warm-up sets ('warmup', 'warm-up' or 'W'), like the
--    app's set labels (workoutSetTypeCountsAsWorking).
-- 3. A new 'records' array: heaviest weight, best estimated 1RM (Epley, as before), best set
--    volume, most reps in a set and best session volume. Each entry carries the workout id, name
--    and date where it was first set (ties go to the earliest workout), so the app can open it.
--
-- Same signature, owner, SECURITY DEFINER and search_path; CREATE OR REPLACE keeps the grants
-- (authenticated and service_role only). Older apps ignore the new key.

BEGIN;

CREATE OR REPLACE FUNCTION public.get_exercise_detail(
  p_exercise_id uuid DEFAULT NULL::uuid,
  p_user_exercise_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_history jsonb;
  v_bests jsonb;
  v_trend jsonb;
  v_records jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  v_history := (
    SELECT jsonb_agg(
      jsonb_build_object(
        'workout_id', sub.workout_id,
        'workout_date', sub.workout_date,
        'workout_name', sub.workout_name,
        'sets', sub.sets
      )
      ORDER BY sub.workout_date DESC, sub.logged_at DESC NULLS LAST, sub.workout_id DESC
    )
    FROM (
      SELECT
        w.id AS workout_id,
        w.workout_date,
        w.logged_at,
        w.name AS workout_name,
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'set_number',                    es.set_number,
              'weight_kg',                     es.weight_kg,
              'entered_weight',                es.entered_weight,
              'entered_unit',                  es.entered_unit,
              'reps',                          es.reps,
              'rpe',                           es.rpe,
              'set_type',                      es.set_type,
              'time_seconds',                  es.time_seconds,
              'is_completed',                  es.is_completed,
              'equipment_instance_id',         es.equipment_instance_id,
              'equipment_model_id',            es.equipment_model_id,
              'entry_mode',                    es.entry_mode,
              'entered_value_kg',              es.entered_value_kg,
              'added_total_resistance_kg',     es.added_total_resistance_kg,
              'effective_total_resistance_kg', es.effective_total_resistance_kg,
              'base_resistance_snapshot_kg',   es.base_resistance_snapshot_kg,
              'equipment_snapshot',            es.equipment_snapshot,
              'calculation_snapshot',          es.calculation_snapshot
            ) ORDER BY es.set_number
          )
          FROM public.exercise_sets es
          JOIN public.workout_exercises wex ON wex.id = es.workout_exercise_id
          WHERE wex.workout_id = w.id
            AND (
              (p_exercise_id IS NOT NULL AND wex.exercise_id = p_exercise_id) OR
              (p_user_exercise_id IS NOT NULL AND wex.user_exercise_id = p_user_exercise_id)
            )
        ) AS sets
      FROM public.workouts w
      WHERE w.user_id = v_caller
        AND EXISTS (
          SELECT 1
          FROM public.workout_exercises we
          WHERE we.workout_id = w.id
            AND (
              (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
              (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
            )
        )
      ORDER BY w.workout_date DESC, w.logged_at DESC NULLS LAST, w.id DESC
      LIMIT 50
    ) sub
  );

  -- Completed working sets of this exercise; bests, records and the trend all read these.
  WITH base_sets AS (
    SELECT
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (COALESCE(es.effective_total_resistance_kg, es.weight_kg) * COALESCE(es.reps, 0))::double precision
        AS volume_kg,
      w.id AS workout_id,
      w.name AS workout_name,
      w.workout_date,
      w.logged_at,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND lower(COALESCE(es.set_type, '')) NOT IN ('warmup', 'warm-up', 'w')
      AND (
        (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
        (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
      )
  ),
  ranked_sets AS (
    SELECT
      s.*,
      ROW_NUMBER() OVER (
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM base_sets s
  ),
  bests AS (
    SELECT jsonb_build_object(
      'best_weight_kg', MAX(load_kg),
      'best_volume_kg', MAX(CASE WHEN volume_rank = 1 THEN volume_kg END),
      'best_volume_weight_kg', MAX(CASE WHEN volume_rank = 1 THEN load_kg END),
      'best_volume_reps', MAX(CASE WHEN volume_rank = 1 THEN reps END),
      'total_volume_kg', SUM(volume_kg),
      'set_count', COUNT(*),
      'estimated_1rm', MAX(
        CASE WHEN reps > 0 AND load_kg > 0
             THEN load_kg * (1.0 + reps / 30.0)
             ELSE NULL END
      )
    ) AS doc
    FROM ranked_sets
  ),
  -- One candidate row per set (or session) and record kind.
  record_values AS (
    SELECT 'heaviest_weight'::text AS kind, load_kg AS value, load_kg, reps,
           workout_id, workout_name, workout_date, logged_at, set_number
    FROM base_sets WHERE load_kg > 0
    UNION ALL
    SELECT 'best_e1rm', load_kg * (1.0 + reps / 30.0), load_kg, reps,
           workout_id, workout_name, workout_date, logged_at, set_number
    FROM base_sets WHERE load_kg > 0 AND reps > 0
    UNION ALL
    SELECT 'best_set_volume', volume_kg, load_kg, reps,
           workout_id, workout_name, workout_date, logged_at, set_number
    FROM base_sets WHERE volume_kg > 0
    UNION ALL
    SELECT 'most_reps', reps::double precision, load_kg, reps,
           workout_id, workout_name, workout_date, logged_at, set_number
    FROM base_sets WHERE reps > 0
    UNION ALL
    SELECT 'best_session_volume', SUM(volume_kg), NULL::double precision, NULL::int,
           workout_id, MIN(workout_name), MIN(workout_date), MIN(logged_at), NULL::int
    FROM base_sets
    GROUP BY workout_id
    HAVING SUM(volume_kg) > 0
  ),
  -- The earliest set that reached each best value wins a tie.
  ranked_records AS (
    SELECT
      v.*,
      ROW_NUMBER() OVER (
        PARTITION BY v.kind
        ORDER BY v.value DESC, v.workout_date ASC NULLS LAST, v.logged_at ASC NULLS LAST,
          v.workout_id ASC, v.set_number ASC NULLS LAST
      ) AS rank
    FROM record_values v
  ),
  records AS (
    SELECT jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object(
        'kind', kind,
        'value', value,
        'load_kg', load_kg,
        'reps', reps,
        'workout_id', workout_id,
        'workout_name', workout_name,
        'workout_date', workout_date
      ))
      ORDER BY array_position(
        ARRAY['heaviest_weight', 'best_e1rm', 'best_set_volume', 'most_reps', 'best_session_volume'],
        kind
      )
    ) AS doc
    FROM ranked_records
    WHERE rank = 1
  ),
  -- The newest 100 training days, oldest first for the graphs.
  trend_days AS (
    SELECT
      s.workout_date,
      MAX(s.load_kg) AS max_weight_kg,
      MAX(
        CASE WHEN s.reps > 0 AND s.load_kg > 0
             THEN s.load_kg * (1.0 + s.reps / 30.0)
             ELSE NULL END
      ) AS estimated_1rm,
      MAX(s.volume_kg) AS best_set_volume
    FROM base_sets s
    GROUP BY s.workout_id, s.workout_date
    ORDER BY s.workout_date DESC NULLS LAST
    LIMIT 100
  ),
  trend AS (
    SELECT jsonb_agg(t ORDER BY t.workout_date ASC) AS doc
    FROM trend_days t
  )
  SELECT bests.doc, records.doc, trend.doc
  INTO v_bests, v_records, v_trend
  FROM bests, records, trend;

  RETURN jsonb_build_object(
    'history', COALESCE(v_history, '[]'::jsonb),
    'bests', COALESCE(v_bests, '{}'::jsonb),
    'trend', COALESCE(v_trend, '[]'::jsonb),
    'records', COALESCE(v_records, '[]'::jsonb)
  );
END;
$function$;

COMMENT ON FUNCTION public.get_exercise_detail(uuid, uuid) IS
  'Caller''s history (newest 50 workouts), bests, trend and personal records (with the workout '
  'where each was set) for one exercise. Warm-up sets do not count toward bests or records.';

NOTIFY pgrst, 'reload schema';

COMMIT;
