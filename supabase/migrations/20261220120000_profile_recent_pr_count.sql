-- Forward only: "PRs (12 mo)" on your own profile.
--
-- public.get_my_pr_count(p_days) counts the personal records the caller set
-- in the last p_days days (default 365), judged exactly like the PR badges
-- on posts (20261112190000_social_pr_badges.sql): a record only counts when
-- it beats at least one earlier effort, so a first-ever lift or run is never
-- a PR.
--
--   lifts   one per exercise per workout that beat every earlier workout on
--           heaviest weight, best e1RM (Epley, 1-12 reps) or best set
--           volume. Exercises are keyed like private.workout_pr_badges.
--   cardio  one per activity that set a longest distance for its activity
--           type, or (runs only) the fastest time in the 1 Mile / 5K / 10K /
--           Half / Marathon buckets.
--
-- Returns {days, lifts, cardio, total}. Own data only; nothing is written.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_my_pr_count(p_days integer DEFAULT 365)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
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
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision
        AS load_kg,
      COALESCE(es.reps, 0)::int AS reps
    FROM caller AS c
    JOIN public.workouts AS w ON w.user_id = c.uid
    JOIN public.workout_exercises AS we ON we.workout_id = w.id
    JOIN public.exercise_sets AS es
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
       AND (h.load_now > h.load_before + 0.001
            OR h.e1rm_now > h.e1rm_before + 0.001
            OR h.volume_now > h.volume_before + 0.001)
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

COMMENT ON FUNCTION public.get_my_pr_count(integer) IS
  'Personal records the caller set in the last p_days days, judged like post PR badges.';

REVOKE ALL ON FUNCTION public.get_my_pr_count(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_pr_count(integer) TO authenticated;

COMMIT;
