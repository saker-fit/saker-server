-- Forward only: community ("All") feed for the Social tab.
--
-- public.get_community_feed(lim, page_offset) returns posts from the last
-- 14 days that are visible to everyone, plus the caller's own posts of any
-- visibility, ranked by a "hot" score. Rows have exactly the columns of
-- public.get_social_feed (20260823184559_apply_v123_social_sport_cards.sql)
-- plus one trailing column, visibility, so existing clients parse them
-- unchanged.
--
-- Who appears (other than the caller):
--   * post not deleted, not moderation-hidden, created in the last 14 days;
--   * author not socially suspended, no block in either direction;
--   * author profile is public (user_profiles.is_public);
--   * effective visibility is 'public': the post's own visibility, or when it
--     is NULL, 'public' for daily posts and the author's
--     privacy_settings.show_workouts for the rest (as in _can_view_post);
--   * and public._can_view_post agrees (defence in depth).
-- Daily posts with nothing to show (no visible sleep/steps/RHR/calories, no
-- caption, no images) are left out so empty recaps do not flood the feed.
--
-- Ranking: (1 + likes + 2*comments + 3*[caller follows author]
--           + 0.5*[has images]) / (age_hours + 2)^1.5.
-- Offset paging (at most 500 deep); the order is stable within a request.
--
-- visibility is the effective visibility for the caller's own posts
-- ('public', 'followers' or 'nobody') so the app can mark private ones; it is
-- NULL for everyone else's posts.
BEGIN;

CREATE INDEX IF NOT EXISTS idx_user_posts_live_created_at
  ON public.user_posts (created_at DESC)
  WHERE deleted = false;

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
            AND public._can_see_section(_caller, up.user_id, 'show_nutrition') THEN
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

COMMENT ON FUNCTION public.get_community_feed(INT, INT) IS
  'Ranked community feed: public posts from public profiles in the last 14 days plus the caller''s own posts (with their effective visibility).';

REVOKE ALL ON FUNCTION public.get_community_feed(INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_community_feed(INT, INT) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
