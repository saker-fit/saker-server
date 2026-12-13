-- Forward only: social feed mutes, post titles, calories burned and the
-- author's Daily Baseline nutrition switch.
--
-- Depends on 20261113100000_user_mutes.sql (user_mutes),
-- 20261113100100_user_posts_title.sql (user_posts.title) and
-- 20261113100200_daily_baseline_nutrition_toggle.sql
-- (user_settings.daily_baseline_nutrition_enabled).
--
-- Mutes. get_social_feed (Following) and get_community_feed (All) leave out
-- posts whose author the caller muted with scope 'all', and that author's
-- daily posts when the scope is 'daily'. The filter has to run before each
-- feed's LIMIT/OFFSET or cursor, otherwise a muted author would leave short
-- pages and the app (which stops paging on a short page, and pages the All
-- feed by the number of rows it already has) would end the feed early. So it
-- goes into the two internal bases, which are re-created below with their
-- current bodies verbatim plus that one predicate:
--   _get_social_feed_v122  (baseline get_social_feed, renamed in
--                           20260823184559_apply_v123_social_sport_cards.sql)
--   _get_community_feed_v1 (20261110120000_community_feed.sql, renamed in
--                           20261112190000_social_pr_badges.sql)
-- Their visibility, block, suspension, moderation, cursor and limit logic is
-- unchanged. get_user_feed (profile pages) and get_post_detail (direct
-- links) are NOT filtered: a muted person's profile still shows their posts.
--
-- New trailing columns, so older app builds keep parsing the rows:
--   title                 user_posts.title as stored (NULL = the app shows
--                         the post type's default title).
--   total_calories_burned health_daily_summaries.total_calories for the
--                         post's date, daily posts only, behind the same
--                         _can_see_section(caller, author, 'show_sleep') gate
--                         that already protects steps, sleep and RHR for
--                         that post. NULL otherwise (also when there is no
--                         summary row).
-- get_post_detail gains the keys `title` and `total_calories_burned`.
--
-- Author nutrition switch. For daily posts whose author turned
-- daily_baseline_nutrition_enabled off, the feed RPCs return NULL
-- total_calories (calories eaten) and get_post_detail returns
-- "nutrition": null. The show_nutrition audience check is unchanged. The
-- community base also counts such a post's calories as nothing to show, so
-- its empty-recap filter keeps hiding otherwise-empty daily posts.
--
-- The current public functions are renamed to internal bases and re-exposed
-- with the trailing columns, as in 20261112190000_social_pr_badges.sql:
--   get_social_feed    -> _get_social_feed_v126
--   get_community_feed -> _get_community_feed_v2
--   get_user_feed      -> _get_user_feed_v126
-- get_post_detail returns jsonb and is replaced in place.
BEGIN;

-- ---------------------------------------------------------------------------
-- Internal base: Following feed (body verbatim from the production baseline,
-- plus the mute predicate).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "public"."_get_social_feed_v122"("lim" integer DEFAULT 20, "cursor_post_id" "uuid" DEFAULT NULL::"uuid") RETURNS TABLE("author_id" "uuid", "author_username" "text", "author_display_name" "text", "author_avatar_url" "text", "post_id" "uuid", "post_date" "date", "post_type" "text", "caption" "text", "image_url" "text", "workout_name" "text", "exercise_count" integer, "total_volume_kg" double precision, "duration_seconds" integer, "activity_type_label" "text", "total_distance_m" double precision, "total_activity_seconds" integer, "avg_hr" integer, "total_calories" integer, "sleep_seconds" integer, "total_steps" integer, "resting_hr" integer, "like_count" integer, "liked_by_me" boolean, "comment_count" integer, "muscle_volumes" "jsonb", "hr_zone_data" "jsonb", "passport_payload" "jsonb", "image_urls" "text"[])
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _caller UUID := auth.uid();
  _cursor_ts TIMESTAMPTZ;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF cursor_post_id IS NOT NULL THEN
    SELECT up.created_at
      INTO _cursor_ts
      FROM public.user_posts up
     WHERE up.id = cursor_post_id;
  END IF;

  RETURN QUERY
  WITH visible_users AS (
    SELECT _caller AS user_id
    UNION
    SELECT uf.following_id AS user_id
      FROM public.user_follows uf
     WHERE uf.follower_id = _caller
       AND uf.status = 'accepted'
       AND NOT public._is_user_socially_suspended(uf.following_id)
  )
  SELECT
    up.user_id AS author_id,
    prof.username AS author_username,
    prof.display_name AS author_display_name,
    prof.avatar_url AS author_avatar_url,
    up.id AS post_id,
    up.post_date AS post_date,
    up.post_type AS post_type,
    up.caption AS caption,
    up.image_url AS image_url,

    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.name FROM public.workouts w WHERE w.id = up.workout_id)
    END AS workout_name,
    CASE WHEN up.post_type = 'workout' THEN
      (
        SELECT count(*)::INT
          FROM public.workout_exercises we
         WHERE we.workout_id = up.workout_id
      )
    END AS exercise_count,
    CASE WHEN up.post_type = 'workout' THEN
      COALESCE((
        SELECT sum(
          COALESCE((to_jsonb(es)->>'weight_kg')::double precision, 0)
          * COALESCE(es.reps, 0)
        )
          FROM public.workout_exercises we
          JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
         WHERE we.workout_id = up.workout_id
      ), 0)::double precision
    END AS total_volume_kg,
    CASE WHEN up.post_type = 'workout' THEN
      (SELECT w.duration_seconds FROM public.workouts w WHERE w.id = up.workout_id)
    END AS duration_seconds,

    CASE WHEN up.post_type = 'activity' THEN
      (SELECT ha.activity_type FROM public.health_activities ha WHERE ha.id = up.activity_id)
    END AS activity_type_label,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.distance_m FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::double precision
    END AS total_distance_m,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.duration_seconds FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS total_activity_seconds,
    CASE WHEN up.post_type = 'activity' THEN
      COALESCE((SELECT ha.avg_hr FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
    END AS avg_hr,

    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_nutrition') THEN
      COALESCE((
        SELECT sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))::INT
          FROM public.food_logs fl
         WHERE fl.user_id = up.user_id
           AND (fl.logged_at AT TIME ZONE COALESCE(NULLIF(prof.timezone, ''), 'UTC'))::date = up.post_date
      ), 0)
    ELSE 0
    END AS total_calories,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.sleep_seconds
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS sleep_seconds,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.steps
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS total_steps,
    CASE WHEN up.post_type = 'daily' AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
      COALESCE((
        SELECT hs.resting_hr
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = up.user_id
           AND hs.summary_date = up.post_date
         LIMIT 1
      ), 0)
    ELSE 0
    END AS resting_hr,

    COALESCE((
      SELECT count(*)::INT
        FROM public.post_likes pl
       WHERE pl.post_id = up.id
    ), 0) AS like_count,
    EXISTS (
      SELECT 1
        FROM public.post_likes pl2
       WHERE pl2.post_id = up.id
         AND pl2.user_id = _caller
    ) AS liked_by_me,
    COALESCE((
      SELECT count(*)::INT
        FROM public.post_comments pc
       WHERE pc.post_id = up.id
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
         )
    ), 0) AS comment_count,

    up.muscle_volumes AS muscle_volumes,
    up.hr_zone_data AS hr_zone_data,
    NULLIF(up.passport_payload, '{}'::jsonb) AS passport_payload,
    up.image_urls AS image_urls

  FROM public.user_posts up
  JOIN visible_users vu ON vu.user_id = up.user_id
  JOIN public.user_profiles prof ON prof.id = up.user_id
  WHERE up.deleted = false
    AND COALESCE(up.moderation_hidden, false) = false
    AND public._can_view_post(_caller, up.id)
    -- b51: hide authors the caller muted (scope all), or their Daily
    -- Baseline posts (scope daily). Applied before the cursor limit so pages
    -- stay full.
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_mutes um
       WHERE um.muter_id = _caller
         AND um.muted_id = up.user_id
         AND (
           um.scope = 'all'
           OR (um.scope = 'daily' AND COALESCE(up.post_type, 'daily') = 'daily')
         )
    )
    AND (
      _cursor_ts IS NULL
      OR up.created_at < _cursor_ts
      OR (up.created_at = _cursor_ts AND up.id < cursor_post_id)
    )
  ORDER BY up.created_at DESC, up.id DESC
  LIMIT LEAST(GREATEST(lim, 1), 50);
END;
$$;



REVOKE ALL ON FUNCTION public._get_social_feed_v122(INT, UUID)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Internal base: All feed (body verbatim from 20261110120000, plus the mute
-- predicate and the author nutrition switch in the calories column).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._get_community_feed_v1(
  lim INT DEFAULT 20,
  page_offset INT DEFAULT 0
)
RETURNS TABLE (
  author_id UUID,
  author_username TEXT,
  author_display_name TEXT,
  author_avatar_url TEXT,
  post_id UUID,
  post_date DATE,
  post_type TEXT,
  caption TEXT,
  image_url TEXT,
  workout_name TEXT,
  exercise_count INT,
  total_volume_kg DOUBLE PRECISION,
  duration_seconds INT,
  activity_type_label TEXT,
  total_distance_m DOUBLE PRECISION,
  total_activity_seconds INT,
  avg_hr INT,
  total_calories INT,
  sleep_seconds INT,
  total_steps INT,
  resting_hr INT,
  like_count INT,
  liked_by_me BOOLEAN,
  comment_count INT,
  muscle_volumes JSONB,
  hr_zone_data JSONB,
  passport_payload JSONB,
  image_urls TEXT[],
  total_set_count INT,
  workout_exercise_previews JSONB,
  activity_name TEXT,
  activity_source TEXT,
  max_hr INT,
  activity_calories INT,
  running_best_effort JSONB,
  visibility TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _lim INT := LEAST(GREATEST(COALESCE(lim, 20), 1), 50);
  _offset INT := LEAST(GREATEST(COALESCE(page_offset, 0), 0), 500);
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT
      up.id,
      up.user_id,
      up.created_at,
      CASE
        WHEN up.user_id = _caller THEN COALESCE(
          up.visibility,
          CASE
            WHEN COALESCE(up.post_type, 'daily') = 'daily' THEN 'public'
            ELSE CASE COALESCE(prof.privacy_settings ->> 'show_workouts', 'followers')
              WHEN 'public' THEN 'public'
              WHEN 'nobody' THEN 'nobody'
              WHEN 'private' THEN 'nobody'
              ELSE 'followers'
            END
          END
        )
      END AS own_visibility,
      EXISTS (
        SELECT 1
          FROM public.user_follows uf
         WHERE uf.follower_id = _caller
           AND uf.following_id = up.user_id
           AND uf.status = 'accepted'
      ) AS followed
    FROM public.user_posts up
    JOIN public.user_profiles prof ON prof.id = up.user_id
    WHERE up.deleted = false
      AND COALESCE(up.moderation_hidden, false) = false
      AND up.created_at >= now() - interval '14 days'
      AND (
        up.user_id = _caller
        OR (
          COALESCE(prof.is_public, false)
          AND NOT public._is_user_socially_suspended(up.user_id)
          AND NOT EXISTS (
            SELECT 1
              FROM public.user_blocks ub
             WHERE (ub.blocker_id = _caller AND ub.blocked_id = up.user_id)
                OR (ub.blocker_id = up.user_id AND ub.blocked_id = _caller)
          )
          AND COALESCE(
            up.visibility,
            CASE
              WHEN COALESCE(up.post_type, 'daily') = 'daily' THEN 'public'
              ELSE COALESCE(prof.privacy_settings ->> 'show_workouts', 'followers')
            END
          ) = 'public'
          AND public._can_view_post(_caller, up.id)
          -- b51: hide authors the caller muted (scope all), or their Daily
          -- Baseline posts (scope daily), before ranking and paging.
          AND NOT EXISTS (
            SELECT 1
              FROM public.user_mutes um
             WHERE um.muter_id = _caller
               AND um.muted_id = up.user_id
               AND (
                 um.scope = 'all'
                 OR (um.scope = 'daily'
                     AND COALESCE(up.post_type, 'daily') = 'daily')
               )
          )
        )
      )
  ),
  scored AS (
    SELECT
      c.*,
      (
        1.0
        + COALESCE((
            SELECT count(*)
              FROM public.post_likes pl
             WHERE pl.post_id = c.id
          ), 0)
        + 2.0 * COALESCE((
            SELECT count(*)
              FROM public.post_comments pc
             WHERE pc.post_id = c.id
               AND COALESCE(pc.moderation_hidden, false) = false
          ), 0)
        + CASE WHEN c.followed AND c.user_id <> _caller THEN 3.0 ELSE 0 END
        + CASE
            WHEN COALESCE(array_length(p.image_urls, 1), 0) > 0
              OR NULLIF(p.image_url, '') IS NOT NULL
            THEN 0.5
            ELSE 0
          END
      ) / power(
        GREATEST(extract(epoch FROM (now() - c.created_at)) / 3600.0, 0) + 2.0,
        1.5
      ) AS score
    FROM candidates c
    JOIN public.user_posts p ON p.id = c.id
    ORDER BY score DESC, c.created_at DESC
    LIMIT 600
  ),
  rows AS (
    SELECT
      s.score,
      s.created_at AS sort_created_at,
      s.own_visibility,
      up.user_id AS author_id,
      prof.username AS author_username,
      prof.display_name AS author_display_name,
      prof.avatar_url AS author_avatar_url,
      up.id AS post_id,
      up.post_date,
      up.post_type,
      up.caption,
      up.image_url,
      up.workout_id,
      up.activity_id,
      CASE WHEN up.post_type = 'workout' THEN
        (SELECT w.name FROM public.workouts w WHERE w.id = up.workout_id)
      END AS workout_name,
      CASE WHEN up.post_type = 'workout' THEN
        (
          SELECT count(*)::INT
            FROM public.workout_exercises we
           WHERE we.workout_id = up.workout_id
        )
      END AS exercise_count,
      CASE WHEN up.post_type = 'workout' THEN
        COALESCE((
          SELECT sum(
            COALESCE((to_jsonb(es) ->> 'weight_kg')::double precision, 0)
            * COALESCE(es.reps, 0)
          )
            FROM public.workout_exercises we
            JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
           WHERE we.workout_id = up.workout_id
        ), 0)::double precision
      END AS total_volume_kg,
      CASE WHEN up.post_type = 'workout' THEN
        (SELECT w.duration_seconds FROM public.workouts w WHERE w.id = up.workout_id)
      END AS duration_seconds,
      CASE WHEN up.post_type = 'activity' THEN
        (SELECT ha.activity_type FROM public.health_activities ha WHERE ha.id = up.activity_id)
      END AS activity_type_label,
      CASE WHEN up.post_type = 'activity' THEN
        COALESCE((SELECT ha.distance_m FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::double precision
      END AS total_distance_m,
      CASE WHEN up.post_type = 'activity' THEN
        COALESCE((SELECT ha.duration_seconds FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
      END AS total_activity_seconds,
      CASE WHEN up.post_type = 'activity' THEN
        COALESCE((SELECT ha.avg_hr FROM public.health_activities ha WHERE ha.id = up.activity_id), 0)::INT
      END AS avg_hr,
      CASE WHEN up.post_type = 'daily'
            AND public._can_see_section(_caller, up.user_id, 'show_nutrition')
            -- b51: the author's Daily Baseline nutrition switch; off counts as
            -- nothing to show, so the empty-recap filter below still applies.
            AND COALESCE((
              SELECT us.daily_baseline_nutrition_enabled
                FROM public.user_settings us
               WHERE us.id = up.user_id
            ), true) THEN
        COALESCE((
          SELECT sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))::INT
            FROM public.food_logs fl
           WHERE fl.user_id = up.user_id
             AND (fl.logged_at AT TIME ZONE COALESCE(NULLIF(prof.timezone, ''), 'UTC'))::date = up.post_date
        ), 0)
      ELSE 0
      END AS total_calories,
      CASE WHEN up.post_type = 'daily'
            AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
        COALESCE((
          SELECT hs.sleep_seconds
            FROM public.health_daily_summaries hs
           WHERE hs.user_id = up.user_id
             AND hs.summary_date = up.post_date
           LIMIT 1
        ), 0)
      ELSE 0
      END AS sleep_seconds,
      CASE WHEN up.post_type = 'daily'
            AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
        COALESCE((
          SELECT hs.steps
            FROM public.health_daily_summaries hs
           WHERE hs.user_id = up.user_id
             AND hs.summary_date = up.post_date
           LIMIT 1
        ), 0)
      ELSE 0
      END AS total_steps,
      CASE WHEN up.post_type = 'daily'
            AND public._can_see_section(_caller, up.user_id, 'show_sleep') THEN
        COALESCE((
          SELECT hs.resting_hr
            FROM public.health_daily_summaries hs
           WHERE hs.user_id = up.user_id
             AND hs.summary_date = up.post_date
           LIMIT 1
        ), 0)
      ELSE 0
      END AS resting_hr,
      COALESCE((
        SELECT count(*)::INT
          FROM public.post_likes pl
         WHERE pl.post_id = up.id
      ), 0) AS like_count,
      EXISTS (
        SELECT 1
          FROM public.post_likes pl2
         WHERE pl2.post_id = up.id
           AND pl2.user_id = _caller
      ) AS liked_by_me,
      COALESCE((
        SELECT count(*)::INT
          FROM public.post_comments pc
         WHERE pc.post_id = up.id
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
           )
      ), 0) AS comment_count,
      up.muscle_volumes,
      up.hr_zone_data,
      NULLIF(up.passport_payload, '{}'::jsonb) AS passport_payload,
      up.image_urls
    FROM scored s
    JOIN public.user_posts up ON up.id = s.id
    JOIN public.user_profiles prof ON prof.id = up.user_id
  )
  SELECT
    r.author_id,
    r.author_username,
    r.author_display_name,
    r.author_avatar_url,
    r.post_id,
    r.post_date,
    r.post_type,
    r.caption,
    r.image_url,
    r.workout_name,
    r.exercise_count,
    r.total_volume_kg,
    r.duration_seconds,
    r.activity_type_label,
    r.total_distance_m,
    r.total_activity_seconds,
    r.avg_hr,
    r.total_calories,
    r.sleep_seconds,
    r.total_steps,
    r.resting_hr,
    r.like_count,
    r.liked_by_me,
    r.comment_count,
    r.muscle_volumes,
    r.hr_zone_data,
    r.passport_payload,
    r.image_urls,
    CASE WHEN r.post_type = 'workout' THEN workout_meta.total_set_count END,
    CASE WHEN r.post_type = 'workout' THEN
      COALESCE(workout_meta.exercise_previews, '[]'::jsonb)
    END,
    CASE WHEN r.post_type = 'activity' THEN activity_meta.name END,
    CASE WHEN r.post_type = 'activity' THEN activity_meta.source END,
    CASE WHEN r.post_type = 'activity' THEN activity_meta.max_hr END,
    CASE WHEN r.post_type = 'activity' THEN activity_meta.calories END,
    CASE WHEN r.post_type = 'activity' THEN
      public._running_best_effort(r.author_id, r.activity_id)
    END,
    r.own_visibility
  FROM rows r
  LEFT JOIN LATERAL (
    SELECT
      (
        SELECT count(es.id)::INT
          FROM public.workout_exercises we
          JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
         WHERE we.workout_id = r.workout_id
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
                FROM public.exercise_sets es
               WHERE es.workout_exercise_id = we.id
            ) AS set_count
          FROM public.workout_exercises we
          LEFT JOIN public.exercises e ON e.id = we.exercise_id
          LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
          WHERE we.workout_id = r.workout_id
          ORDER BY we.order_index, we.id
          LIMIT 3
        ) preview
      ) AS exercise_previews
  ) workout_meta ON r.post_type = 'workout'
  LEFT JOIN public.health_activities activity_meta
    ON r.post_type = 'activity'
   AND activity_meta.id = r.activity_id
  WHERE NOT (
    r.post_type = 'daily'
    AND COALESCE(r.sleep_seconds, 0) = 0
    AND COALESCE(r.total_steps, 0) = 0
    AND COALESCE(r.resting_hr, 0) = 0
    AND COALESCE(r.total_calories, 0) = 0
    AND NULLIF(btrim(COALESCE(r.caption, '')), '') IS NULL
    AND COALESCE(array_length(r.image_urls, 1), 0) = 0
    AND NULLIF(r.image_url, '') IS NULL
  )
  ORDER BY r.score DESC, r.sort_created_at DESC, r.post_id DESC
  LIMIT _lim
  OFFSET _offset;
END;
$function$;


REVOKE ALL ON FUNCTION public._get_community_feed_v1(INT, INT)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_social_feed
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_social_feed(INT, UUID)
  RENAME TO _get_social_feed_v126;

REVOKE ALL ON FUNCTION public._get_social_feed_v126(INT, UUID)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_social_feed(
  lim INT DEFAULT 20,
  cursor_post_id UUID DEFAULT NULL
)
RETURNS TABLE (
  author_id UUID,
  author_username TEXT,
  author_display_name TEXT,
  author_avatar_url TEXT,
  post_id UUID,
  post_date DATE,
  post_type TEXT,
  caption TEXT,
  image_url TEXT,
  workout_name TEXT,
  exercise_count INT,
  total_volume_kg DOUBLE PRECISION,
  duration_seconds INT,
  activity_type_label TEXT,
  total_distance_m DOUBLE PRECISION,
  total_activity_seconds INT,
  avg_hr INT,
  total_calories INT,
  sleep_seconds INT,
  total_steps INT,
  resting_hr INT,
  like_count INT,
  liked_by_me BOOLEAN,
  comment_count INT,
  muscle_volumes JSONB,
  hr_zone_data JSONB,
  passport_payload JSONB,
  image_urls TEXT[],
  total_set_count INT,
  workout_exercise_previews JSONB,
  activity_name TEXT,
  activity_source TEXT,
  max_hr INT,
  activity_calories INT,
  running_best_effort JSONB,
  pr_badges JSONB,
  title TEXT,
  total_calories_burned INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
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
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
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
    feed.total_set_count,
    feed.workout_exercise_previews,
    feed.activity_name,
    feed.activity_source,
    feed.max_hr,
    feed.activity_calories,
    feed.running_best_effort,
    feed.pr_badges,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), feed.author_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = feed.author_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_social_feed_v126(lim, cursor_post_id)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_social_feed(INT, UUID) IS
  'Visible Following feed (muted authors left out) with sport card metadata, PR badges, post title and calories burned.';

REVOKE ALL ON FUNCTION public.get_social_feed(INT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_social_feed(INT, UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- get_community_feed
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_community_feed(INT, INT)
  RENAME TO _get_community_feed_v2;

REVOKE ALL ON FUNCTION public._get_community_feed_v2(INT, INT)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_community_feed(
  lim INT DEFAULT 20,
  page_offset INT DEFAULT 0
)
RETURNS TABLE (
  author_id UUID,
  author_username TEXT,
  author_display_name TEXT,
  author_avatar_url TEXT,
  post_id UUID,
  post_date DATE,
  post_type TEXT,
  caption TEXT,
  image_url TEXT,
  workout_name TEXT,
  exercise_count INT,
  total_volume_kg DOUBLE PRECISION,
  duration_seconds INT,
  activity_type_label TEXT,
  total_distance_m DOUBLE PRECISION,
  total_activity_seconds INT,
  avg_hr INT,
  total_calories INT,
  sleep_seconds INT,
  total_steps INT,
  resting_hr INT,
  like_count INT,
  liked_by_me BOOLEAN,
  comment_count INT,
  muscle_volumes JSONB,
  hr_zone_data JSONB,
  passport_payload JSONB,
  image_urls TEXT[],
  total_set_count INT,
  workout_exercise_previews JSONB,
  activity_name TEXT,
  activity_source TEXT,
  max_hr INT,
  activity_calories INT,
  running_best_effort JSONB,
  visibility TEXT,
  pr_badges JSONB,
  title TEXT,
  total_calories_burned INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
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
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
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
    feed.total_set_count,
    feed.workout_exercise_previews,
    feed.activity_name,
    feed.activity_source,
    feed.max_hr,
    feed.activity_calories,
    feed.running_best_effort,
    feed.visibility,
    feed.pr_badges,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), feed.author_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = feed.author_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_community_feed_v2(lim, page_offset)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_community_feed(INT, INT) IS
  'Ranked community feed: public posts from public profiles in the last 14 days plus the caller''s own posts (with their effective visibility), muted authors left out, with PR badges, post title and calories burned.';

REVOKE ALL ON FUNCTION public.get_community_feed(INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_community_feed(INT, INT) TO authenticated;

-- ---------------------------------------------------------------------------
-- get_user_feed (profile activity pages): not mute-filtered.
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_user_feed(UUID, INT, UUID)
  RENAME TO _get_user_feed_v126;

REVOKE ALL ON FUNCTION public._get_user_feed_v126(UUID, INT, UUID)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_user_feed(
  target_user_id UUID,
  lim INT DEFAULT 20,
  cursor_post_id UUID DEFAULT NULL
)
RETURNS TABLE (
  post_id UUID,
  post_date DATE,
  post_type TEXT,
  caption TEXT,
  image_url TEXT,
  workout_name TEXT,
  exercise_count INT,
  total_volume_kg DOUBLE PRECISION,
  duration_seconds INT,
  activity_type_label TEXT,
  total_distance_m DOUBLE PRECISION,
  total_activity_seconds INT,
  avg_hr INT,
  total_calories INT,
  sleep_seconds INT,
  total_steps INT,
  resting_hr INT,
  like_count INT,
  liked_by_me BOOLEAN,
  comment_count INT,
  muscle_volumes JSONB,
  hr_zone_data JSONB,
  passport_payload JSONB,
  image_urls TEXT[],
  pr_badges JSONB,
  title TEXT,
  total_calories_burned INT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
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
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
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
    feed.pr_badges,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), post.user_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = post.user_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_user_feed_v126(target_user_id, lim, cursor_post_id)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = post.user_id
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_user_feed(UUID, INT, UUID) IS
  'One athlete''s visible posts for their activity page (never mute-filtered), with PR badges, post title and calories burned.';

REVOKE ALL ON FUNCTION public.get_user_feed(UUID, INT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_feed(UUID, INT, UUID)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- get_post_detail: same body as 20261112190000 plus `title`,
-- `total_calories_burned` and the author nutrition switch, all applied only
-- after the base implementation has applied its visibility checks. Not
-- mute-filtered.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_post_detail(target_post_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _result JSONB;
  _activity_id BIGINT;
  _author_id UUID;
  _post_date DATE;
  _post_type TEXT;
  _title TEXT;
  _nutrition_enabled BOOLEAN := true;
  _calories_burned INT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  _result := public._get_post_detail_v122(target_post_id);
  IF _result IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT up.activity_id, up.user_id, up.post_date, up.post_type, up.title
    INTO _activity_id, _author_id, _post_date, _post_type, _title
    FROM public.user_posts up
   WHERE up.id = target_post_id;

  IF _result->>'post_type' = 'activity' THEN
    _result := _result || jsonb_build_object(
      'running_best_effort',
      public._running_best_effort(
        (_result->>'author_id')::UUID,
        _activity_id
      )
    );
  END IF;

  _result := _result || jsonb_build_object(
    'pr_badges',
    private.post_pr_badges(
      target_post_id,
      NULLIF(_result->'health'->>'sleep_seconds', '')::INT,
      NULLIF(_result->'health'->>'steps', '')::INT,
      NULLIF(_result->'health'->>'resting_hr', '')::INT
    )
  );

  IF _post_type = 'daily' THEN
    SELECT us.daily_baseline_nutrition_enabled
      INTO _nutrition_enabled
      FROM public.user_settings us
     WHERE us.id = _author_id;

    IF NOT COALESCE(_nutrition_enabled, true) THEN
      _result := _result || jsonb_build_object('nutrition', NULL::JSONB);
    END IF;

    IF public._can_see_section(auth.uid(), _author_id, 'show_sleep') THEN
      SELECT hs.total_calories
        INTO _calories_burned
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _author_id
         AND hs.summary_date = _post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := _result || jsonb_build_object(
    'title', _title,
    'total_calories_burned', _calories_burned
  );

  RETURN _result;
END;
$$;

COMMENT ON FUNCTION public.get_post_detail(UUID) IS
  'Visible post detail enriched with an optional running effort, PR badges, post title and calories burned; no nutrition when the author turned Daily Baseline nutrition off.';

REVOKE ALL ON FUNCTION public.get_post_detail(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_post_detail(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
