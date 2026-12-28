-- Forward only: private races, private recaps and body weight stay private, and body weight or a
-- failed lift no longer makes a record.
--
-- Review of build 142:
-- 1. Passport Visibility "Private" ("Hide Passport entries from everyone else") still showed races in
--    followers' feeds. A race's own post is now hidden from everyone else, and a race on a workout or
--    activity post is left out of that post.
-- 2. With Content Visibility "Private" the daily recap could still be opened and liked. A recap that
--    follows the settings is now hidden when workouts, nutrition and sleep are all private. A post the
--    person made public themselves is not changed.
-- 3. Bodyweight exercises save body weight as their load. Gaining weight gave "Heaviest weight" on push-ups
--    and planks, and the number shown to friends was the person's body weight, whatever
--    share_bodyweight said. Exercises logged without a weight now have no weight, 1RM or volume
--    records. Where other people can see it, a bodyweight set with nothing added has none either,
--    and get_post_detail leaves the stored load of bodyweight sets out unless body weight is shared.
-- 4. A set with 0 reps (a failed lift) no longer counts as heaviest weight.
--
-- Needs nothing else; it includes the faster private.workout_pr_badges of 20261230143000.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- The load of one set for records, or NULL when it is no record of a lift. p_shared: other people can
-- see the answer.
CREATE OR REPLACE FUNCTION private.saker_record_load_kg(
  p_load_kg double precision, p_reps integer, p_time_seconds integer, p_equipment text, p_metrics text[],
  p_entered_weight double precision, p_entered_value_kg numeric, p_shared boolean
) RETURNS double precision
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN pg_catalog.cardinality(p_metrics) > 0 AND NOT 'weight' = ANY (p_metrics) THEN NULL
    WHEN COALESCE('reps' = ANY (p_metrics), true) AND COALESCE(p_reps, 0) <= 0 AND COALESCE(p_time_seconds, 0) <= 0 THEN NULL
    -- Also with added weight: the total minus the +20 a post shows is the body weight.
    WHEN p_shared AND pg_catalog.lower(pg_catalog.btrim(p_equipment)) = 'bodyweight' THEN NULL
    ELSE p_load_kg
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_record_load_kg(double precision, integer, integer, text, text[], double precision, numeric, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.saker_record_load_kg(double precision, integer, integer, text, text[], double precision, numeric, boolean)
  TO service_role;

CREATE OR REPLACE FUNCTION private.workout_pr_badges(p_user_id uuid, p_workout_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH target AS (
    SELECT w.id, w.logged_at
      FROM public.workouts AS w
     WHERE w.id = p_workout_id
       AND w.user_id = p_user_id
  ),
  -- Only the exercises of this workout can earn a badge, so only their history is read.
  done_here AS (
    SELECT we.exercise_id, we.user_exercise_id
      FROM target AS t
      JOIN public.workout_exercises AS we ON we.workout_id = t.id
  ),
  sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, true) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (w.id = t.id) AS is_target,
      we.order_index,
      we.id AS workout_exercise_id
    FROM target AS t
    JOIN public.workouts AS w
      ON w.user_id = p_user_id
     AND (w.id = t.id
          OR w.logged_at < t.logged_at
          OR (w.logged_at = t.logged_at AND w.id < t.id))
    JOIN public.workout_exercises AS we ON we.workout_id = w.id
    JOIN private.counted_exercise_sets AS es
      ON es.workout_exercise_id = we.id
     AND es.is_completed = true
    LEFT JOIN public.exercises AS e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises AS ue ON ue.id = we.user_exercise_id
    WHERE COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
      AND (we.exercise_id IN (SELECT d.exercise_id FROM done_here AS d WHERE d.exercise_id IS NOT NULL)
           OR (we.exercise_id IS NULL
               AND we.user_exercise_id IN (SELECT d.user_exercise_id FROM done_here AS d WHERE d.user_exercise_id IS NOT NULL)))
  ),
  keyed AS (
    -- Only exercises done in this workout matter.
    SELECT s.*
      FROM sets AS s
     WHERE s.exercise_key IN (
       SELECT exercise_key FROM sets WHERE is_target
     )
  ),
  per_exercise AS (
    SELECT
      exercise_key,
      max(display_name) FILTER (WHERE is_target) AS display_name,
      min(order_index) FILTER (WHERE is_target) AS order_index,
      min(workout_exercise_id) FILTER (WHERE is_target) AS first_we,
      count(*) FILTER (WHERE NOT is_target) AS prior_sets,
      max(load_kg) FILTER (WHERE is_target AND load_kg > 0) AS load_now,
      max(load_kg) FILTER (WHERE NOT is_target AND load_kg > 0) AS load_before,
      max(load_kg * (1 + reps / 30.0))
        FILTER (WHERE is_target AND load_kg > 0 AND reps BETWEEN 1 AND 12)
        AS e1rm_now,
      max(load_kg * (1 + reps / 30.0))
        FILTER (WHERE NOT is_target AND load_kg > 0 AND reps BETWEEN 1 AND 12)
        AS e1rm_before,
      max(load_kg * reps) FILTER (WHERE is_target AND load_kg > 0 AND reps > 0)
        AS volume_now,
      max(load_kg * reps)
        FILTER (WHERE NOT is_target AND load_kg > 0 AND reps > 0)
        AS volume_before
    FROM keyed
    GROUP BY exercise_key
  ),
  best_volume_set AS (
    SELECT DISTINCT ON (exercise_key)
      exercise_key, load_kg, reps
    FROM keyed
    WHERE is_target AND load_kg > 0 AND reps > 0
    ORDER BY exercise_key, load_kg * reps DESC, load_kg DESC, reps DESC
  ),
  badges AS (
    SELECT p.order_index, p.first_we, 1 AS metric_order,
           jsonb_build_object(
             'kind', 'lift', 'metric', 'heaviest_weight', 'rank', 1,
             'value', round(p.load_now::numeric, 2),
             'exercise', p.display_name) AS badge
      FROM per_exercise AS p
     WHERE p.prior_sets > 0
       AND private.lift_beats(p.load_now, p.load_before)
       AND p.load_before IS NOT NULL
    UNION ALL
    SELECT p.order_index, p.first_we, 2,
           jsonb_build_object(
             'kind', 'lift', 'metric', 'best_e1rm', 'rank', 1,
             'value', round(p.e1rm_now::numeric, 1),
             'exercise', p.display_name)
      FROM per_exercise AS p
     WHERE p.prior_sets > 0
       AND p.e1rm_before IS NOT NULL
       AND private.lift_beats(p.e1rm_now, p.e1rm_before)
    UNION ALL
    SELECT p.order_index, p.first_we, 3,
           jsonb_build_object(
             'kind', 'lift', 'metric', 'best_set_volume', 'rank', 1,
             'value', round(v.load_kg::numeric, 2),
             'reps', v.reps,
             'exercise', p.display_name)
      FROM per_exercise AS p
      JOIN best_volume_set AS v USING (exercise_key)
     WHERE p.prior_sets > 0
       AND p.volume_before IS NOT NULL
       AND private.lift_beats(p.volume_now, p.volume_before)
  )
  SELECT COALESCE(
    jsonb_agg(badge ORDER BY order_index, first_we, metric_order),
    '[]'::jsonb
  )
  FROM badges;
$function$;

CREATE OR REPLACE FUNCTION public.get_my_pr_count(p_days integer DEFAULT 365)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH caller AS (
    SELECT auth.uid() AS uid,
           now() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 365), 1), 3650)) AS since,
           LEAST(GREATEST(COALESCE(p_days, 365), 1), 3650) AS days
  ),
  sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      w.id AS workout_id,
      w.logged_at,
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, true) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps
    FROM caller AS c
    JOIN public.workouts AS w ON w.user_id = c.uid
    JOIN public.workout_exercises AS we ON we.workout_id = w.id
    JOIN private.counted_exercise_sets AS es
      ON es.workout_exercise_id = we.id
     AND es.is_completed = true
    LEFT JOIN public.exercises AS e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises AS ue ON ue.id = we.user_exercise_id
    WHERE COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  sessions AS (
    SELECT
      exercise_key, workout_id, logged_at,
      max(load_kg) FILTER (WHERE load_kg > 0) AS load_now,
      max(load_kg * (1 + reps / 30.0))
        FILTER (WHERE load_kg > 0 AND reps BETWEEN 1 AND 12) AS e1rm_now,
      max(load_kg * reps) FILTER (WHERE load_kg > 0 AND reps > 0) AS volume_now
    FROM sets
    GROUP BY exercise_key, workout_id, logged_at
  ),
  lift_history AS (
    SELECT
      s.*,
      max(load_now) OVER earlier AS load_before,
      max(e1rm_now) OVER earlier AS e1rm_before,
      max(volume_now) OVER earlier AS volume_before
    FROM sessions AS s
    WINDOW earlier AS (
      PARTITION BY exercise_key
      ORDER BY logged_at, workout_id
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    )
  ),
  lift_prs AS (
    SELECT count(*)::int AS n
      FROM lift_history AS h, caller AS c
     WHERE h.logged_at >= c.since
       AND (private.lift_beats(h.load_now, h.load_before)
            OR private.lift_beats(h.e1rm_now, h.e1rm_before)
            OR private.lift_beats(h.volume_now, h.volume_before))
  ),
  activities AS (
    SELECT ha.id, ha.activity_type, ha.start_time,
           ha.distance_m::double precision AS distance_m,
           ha.duration_seconds
      FROM caller AS c
      JOIN public.health_activities AS ha ON ha.user_id = c.uid
     WHERE ha.activity_type NOT IN ('strength_training', 'other')
  ),
  distance_history AS (
    SELECT
      a.*,
      count(*) OVER earlier AS earlier_count,
      max(NULLIF(a.distance_m, 0)) OVER earlier AS distance_before
    FROM activities AS a
    WINDOW earlier AS (
      PARTITION BY activity_type
      ORDER BY start_time, id
      ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    )
  ),
  buckets(label, min_m, max_m) AS (
    VALUES
      ('1 Mile'::text, 1529::double precision, 1690::double precision),
      ('5K'::text, 4750::double precision, 5250::double precision),
      ('10K'::text, 9500::double precision, 10500::double precision),
      ('Half Marathon'::text, 20043::double precision, 22153::double precision),
      ('Marathon'::text, 40085::double precision, 44305::double precision)
  ),
  bucket_runs AS (
    SELECT a.id, a.start_time, a.duration_seconds, b.label
      FROM activities AS a
      JOIN buckets AS b ON a.distance_m BETWEEN b.min_m AND b.max_m
     WHERE a.activity_type = 'running'
       AND a.duration_seconds > 0
  ),
  fastest_history AS (
    SELECT
      r.*,
      min(r.duration_seconds) OVER (
        PARTITION BY r.label
        ORDER BY r.start_time, r.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
      ) AS fastest_before
    FROM bucket_runs AS r
  ),
  cardio_pr_ids AS (
    SELECT d.id
      FROM distance_history AS d, caller AS c
     WHERE d.start_time >= c.since
       AND d.distance_m > 0
       AND d.earlier_count > 0
       AND d.distance_m > COALESCE(d.distance_before, 0) + 0.5
    UNION
    SELECT f.id
      FROM fastest_history AS f, caller AS c
     WHERE f.start_time >= c.since
       AND f.fastest_before IS NOT NULL
       AND f.duration_seconds < f.fastest_before
  )
  SELECT CASE WHEN c.uid IS NULL THEN NULL ELSE jsonb_build_object(
    'days', c.days,
    'lifts', l.n,
    'cardio', (SELECT count(*)::int FROM cardio_pr_ids),
    'total', l.n + (SELECT count(*)::int FROM cardio_pr_ids)
  ) END
  FROM caller AS c, lift_prs AS l;
$function$;

CREATE OR REPLACE FUNCTION private.personal_records_for(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_exercises jsonb;
  v_cardio jsonb;
  v_timezone text;
  v_year_start timestamptz;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('exercise_records', '{}'::jsonb,
                              'cardio_records', '{}'::jsonb);
  END IF;

  v_timezone := private.timezone_or_utc((
    SELECT profile.timezone
      FROM public.user_profiles AS profile
     WHERE profile.id = p_user_id));
  v_year_start := pg_catalog.date_trunc(
    'year', pg_catalog.now() AT TIME ZONE v_timezone
  ) AT TIME ZONE v_timezone;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      -- Unchanged on purpose: the app compares a finished workout with these bests, and its
      -- sets carry body weight. A null best here would make every push-up day a new record.
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS lifted_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM private.counted_exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  record_sets AS (
    SELECT raw_sets.*, load_kg * reps AS volume_kg FROM raw_sets
  ),
  ranked_sets AS (
    SELECT
      record_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS weight_rank,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM record_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_weight_workout_id', best_weight_workout_id,
    'best_volume_kg', best_volume_kg,
    'best_volume_workout_id', best_volume_workout_id,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN weight_rank = 1 THEN workout_id END) AS best_weight_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN workout_id END) AS best_volume_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(lifted_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_activities AS (
    SELECT
      id,
      activity_type,
      distance_m,
      duration_seconds,
      start_time
    FROM public.health_activities
    WHERE user_id = p_user_id
      AND activity_type NOT IN ('strength_training', 'other')
  ),
  ranked_activities AS (
    SELECT
      raw_activities.*,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY distance_m DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS distance_rank,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY duration_seconds DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS duration_rank
    FROM raw_activities
  )
  SELECT COALESCE(jsonb_object_agg(activity_type, jsonb_build_object(
    'best_distance_m', best_distance_m,
    'best_distance_activity_id', best_distance_activity_id,
    'best_duration_s', best_duration_s,
    'best_duration_activity_id', best_duration_activity_id,
    'total_distance_m', total_distance_m,
    'activity_count', activity_count,
    'total_distance_year_m', total_distance_year_m,
    'activity_count_year', activity_count_year
  )), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      MAX(distance_m) AS best_distance_m,
      MAX(CASE WHEN distance_rank = 1 THEN id END) AS best_distance_activity_id,
      MAX(duration_seconds) AS best_duration_s,
      MAX(CASE WHEN duration_rank = 1 THEN id END) AS best_duration_activity_id,
      SUM(distance_m) AS total_distance_m,
      COUNT(*) AS activity_count,
      COALESCE(SUM(distance_m) FILTER (WHERE start_time >= v_year_start), 0)
        AS total_distance_year_m,
      COUNT(*) FILTER (WHERE start_time >= v_year_start) AS activity_count_year
    FROM ranked_activities
    GROUP BY activity_type
  ) sub;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_personal_records(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_exercises jsonb;
  v_cardio jsonb;
  v_year_start timestamptz := date_trunc('year', now() AT TIME ZONE private.progression_user_timezone(target_user_id))
    AT TIME ZONE private.progression_user_timezone(target_user_id);
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Same suspension rule as get_user_profile (wave 2, P2-S5); the
  -- answer is the one a block gives, so no new response shape.
  IF v_caller <> target_user_id
     AND public._is_user_socially_suspended(target_user_id) THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  IF NOT _can_see_section(v_caller, target_user_id, 'show_workouts') THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, true) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM private.counted_exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = target_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  record_sets AS (
    SELECT raw_sets.*, load_kg * reps AS volume_kg FROM raw_sets
  ),
  ranked_sets AS (
    SELECT
      record_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM record_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  SELECT COALESCE(jsonb_object_agg(activity_type, cardio_obj), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  -- Round 2 (DBF-04): lift numbers and activity results follow the owner's switches.
  -- Round 5 (DBF5-04) adds best_volume_reps to the lift numbers.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, target_user_id);
  IF NOT v_vis.lifts THEN
    v_exercises := private.saker_null_keys_in_map(v_exercises, ARRAY['best_weight_kg', 'best_volume_kg', 'best_volume_weight_kg', 'best_volume_reps', 'total_volume_kg']);
  END IF;
  IF NOT v_vis.activity THEN
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['best_distance_m', 'best_duration_s', 'total_distance_m', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s', 'total_distance_year_m']);
  END IF;
  -- Round 4 (DBF4-01): run and cardio bests follow share_run_performances; totals and
  -- counts (training history) follow share_training_history.
  IF NOT v_vis.run_performances THEN
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['best_distance_m', 'best_duration_s', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s']);
  END IF;
  IF NOT v_vis.training_history THEN
    v_exercises := private.saker_null_keys_in_map(v_exercises, ARRAY['total_volume_kg', 'set_count']);
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['total_distance_m', 'activity_count', 'total_distance_year_m', 'activity_count_year']);
  END IF;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.compare_users(p_target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_can_compare boolean;
  v_can_workouts boolean;
  v_result jsonb;
  v_me_exercises jsonb;
  v_them_exercises jsonb;
  v_me_cardio jsonb;
  v_them_cardio jsonb;
  v_exercise_names jsonb;
  v_cardio_types jsonb;
  v_year_start timestamptz := date_trunc('year', now() AT TIME ZONE private.progression_user_timezone(auth.uid()))
    AT TIME ZONE private.progression_user_timezone(auth.uid());
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_caller = p_target_id THEN
    RAISE EXCEPTION 'Cannot compare with yourself';
  END IF;

  -- Same suspension rule as get_user_profile (wave 2, P2-S5); the
  -- answer is the one a block gives, so no new response shape.
  IF public._is_user_socially_suspended(p_target_id) THEN
    RETURN jsonb_build_object('error', 'compare_not_allowed');
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'allow_compare')
    INTO v_can_compare;
  IF NOT v_can_compare THEN
    RETURN jsonb_build_object('error', 'compare_not_allowed');
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'show_workouts')
    INTO v_can_workouts;
  IF NOT v_can_workouts THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH all_exercises AS (
    SELECT DISTINCT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment
    FROM public.workout_exercises we
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id IN (v_caller, p_target_id)
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  )
  SELECT COALESCE(
    jsonb_agg(
      exercise_key
      ORDER BY lower(display_name), lower(equipment), exercise_key
    ),
    '[]'::jsonb
  )
  INTO v_exercise_names
  FROM all_exercises;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, true) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM private.counted_exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  record_sets AS (
    SELECT raw_sets.*, load_kg * reps AS volume_kg FROM raw_sets
  ),
  ranked_sets AS (
    SELECT
      record_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM record_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_me_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, true) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM private.counted_exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_target_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  record_sets AS (
    SELECT raw_sets.*, load_kg * reps AS volume_kg FROM raw_sets
  ),
  ranked_sets AS (
    SELECT
      record_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM record_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_them_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH all_types AS (
    SELECT DISTINCT activity_type
    FROM public.health_activities
    WHERE user_id IN (v_caller, p_target_id)
      AND activity_type NOT IN ('strength_training', 'other')
  )
  SELECT jsonb_agg(activity_type ORDER BY activity_type)
    INTO v_cardio_types
    FROM all_types;

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_me_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  v_year_start := date_trunc('year', now() AT TIME ZONE private.progression_user_timezone(p_target_id))
    AT TIME ZONE private.progression_user_timezone(p_target_id);

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_them_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  -- The other athlete's lift numbers and activity results follow their privacy
  -- switches (round 2, DBF-04); keys stay, values become null. Round 5 (DBF5-04) adds
  -- best_volume_reps to the lift numbers.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, p_target_id);
  IF NOT v_vis.lifts THEN
    v_them_exercises := private.saker_null_keys_in_map(v_them_exercises, ARRAY['best_weight_kg', 'best_volume_kg', 'best_volume_weight_kg', 'best_volume_reps', 'total_volume_kg']);
  END IF;
  IF NOT v_vis.activity THEN
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['best_distance_m', 'best_duration_s', 'total_distance_m', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s', 'total_distance_year_m']);
  END IF;
  -- Round 4 (DBF4-01): run and cardio bests follow share_run_performances; totals and
  -- counts (training history) follow share_training_history.
  IF NOT v_vis.run_performances THEN
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['best_distance_m', 'best_duration_s', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s']);
  END IF;
  IF NOT v_vis.training_history THEN
    v_them_exercises := private.saker_null_keys_in_map(v_them_exercises, ARRAY['total_volume_kg', 'set_count']);
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['total_distance_m', 'activity_count', 'total_distance_year_m', 'activity_count_year']);
  END IF;

  v_result := jsonb_build_object(
    'exercise_keys', COALESCE(v_exercise_names, '[]'::jsonb),
    'exercise_names', COALESCE(v_exercise_names, '[]'::jsonb),
    'cardio_types', COALESCE(v_cardio_types, '[]'::jsonb),
    'me_exercises', COALESCE(v_me_exercises, '{}'::jsonb),
    'them_exercises', COALESCE(v_them_exercises, '{}'::jsonb),
    'me_cardio', COALESCE(v_me_cardio, '{}'::jsonb),
    'them_cardio', COALESCE(v_them_cardio, '{}'::jsonb)
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_exercise_leaderboard(p_exercise_id uuid DEFAULT NULL::uuid, p_user_exercise_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'authentication required';
  END IF;

  WITH visible_users AS (
    SELECT v_caller AS user_id

    UNION

    SELECT follow.following_id AS user_id
    FROM public.user_follows AS follow
    WHERE follow.follower_id = v_caller
      AND follow.status = 'accepted'
      AND NOT public._is_user_socially_suspended(follow.following_id)
      AND public._can_see_section(
        v_caller,
        follow.following_id,
        'show_workouts'
      )
      -- Round 2 (DBF-04): only athletes who share lift numbers with the caller.
      AND (SELECT v.lifts
             FROM private.saker_post_viewer_visibility(v_caller, follow.following_id) AS v)
  ),
  user_bests AS (
    SELECT
      workout.user_id,
      pg_catalog.max(private.saker_record_load_kg(exercise_set.weight_kg, exercise_set.reps, exercise_set.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        exercise_set.entered_weight, exercise_set.entered_value_kg, true)) AS best_weight_kg
    FROM private.counted_exercise_sets AS exercise_set
    JOIN public.workout_exercises AS workout_exercise
      ON workout_exercise.id = exercise_set.workout_exercise_id
    JOIN public.workouts AS workout
      ON workout.id = workout_exercise.workout_id
    LEFT JOIN public.exercises AS e ON e.id = workout_exercise.exercise_id
    LEFT JOIN public.user_exercises AS ue ON ue.id = workout_exercise.user_exercise_id
    WHERE exercise_set.is_completed = true
      AND exercise_set.weight_kg > 0
      AND workout.user_id IN (
        SELECT visible.user_id
        FROM visible_users AS visible
      )
      AND (
        (
          p_exercise_id IS NOT NULL
          AND workout_exercise.exercise_id = p_exercise_id
        )
        OR (
          p_user_exercise_id IS NOT NULL
          AND workout_exercise.user_exercise_id = p_user_exercise_id
        )
      )
    GROUP BY workout.user_id
  ),
  ranked_bests AS (
    SELECT
      best.user_id,
      best.best_weight_kg,
      pg_catalog.row_number() OVER (
        ORDER BY best.best_weight_kg DESC, best.user_id
      ) AS rank
    FROM user_bests AS best
    WHERE best.best_weight_kg > 0
  )
  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'user_id', ranked.user_id,
      'display_name', COALESCE(profile.display_name, 'User'),
      'avatar_url', profile.avatar_url,
      'best_weight_kg', ranked.best_weight_kg,
      'rank', ranked.rank
    )
    ORDER BY ranked.best_weight_kg DESC, ranked.user_id
  )
  INTO v_result
  FROM ranked_bests AS ranked
  LEFT JOIN public.user_profiles AS profile
    ON profile.id = ranked.user_id;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_exercise_detail(p_exercise_id uuid DEFAULT NULL::uuid, p_user_exercise_id uuid DEFAULT NULL::uuid)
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
  WITH finished_sets AS (
    SELECT
      private.saker_record_load_kg(COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision, es.reps, es.time_seconds,
        COALESCE(e.equipment, ue.equipment), COALESCE(e.logged_metrics, ue.logged_metrics),
        es.entered_weight, es.entered_value_kg, false) AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (COALESCE(es.effective_total_resistance_kg, es.weight_kg) * COALESCE(es.reps, 0))::double precision
        AS lifted_kg,
      w.id AS workout_id,
      w.name AS workout_name,
      w.workout_date,
      w.logged_at,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND lower(COALESCE(es.set_type, '')) NOT IN ('warmup', 'warm-up', 'w')
      AND (
        (p_exercise_id IS NOT NULL AND we.exercise_id = p_exercise_id) OR
        (p_user_exercise_id IS NOT NULL AND we.user_exercise_id = p_user_exercise_id)
      )
  ),
  base_sets AS (
    SELECT f.*, f.load_kg * f.reps AS volume_kg FROM finished_sets f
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
      'total_volume_kg', SUM(lifted_kg),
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

CREATE OR REPLACE FUNCTION public._get_post_detail_v122(target_post_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _post RECORD;
  _workouts JSONB := '[]'::jsonb;
  _activities JSONB := '[]'::jsonb;
  _nutrition JSONB := public._empty_post_nutrition();
  _health JSONB := public._empty_post_health();
  _like_count INT := 0;
  _liked_by_me BOOLEAN := false;
  _comment_count INT := 0;
  _author_username TEXT;
  _author_display_name TEXT;
  _author_avatar_url TEXT;
  _author_timezone TEXT := 'UTC';
  _can_nutrition BOOLEAN := false;
  _can_sleep BOOLEAN := false;
  _vis RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_date,
    up.post_type,
    up.workout_id,
    up.activity_id,
    up.caption,
    up.image_url,
    up.image_urls,
    up.muscle_volumes,
    up.hr_zone_data,
    up.passport_payload
    INTO _post
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT
    prof.username,
    prof.display_name,
    prof.avatar_url,
    COALESCE(NULLIF(prof.timezone, ''), 'UTC')
    INTO _author_username, _author_display_name, _author_avatar_url, _author_timezone
    FROM public.user_profiles prof
   WHERE prof.id = _post.user_id;

  _can_nutrition := public._can_see_section(_caller, _post.user_id, 'show_nutrition');
  _can_sleep := public._can_see_section(_caller, _post.user_id, 'show_sleep');
  -- Website privacy switches (round 2, DBF-04): activity details, heart rate and
  -- lift numbers are shown to others only where the author shares them.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(_caller, _post.user_id);

  SELECT count(*)::INT
    INTO _like_count
    FROM public.post_likes pl
   WHERE pl.post_id = target_post_id;

  SELECT EXISTS(
    SELECT 1
      FROM public.post_likes pl
     WHERE pl.post_id = target_post_id
       AND pl.user_id = _caller
  )
    INTO _liked_by_me;

  SELECT count(*)::INT
    INTO _comment_count
    FROM public.post_comments pc
   WHERE pc.post_id = target_post_id
     AND COALESCE(pc.moderation_hidden, false) = false
     AND NOT public._is_user_socially_suspended(pc.user_id)
     AND (
       pc.parent_comment_id IS NULL
       OR EXISTS (
         SELECT 1
           FROM public.post_comments parent
          WHERE parent.id = pc.parent_comment_id
            AND COALESCE(parent.moderation_hidden, false) = false
            AND NOT public._is_user_socially_suspended(parent.user_id)
       )
     );

  IF _post.post_type = 'workout' THEN
    SELECT COALESCE(
      jsonb_agg(w_row ORDER BY w_row->>'logged_at' DESC),
      '[]'::jsonb
    )
      INTO _workouts
      FROM (
        SELECT jsonb_build_object(
          'id', w.id,
          'name', w.name,
          'workout_date', w.workout_date,
          'duration_seconds', w.duration_seconds,
          'average_hr', CASE WHEN _vis.heart_rate THEN w.average_hr END,
          'max_hr', CASE WHEN _vis.heart_rate THEN w.max_hr END,
          'notes', CASE WHEN _caller = _post.user_id THEN w.notes END,
          'logged_at', w.logged_at,
          'exercises', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key', COALESCE(
                  'exercise:' || we.exercise_id::text,
                  'user_exercise:' || we.user_exercise_id::text,
                  'label:' || public.resolve_exercise_display_name(
                    COALESCE(e.canonical_name, ue.canonical_name),
                    COALESCE(e.variation, ue.variation)
                  ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                ),
                'display_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_id', we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment', COALESCE(e.equipment, ue.equipment, ''),
                'notes', CASE WHEN _caller = _post.user_id THEN we.notes END,
                'sets', COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      -- Round 5 (DBF5-04): every per-set number follows share_lift_numbers.
                      'set_number', es.set_number,
                      'reps', CASE WHEN _vis.lifts THEN es.reps END,
                      -- A bodyweight set stores body weight in its load, which has its own switch.
                      'weight_kg', CASE WHEN _vis.lifts
                        AND (_vis.bodyweight OR pg_catalog.lower(pg_catalog.btrim(COALESCE(e.equipment, ue.equipment, ''))) <> 'bodyweight')
                        THEN es.weight_kg END,
                      'entered_weight', CASE WHEN _vis.lifts THEN es.entered_weight END,
                      'entered_unit', es.entered_unit,
                      'rpe', CASE WHEN _vis.lifts THEN es.rpe END,
                      'set_type', es.set_type,
                      'time_seconds', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'time_seconds')::INT END,
                      'distance_meters', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'distance_meters')::double precision END,
                      'calories', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'calories')::double precision END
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
        ) AS w_row
          FROM public.workouts w
         WHERE w.id = _post.workout_id
      ) sub;
  ELSIF _post.post_type = 'activity' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', ha.id,
          'external_id', CASE WHEN _caller = _post.user_id THEN ha.external_id END,
          'activity_type', ha.activity_type,
          -- Round 3 (DBF3-08): name, times and source follow activity_visibility too.
          'name', CASE WHEN _vis.activity THEN ha.name END,
          'start_time', CASE WHEN _vis.activity THEN ha.start_time END,
          'duration_seconds', CASE WHEN _vis.activity THEN ha.duration_seconds END,
          'distance_m', CASE WHEN _vis.activity THEN ha.distance_m END,
          'calories', CASE WHEN _vis.activity THEN ha.calories END,
          'avg_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.avg_hr END,
          'max_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.max_hr END,
          'hr_zone_data', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.hr_zone_data END,
          'logged_at', CASE WHEN _vis.activity THEN ha.logged_at END,
          'source', CASE WHEN _vis.activity THEN ha.source END,
          'fit_file_hash', CASE WHEN _caller = _post.user_id THEN ha.fit_file_hash END
        )
      ),
      '[]'::jsonb
    )
      INTO _activities
      FROM public.health_activities ha
     WHERE ha.id = _post.activity_id;
  ELSIF _post.post_type = 'daily' THEN
    IF _post.post_date < ((now() AT TIME ZONE _author_timezone)::date)
       AND _can_nutrition THEN
      SELECT jsonb_build_object(
        'total_calories', COALESCE(sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_protein', COALESCE(sum(COALESCE(fl.protein_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_carbs', COALESCE(sum(COALESCE(fl.carbs_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fat', COALESCE(sum(COALESCE(fl.fat_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fiber', COALESCE(sum(COALESCE(fl.fiber_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'meal_count', count(*)::INT
      )
        INTO _nutrition
        FROM public.food_logs fl
       WHERE fl.user_id = _post.user_id
         AND (fl.logged_at AT TIME ZONE _author_timezone)::date = _post.post_date;
    END IF;

    IF _can_sleep THEN
      SELECT COALESCE(
        jsonb_build_object(
          'steps', COALESCE(hs.steps, 0),
          'resting_hr', CASE WHEN _vis.heart_rate THEN COALESCE(hs.resting_hr, 0) ELSE 0 END,
          'sleep_seconds', COALESCE(hs.sleep_seconds, 0),
          'hrv_rmssd', CASE WHEN _vis.heart_rate THEN COALESCE(hs.hrv_rmssd, 0) ELSE 0 END,
          'active_calories', COALESCE(hs.active_calories, 0),
          'total_calories', COALESCE(hs.total_calories, 0)
        ),
        public._empty_post_health()
      )
        INTO _health
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _post.user_id
         AND hs.summary_date = _post.post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := jsonb_build_object(
    'post_id', _post.id,
    'post_date', _post.post_date,
    'post_type', _post.post_type,
    'caption', _post.caption,
    'image_url', _post.image_url,
    'image_urls', COALESCE(to_jsonb(_post.image_urls), '[]'::jsonb),
    'author_id', _post.user_id,
    'author_username', _author_username,
    'author_display_name', _author_display_name,
    'author_avatar_url', _author_avatar_url,
    'workouts', COALESCE(_workouts, '[]'::jsonb),
    'activities', COALESCE(_activities, '[]'::jsonb),
    'nutrition', COALESCE(_nutrition, public._empty_post_nutrition()),
    'health', COALESCE(_health, public._empty_post_health()),
    'like_count', _like_count,
    'liked_by_me', _liked_by_me,
    'comment_count', _comment_count,
    'muscle_volumes', CASE WHEN _vis.lifts THEN _post.muscle_volumes END,
    'hr_zone_data', CASE
      WHEN _vis.heart_rate AND (_post.post_type <> 'activity' OR _vis.activity)
      THEN COALESCE(_post.hr_zone_data, (
        SELECT ha.hr_zone_data
          FROM public.health_activities ha
         WHERE ha.id = _post.activity_id
      ))
    END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    'passport_payload', private.saker_passport_payload_for_viewer(
      NULLIF(_post.passport_payload, '{}'::jsonb), _vis.run_performances, _vis.lifts)
  );

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._can_view_post(p_caller_id uuid, p_post_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _post RECORD;
  _workout_visibility TEXT := 'followers';
  _owner RECORD;
BEGIN
  IF p_caller_id IS NULL OR p_post_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_type,
    up.visibility,
    up.deleted,
    COALESCE(up.moderation_hidden, false) AS moderation_hidden
    INTO _post
    FROM public.user_posts up
   WHERE up.id = p_post_id;

  IF NOT FOUND OR COALESCE(_post.deleted, false) OR COALESCE(_post.moderation_hidden, false) THEN
    RETURN false;
  END IF;

  IF p_caller_id = _post.user_id THEN
    RETURN true;
  END IF;

  IF public._is_user_socially_suspended(_post.user_id) THEN
    RETURN false;
  END IF;

  IF NOT public._can_see_user(p_caller_id, _post.user_id) THEN
    RETURN false;
  END IF;

  SELECT COALESCE(upf.show_hardware, 'followers') IN ('private', 'nobody') AS passport_private,
         COALESCE(upf.privacy_settings ->> 'show_workouts', 'followers') IN ('private', 'nobody')
           AND COALESCE(upf.privacy_settings ->> 'show_nutrition', 'private') IN ('private', 'nobody')
           AND COALESCE(upf.privacy_settings ->> 'show_sleep', 'private') IN ('private', 'nobody') AS content_private
    INTO _owner
    FROM public.user_profiles upf
   WHERE upf.id = _post.user_id;

  -- Passport Visibility "Private" hides races from everyone else, in feeds too.
  IF _post.post_type = 'passport' AND _owner.passport_private THEN
    RETURN false;
  END IF;

  IF _post.visibility = 'public' THEN
    RETURN true;
  END IF;

  IF _post.visibility = 'followers' THEN
    RETURN EXISTS (
      SELECT 1
        FROM public.user_follows uf
       WHERE uf.follower_id = p_caller_id
         AND uf.following_id = _post.user_id
         AND uf.status = 'accepted'
    );
  END IF;

  IF _post.visibility = 'nobody' THEN
    RETURN false;
  END IF;

  IF COALESCE(_post.post_type, 'daily') = 'daily' THEN
    -- Content Visibility "Private": nothing a recap is made of is shared with anyone.
    RETURN NOT COALESCE(_owner.content_private, false);
  END IF;

  SELECT COALESCE(upf.privacy_settings ->> 'show_workouts', 'followers')
    INTO _workout_visibility
    FROM public.user_profiles upf
   WHERE upf.id = _post.user_id;

  CASE COALESCE(_workout_visibility, 'followers')
    WHEN 'public' THEN
      RETURN true;
    WHEN 'nobody' THEN
      RETURN false;
    WHEN 'private' THEN
      RETURN false;
    ELSE
      RETURN EXISTS (
        SELECT 1
          FROM public.user_follows uf
         WHERE uf.follower_id = p_caller_id
           AND uf.following_id = _post.user_id
           AND uf.status = 'accepted'
      );
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_passport_payload_for_viewer(p_payload jsonb, p_run_performances boolean, p_lifts boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    -- A race shown on a workout or activity post: Passport Visibility "Private" hides it too.
    WHEN EXISTS (
      SELECT 1
        FROM public.user_event_participations AS u
        JOIN public.user_profiles AS owner ON owner.id = u.user_id
       WHERE u.id = CASE WHEN p_payload ->> 'participation_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                         THEN (p_payload ->> 'participation_id')::uuid END
         AND u.user_id IS DISTINCT FROM auth.uid()
         AND owner.show_hardware IN ('private', 'nobody'))
    THEN NULL
    WHEN p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object'
      OR private.saker_passport_results_visible(p_payload ->> 'metrics_type',
                                                p_run_performances, p_lifts)
    THEN p_payload
    ELSE p_payload
      || COALESCE((SELECT pg_catalog.jsonb_object_agg(k, 'null'::jsonb)
                     FROM pg_catalog.unnest(ARRAY['result_time', 'result_label', 'result_time_label',
                                                  'primary_metric', 'official_time_seconds',
                                                  'finish_time_seconds']) AS k
                    WHERE p_payload ? k), '{}'::jsonb)
      || CASE WHEN p_payload ? 'metrics_payload'
              THEN pg_catalog.jsonb_build_object('metrics_payload',
                     private.saker_jsonb_null_values(p_payload -> 'metrics_payload'))
              ELSE '{}'::jsonb END
  END;
$function$;

REVOKE ALL ON FUNCTION private.workout_pr_badges(uuid, bigint), private.personal_records_for(uuid),
  public._get_post_detail_v122(uuid), public._can_view_post(uuid, uuid),
  private.saker_passport_payload_for_viewer(jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_my_pr_count(integer), public.get_user_personal_records(uuid),
  public.compare_users(uuid), public.get_exercise_leaderboard(uuid, uuid), public.get_exercise_detail(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.workout_pr_badges(uuid, bigint), private.personal_records_for(uuid),
  public._get_post_detail_v122(uuid), public._can_view_post(uuid, uuid),
  private.saker_passport_payload_for_viewer(jsonb, boolean, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_my_pr_count(integer), public.get_user_personal_records(uuid),
  public.compare_users(uuid), public.get_exercise_leaderboard(uuid, uuid), public.get_exercise_detail(uuid, uuid)
  TO authenticated, service_role;

COMMIT;
