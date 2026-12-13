-- Wave 2, package A, items B and C (audit P1-S2, P2-S5, P2-S2): blocks and
-- suspensions in the social read functions, wildcard-safe user search, and
-- comment removal by the post's owner.
--
-- Every function below is re-created from its latest definition (the
-- catalog after 20261114120000) with only the marked change. CREATE OR
-- REPLACE keeps the owner (postgres), SECURITY DEFINER, search_path,
-- signature, return shape and ACL.
--
-- B. Blocks and suspensions
--   * get_post_comments: a comment is left out when the viewer and its
--     author have blocked each other in either direction, and a reply is
--     left out when the viewer and the parent comment's author have.
--   * get_followers / get_following: a block either way between the caller
--     and the target returns an empty list; listed users with a block either
--     way with the caller are left out.
--   * get_notifications: notifications whose actor the caller blocked, who
--     blocked the caller, or who is suspended are left out. The rows stay in
--     the table; unblocking shows them again.
--   * compare_users / get_user_personal_records: the target's social
--     suspension is checked like get_user_profile does. The answer is the
--     one a block already gives ({"error":"compare_not_allowed"} and
--     {"error":"workouts_private"}), so clients see no new shape.
--   * search_users: % and _ in the query are literal characters and the
--     query needs at least 2 characters (shorter returns no rows).
--   * Comment counts in the feed and post-detail functions are computed
--     inline in the large feed bodies (20261113100300), not by a shared
--     helper, so they are unchanged here: a count can include comments from
--     an account the comment list no longer shows.
--
-- C. Post owners can remove comments on their own posts
--   * delete_comment deletes when the caller wrote the comment or owns the
--     post; nobody else. Replies under a removed comment go with it
--     (existing ON DELETE CASCADE), exactly as when the author deletes it.
--   * Policy post_comments_delete gets the same rule. authenticated holds no
--     DELETE privilege on post_comments today, so the policy matters only if
--     a future grant opens direct deletes.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- get_post_comments
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_post_comments(target_post_id uuid)
 RETURNS TABLE(id uuid, post_id uuid, user_id uuid, username text, display_name text, avatar_url text, parent_comment_id uuid, body text, created_at timestamp with time zone, like_count bigint, liked_by_me boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.post_id,
    c.user_id,
    p.username,
    p.display_name,
    p.avatar_url,
    c.parent_comment_id,
    c.body,
    c.created_at,
    COALESCE((
      SELECT count(*)
        FROM public.comment_likes cl
       WHERE cl.comment_id = c.id
    ), 0) AS like_count,
    EXISTS (
      SELECT 1
        FROM public.comment_likes cl
       WHERE cl.comment_id = c.id
         AND cl.user_id = _caller
    ) AS liked_by_me
  FROM public.post_comments c
  JOIN public.user_profiles p ON p.id = c.user_id
  WHERE c.post_id = target_post_id
    AND COALESCE(c.moderation_hidden, false) = false
    AND (
      c.user_id = _caller
      OR NOT public._is_user_socially_suspended(c.user_id)
    )
    -- Wave 2 (P1-S2): no comments between accounts that blocked each other.
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_blocks b
       WHERE (b.blocker_id = _caller AND b.blocked_id = c.user_id)
          OR (b.blocker_id = c.user_id AND b.blocked_id = _caller)
    )
    AND (
      c.parent_comment_id IS NULL
      OR (
        public._can_view_comment(_caller, c.parent_comment_id)
        AND NOT EXISTS (
          SELECT 1
            FROM public.post_comments parent
            JOIN public.user_blocks b
              ON (b.blocker_id = _caller AND b.blocked_id = parent.user_id)
              OR (b.blocker_id = parent.user_id AND b.blocked_id = _caller)
           WHERE parent.id = c.parent_comment_id
        )
      )
    )
  ORDER BY c.created_at ASC;
END;
$function$;

-- ---------------------------------------------------------------------------
-- get_followers, get_following
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_followers(target_id uuid, lim integer DEFAULT 30, cursor_ts timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(follow_id uuid, user_id uuid, username text, display_name text, avatar_url text, is_public boolean, followed_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller  UUID := auth.uid();
  _target  RECORD;
  _can_see BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN;
  END IF;

  -- Blocks either way hide the whole list (wave 2, P2-S5).
  IF _caller <> target_id AND EXISTS (
    SELECT 1
      FROM public.user_blocks b
     WHERE (b.blocker_id = _caller AND b.blocked_id = target_id)
        OR (b.blocker_id = target_id AND b.blocked_id = _caller)
  ) THEN
    RETURN;
  END IF;

  SELECT up.is_public INTO _target FROM public.user_profiles up WHERE up.id = target_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF _caller = target_id OR _target.is_public THEN
    _can_see := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.user_follows
      WHERE follower_id = _caller AND following_id = target_id AND status = 'accepted'
    ) INTO _can_see;
  END IF;

  IF NOT _can_see THEN RETURN; END IF;

  RETURN QUERY
    SELECT
      f.id            AS follow_id,
      f.follower_id   AS user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      COALESCE(p.is_public, false) AS is_public,
      f.created_at    AS followed_at
    FROM public.user_follows f
    LEFT JOIN public.user_profiles p ON p.id = f.follower_id
    WHERE f.following_id = target_id
      AND f.status = 'accepted'
      AND NOT public._is_user_socially_suspended(f.follower_id)
      AND NOT EXISTS (
        SELECT 1
          FROM public.user_blocks b
         WHERE (b.blocker_id = _caller AND b.blocked_id = f.follower_id)
            OR (b.blocker_id = f.follower_id AND b.blocked_id = _caller)
      )
      AND (cursor_ts IS NULL OR f.created_at < cursor_ts)
    ORDER BY f.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_following(target_id uuid, lim integer DEFAULT 30, cursor_ts timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(follow_id uuid, user_id uuid, username text, display_name text, avatar_url text, is_public boolean, followed_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller  UUID := auth.uid();
  _target  RECORD;
  _can_see BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN;
  END IF;

  -- Blocks either way hide the whole list (wave 2, P2-S5).
  IF _caller <> target_id AND EXISTS (
    SELECT 1
      FROM public.user_blocks b
     WHERE (b.blocker_id = _caller AND b.blocked_id = target_id)
        OR (b.blocker_id = target_id AND b.blocked_id = _caller)
  ) THEN
    RETURN;
  END IF;

  SELECT up.is_public INTO _target FROM public.user_profiles up WHERE up.id = target_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF _caller = target_id OR _target.is_public THEN
    _can_see := true;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.user_follows
      WHERE follower_id = _caller AND following_id = target_id AND status = 'accepted'
    ) INTO _can_see;
  END IF;

  IF NOT _can_see THEN RETURN; END IF;

  RETURN QUERY
    SELECT
      f.id            AS follow_id,
      f.following_id  AS user_id,
      p.username,
      p.display_name,
      p.avatar_url,
      COALESCE(p.is_public, false) AS is_public,
      f.created_at    AS followed_at
    FROM public.user_follows f
    LEFT JOIN public.user_profiles p ON p.id = f.following_id
    WHERE f.follower_id = target_id
      AND f.status = 'accepted'
      AND NOT public._is_user_socially_suspended(f.following_id)
      AND NOT EXISTS (
        SELECT 1
          FROM public.user_blocks b
         WHERE (b.blocker_id = _caller AND b.blocked_id = f.following_id)
            OR (b.blocker_id = f.following_id AND b.blocked_id = _caller)
      )
      AND (cursor_ts IS NULL OR f.created_at < cursor_ts)
    ORDER BY f.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$function$;

-- ---------------------------------------------------------------------------
-- get_notifications
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_notifications(lim integer DEFAULT 30, before_ts timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(id uuid, type text, actor_id uuid, actor_username text, actor_display_name text, actor_avatar_url text, reference_id text, message text, read boolean, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  RETURN QUERY
    SELECT
      n.id,
      n.type,
      n.actor_id,
      p.username     AS actor_username,
      p.display_name AS actor_display_name,
      p.avatar_url   AS actor_avatar_url,
      n.reference_id,
      n.message,
      n.read,
      n.created_at
    FROM notifications n
    LEFT JOIN user_profiles p ON p.id = n.actor_id
    WHERE n.user_id = _caller
      AND (before_ts IS NULL OR n.created_at < before_ts)
      -- Wave 2 (P2-S5): leave out blocked, blocking and suspended actors.
      AND (
        n.actor_id = _caller
        OR (
          NOT public._is_user_socially_suspended(n.actor_id)
          AND NOT EXISTS (
            SELECT 1
              FROM public.user_blocks b
             WHERE (b.blocker_id = _caller AND b.blocked_id = n.actor_id)
                OR (b.blocker_id = n.actor_id AND b.blocked_id = _caller)
          )
        )
      )
    ORDER BY n.created_at DESC
    LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$function$;

-- ---------------------------------------------------------------------------
-- compare_users, get_user_personal_records
-- ---------------------------------------------------------------------------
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
  v_year_start timestamptz := date_trunc('year', now());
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
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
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
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_target_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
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
  v_year_start timestamptz := date_trunc('year', now());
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
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = target_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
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

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- search_users
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.search_users(query text, lim integer DEFAULT 20)
 RETURNS TABLE(id uuid, username text, display_name text, avatar_url text, bio text, is_public boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _safe_lim INT := LEAST(GREATEST(lim, 1), 50);
  _q TEXT := trim(query);
  -- % and _ in the query are literal characters (wave 2, P2-S5).
  _pattern TEXT := replace(replace(replace(trim(query), '\', '\\'), '%', '\%'), '_', '\_');
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF _q IS NULL OR char_length(_q) < 2 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_url,
    CASE
      WHEN public._can_see_user(_caller, p.id) THEN p.bio
      ELSE NULL
    END AS bio,
    p.is_public
  FROM public.user_profiles p
  WHERE p.id != _caller
    AND p.username IS NOT NULL
    AND NOT public._is_user_socially_suspended(p.id)
    AND (
      p.username ILIKE '%' || _pattern || '%'
      OR p.display_name ILIKE '%' || _pattern || '%'
    )
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_blocks b
       WHERE (b.blocker_id = _caller AND b.blocked_id = p.id)
          OR (b.blocker_id = p.id AND b.blocked_id = _caller)
    )
  ORDER BY
    CASE
      WHEN lower(p.username) = lower(_q) THEN 0
      WHEN lower(p.username) LIKE lower(_pattern) || '%' THEN 1
      ELSE 2
    END,
    p.username
  LIMIT _safe_lim;
END;
$function$;

-- ---------------------------------------------------------------------------
-- C. delete_comment and post_comments_delete: author or post owner.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_comment(target_comment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.post_comments c
  WHERE c.id = target_comment_id
    AND auth.uid() IS NOT NULL
    AND (
      c.user_id = auth.uid()
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = c.post_id
           AND up.user_id = auth.uid()
      )
    );
END;
$function$;

DROP POLICY IF EXISTS post_comments_delete ON public.post_comments;
CREATE POLICY post_comments_delete
  ON public.post_comments
  FOR DELETE
  USING (
    auth.uid() IS NOT NULL
    AND (
      auth.uid() = user_id
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = post_comments.post_id
           AND up.user_id = auth.uid()
      )
    )
  );

COMMIT;

NOTIFY pgrst, 'reload schema';
