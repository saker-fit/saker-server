-- Forward only: record badges in feeds read less, and the Following feed keeps its order.
--
-- Review of build 142:
-- 1. private.workout_pr_badges read the author's whole lifting history for every workout post. A page
--    of posts from someone with 900 workouts took 3 to 7 seconds. It now reads the history of the
--    exercises in that workout only. The badges are the same.
-- 2. public._get_social_feed_v123 joined the page to more tables without saying in which order. Once
--    there were more than a few thousand posts the database picked a plan that returned a page oldest
--    first. It now keeps the order it was given, like every other feed function.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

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
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision
        AS load_kg,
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

CREATE OR REPLACE FUNCTION public._get_social_feed_v123(lim integer DEFAULT 20, cursor_post_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    feed.author_id,
    feed.author_username,
    feed.author_display_name,
    feed.author_avatar_url,
    feed.post_id,
    feed.post_date,
    feed.post_type,
    feed.caption,
    feed.image_url,
    feed.workout_name,
    feed.exercise_count,
    feed.total_volume_kg,
    feed.duration_seconds,
    feed.activity_type_label,
    feed.total_distance_m,
    feed.total_activity_seconds,
    feed.avg_hr,
    feed.total_calories,
    feed.sleep_seconds,
    feed.total_steps,
    feed.resting_hr,
    feed.like_count,
    feed.liked_by_me,
    feed.comment_count,
    feed.muscle_volumes,
    feed.hr_zone_data,
    feed.passport_payload,
    feed.image_urls,
    CASE WHEN feed.post_type = 'workout' THEN workout_meta.total_set_count END,
    CASE WHEN feed.post_type = 'workout' THEN
      COALESCE(workout_meta.exercise_previews, '[]'::jsonb)
    END,
    CASE WHEN feed.post_type = 'activity' THEN activity_meta.name END,
    CASE WHEN feed.post_type = 'activity' THEN activity_meta.source END,
    CASE WHEN feed.post_type = 'activity' THEN activity_meta.max_hr END,
    CASE WHEN feed.post_type = 'activity' THEN activity_meta.calories END,
    CASE WHEN feed.post_type = 'activity' THEN
      public._running_best_effort(feed.author_id, post.activity_id)
    END
  FROM public._get_social_feed_v122(lim, cursor_post_id)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN LATERAL (
    SELECT
      (
        SELECT count(es.id)::INT
        FROM public.workout_exercises we
        JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
        WHERE we.workout_id = post.workout_id
      ) AS total_set_count,
      (
        SELECT COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'display_name', preview.display_name,
              'equipment', preview.equipment,
              'set_count', preview.set_count
            )
            ORDER BY preview.order_index, preview.workout_exercise_id
          ),
          '[]'::jsonb
        )
        FROM (
          SELECT
            we.id AS workout_exercise_id,
            we.order_index,
            CASE
              WHEN COALESCE(e.variation, ue.variation) IS NOT NULL
               AND COALESCE(e.variation, ue.variation) NOT IN ('', 'Base')
              THEN CASE
                WHEN COALESCE(e.canonical_name, ue.canonical_name, '')
                  ILIKE COALESCE(e.variation, ue.variation) || ' %'
                THEN COALESCE(e.canonical_name, ue.canonical_name, 'Exercise')
                ELSE trim(
                  COALESCE(e.variation, ue.variation) || ' ' ||
                  COALESCE(e.canonical_name, ue.canonical_name, 'Exercise')
                )
              END
              ELSE COALESCE(e.canonical_name, ue.canonical_name, 'Exercise')
            END AS display_name,
            COALESCE(e.equipment, ue.equipment, '') AS equipment,
            (
              SELECT count(*)::INT
              FROM private.counted_exercise_sets es
              WHERE es.workout_exercise_id = we.id
            ) AS set_count
          FROM public.workout_exercises we
          LEFT JOIN public.exercises e ON e.id = we.exercise_id
          LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
          WHERE we.workout_id = post.workout_id
          ORDER BY we.order_index, we.id
          LIMIT 3
        ) preview
      ) AS exercise_previews
  ) workout_meta ON feed.post_type = 'workout'
  LEFT JOIN public.health_activities activity_meta
    ON feed.post_type = 'activity'
   AND activity_meta.id = post.activity_id
  ORDER BY feed.ordinality;
$function$;

REVOKE ALL ON FUNCTION private.workout_pr_badges(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._get_social_feed_v123(integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.workout_pr_badges(uuid, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public._get_social_feed_v123(integer, uuid) TO service_role;

COMMIT;
