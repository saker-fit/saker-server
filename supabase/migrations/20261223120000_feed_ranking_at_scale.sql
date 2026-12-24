-- Forward only: keep the Community, Discover and Following feeds fast as Saker grows.
--
-- Load test of December 22, 2026 (docs/release/LOAD_TEST_2026-12-22.md): every
-- request for Community or Discover scored every public post of the last 14 days
-- and checked each one with a permission function. That took 2 to 4 seconds with
-- 1,000 people and 30 to 40 seconds with 10,000, past the app's 8 second limit.
--
-- Now a job ranks the posts anyone may see once a minute
-- (private.feed_ranking), and a request starts from that short list:
--   * plus posts made since the last run, so a new post still shows at once;
--   * plus, in Community, the caller's own posts and those of people they
--     follow, which get their bonus there;
--   * then checks permissions in rank order and stops when the page is full.
-- The list only says which posts to look at first. Every rule about who may see
-- a post (blocks, mutes, private accounts, suspensions, hidden and deleted
-- posts, visibility) is still checked live on each request, by the same functions.
-- If the job has not run, a request ranks the 14 days itself, as before.
--
-- The answer's columns, the score and the order are unchanged. Likes and
-- comments on older posts move them up or down within about a minute.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE INDEX idx_user_posts_live_user_created
  ON public.user_posts (user_id, created_at DESC, id DESC)
  WHERE deleted = false;

CREATE TABLE private.feed_ranking (
  post_id uuid PRIMARY KEY REFERENCES public.user_posts (id) ON DELETE CASCADE,
  points double precision NOT NULL
);
CREATE TABLE private.feed_ranking_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  refreshed_at timestamptz NOT NULL
);
ALTER TABLE private.feed_ranking ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.feed_ranking_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.feed_ranking, private.feed_ranking_state
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.feed_ranking IS
  'The best-ranked public posts of the last 14 days, rebuilt every minute. A starting list for the feeds, never a permission.';

-- Before age: one point, one per like, two per visible comment, half for a photo.
CREATE FUNCTION private.feed_post_points(
  p_post_id uuid, p_image_url text, p_image_urls text[]
)
RETURNS double precision
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT 1.0::double precision
       + (SELECT count(*) FROM public.post_likes pl WHERE pl.post_id = p_post_id)
       + 2 * (SELECT count(*)
                FROM public.post_comments pc
               WHERE pc.post_id = p_post_id
                 AND COALESCE(pc.moderation_hidden, false) = false)
       + CASE WHEN COALESCE(array_length(p_image_urls, 1), 0) > 0
                OR NULLIF(p_image_url, '') IS NOT NULL
              THEN 0.5 ELSE 0 END;
$function$;

CREATE FUNCTION private.feed_post_score(p_points double precision, p_created_at timestamptz)
RETURNS double precision
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT p_points / power(
    GREATEST(extract(epoch FROM (now() - p_created_at))::double precision / 3600, 0) + 2,
    1.5::double precision
  );
$function$;

CREATE FUNCTION private.refresh_feed_ranking(p_keep integer DEFAULT 3000)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  _kept integer;
BEGIN
  -- One run at a time; a second one has nothing to add.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('private.refresh_feed_ranking', 0)) THEN
    RETURN NULL;
  END IF;

  WITH likes AS (
    SELECT pl.post_id, count(*) AS n
      FROM public.post_likes pl
      JOIN public.user_posts up ON up.id = pl.post_id
     WHERE up.deleted = false AND up.created_at >= now() - interval '14 days'
     GROUP BY pl.post_id
  ),
  comments AS (
    SELECT pc.post_id, count(*) AS n
      FROM public.post_comments pc
      JOIN public.user_posts up ON up.id = pc.post_id
     WHERE up.deleted = false AND up.created_at >= now() - interval '14 days'
       AND COALESCE(pc.moderation_hidden, false) = false
     GROUP BY pc.post_id
  ),
  public_posts AS (
    SELECT up.id, up.created_at,
           1.0::double precision + COALESCE(likes.n, 0) + 2 * COALESCE(comments.n, 0)
             + CASE WHEN COALESCE(array_length(up.image_urls, 1), 0) > 0
                      OR NULLIF(up.image_url, '') IS NOT NULL
                    THEN 0.5 ELSE 0 END AS points
      FROM public.user_posts up
      JOIN public.user_profiles prof ON prof.id = up.user_id
      LEFT JOIN likes ON likes.post_id = up.id
      LEFT JOIN comments ON comments.post_id = up.id
     WHERE up.deleted = false
       AND COALESCE(up.moderation_hidden, false) = false
       AND up.created_at >= now() - interval '14 days'
       AND COALESCE(prof.is_public, false)
       AND COALESCE(up.visibility,
             CASE WHEN COALESCE(up.post_type, 'daily') = 'daily' THEN 'public'
                  ELSE COALESCE(prof.privacy_settings ->> 'show_workouts', 'followers')
             END) = 'public'
  ),
  best AS MATERIALIZED (
    SELECT p.id, p.points
      FROM public_posts p
     ORDER BY private.feed_post_score(p.points, p.created_at) DESC, p.created_at DESC, p.id DESC
     LIMIT GREATEST(p_keep, 0)
  ),
  dropped AS (
    DELETE FROM private.feed_ranking fr
     WHERE NOT EXISTS (SELECT 1 FROM best WHERE best.id = fr.post_id)
  ),
  written AS (
    INSERT INTO private.feed_ranking AS fr (post_id, points)
    SELECT best.id, best.points FROM best
    ON CONFLICT (post_id) DO UPDATE SET points = EXCLUDED.points
     WHERE fr.points IS DISTINCT FROM EXCLUDED.points
  )
  SELECT count(*) INTO _kept FROM best;

  INSERT INTO private.feed_ranking_state (singleton, refreshed_at)
  VALUES (true, now())
  ON CONFLICT (singleton) DO UPDATE SET refreshed_at = EXCLUDED.refreshed_at;
  RETURN _kept;
END;
$function$;

-- A Daily Baseline post with no words or photo is left out when it has nothing
-- the caller may see.
CREATE FUNCTION private.feed_daily_post_has_content(p_caller uuid, p_post_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(up.post_type, 'daily') <> 'daily'
      OR NULLIF(btrim(COALESCE(up.caption, '')), '') IS NOT NULL
      OR COALESCE(array_length(up.image_urls, 1), 0) > 0
      OR NULLIF(up.image_url, '') IS NOT NULL
      OR (EXISTS (SELECT 1
                    FROM (SELECT hs.sleep_seconds, hs.steps, hs.resting_hr
                            FROM public.health_daily_summaries hs
                           WHERE hs.user_id = up.user_id
                             AND hs.summary_date = up.post_date
                           LIMIT 1) AS day
                   WHERE COALESCE(day.sleep_seconds, 0) <> 0
                      OR COALESCE(day.steps, 0) <> 0
                      OR COALESCE(day.resting_hr, 0) <> 0)
          AND public._can_see_section(p_caller, up.user_id, 'show_sleep'))
      OR (COALESCE((SELECT us.daily_baseline_nutrition_enabled
                      FROM public.user_settings us
                     WHERE us.id = up.user_id), true)
          AND public._can_see_section(p_caller, up.user_id, 'show_nutrition')
          AND COALESCE((
                SELECT sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1))::int
                  FROM public.food_logs fl
                 WHERE fl.user_id = up.user_id
                   AND (fl.logged_at AT TIME ZONE COALESCE(NULLIF(prof.timezone, ''), 'UTC'))::date
                       = up.post_date), 0) <> 0)
    FROM public.user_posts up
    JOIN public.user_profiles prof ON prof.id = up.user_id
   WHERE up.id = p_post_id;
$function$;

-- One page of Discover (p_discover) or Community, best first.
CREATE FUNCTION private.feed_page(
  p_caller uuid, p_discover boolean, p_limit integer, p_offset integer
)
RETURNS TABLE (id uuid, own_visibility text, score double precision, created_at timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
#variable_conflict use_column
DECLARE
  _window timestamptz := now() - interval '14 days';
  _since timestamptz;
BEGIN
  -- Posts from here on are not in the list yet. Two minutes of overlap covers
  -- posts that were still being saved while the job ran.
  SELECT GREATEST(st.refreshed_at - interval '2 minutes', _window)
    INTO _since
    FROM private.feed_ranking_state st;
  _since := COALESCE(_since, _window);

  RETURN QUERY
  WITH followed AS MATERIALIZED (
    SELECT uf.following_id AS user_id, uf.status = 'accepted' AS accepted
      FROM public.user_follows uf
     WHERE uf.follower_id = p_caller
  ),
  pool AS (
    SELECT fr.post_id AS id, fr.points FROM private.feed_ranking fr
    UNION ALL
    SELECT up.id, NULL
      FROM public.user_posts up
     WHERE up.deleted = false
       AND up.created_at >= _since
       AND NOT EXISTS (SELECT 1 FROM private.feed_ranking fr WHERE fr.post_id = up.id)
    UNION ALL
    SELECT up.id, NULL
      FROM (SELECT f.user_id FROM followed f WHERE f.accepted AND f.user_id <> p_caller
            UNION ALL SELECT p_caller) AS mine
      JOIN public.user_posts up ON up.user_id = mine.user_id
     WHERE NOT p_discover
       AND up.deleted = false
       AND up.created_at >= _window
       AND up.created_at < _since
       AND NOT EXISTS (SELECT 1 FROM private.feed_ranking fr WHERE fr.post_id = up.id)
  ),
  ranked AS (
    SELECT up.id, up.user_id, up.created_at,
           CASE WHEN up.user_id = p_caller THEN COALESCE(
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
           ) END AS own_visibility,
           private.feed_post_score(
             COALESCE(pool.points, private.feed_post_points(up.id, up.image_url, up.image_urls))
               + CASE WHEN up.user_id <> p_caller
                       AND EXISTS (SELECT 1 FROM followed f
                                    WHERE f.accepted AND f.user_id = up.user_id)
                      THEN 3 ELSE 0 END,
             up.created_at
           ) AS score
      FROM pool
      JOIN public.user_posts up ON up.id = pool.id
      JOIN public.user_profiles prof ON prof.id = up.user_id
     WHERE up.deleted = false
       AND COALESCE(up.moderation_hidden, false) = false
       AND up.created_at >= _window
       AND CASE WHEN up.user_id = p_caller THEN NOT p_discover
                ELSE COALESCE(prof.is_public, false)
                 AND COALESCE(up.visibility,
                       CASE WHEN COALESCE(up.post_type, 'daily') = 'daily' THEN 'public'
                            ELSE COALESCE(prof.privacy_settings ->> 'show_workouts', 'followers')
                       END) = 'public'
           END
       -- Discover: nobody the caller follows or asked to follow.
       AND NOT (p_discover
                AND EXISTS (SELECT 1 FROM followed f WHERE f.user_id = up.user_id))
       AND (up.user_id = p_caller OR NOT EXISTS (
         SELECT 1 FROM public.user_blocks ub
          WHERE ub.blocker_id = p_caller AND ub.blocked_id = up.user_id))
       AND (up.user_id = p_caller OR NOT EXISTS (
         SELECT 1 FROM public.user_blocks ub
          WHERE ub.blocked_id = p_caller AND ub.blocker_id = up.user_id))
       -- b51: authors the caller muted (scope all), or their Daily Baseline
       -- posts (scope daily).
       AND (up.user_id = p_caller OR NOT EXISTS (
         SELECT 1 FROM public.user_mutes um
          WHERE um.muter_id = p_caller
            AND um.muted_id = up.user_id
            AND (um.scope = 'all'
                 OR (um.scope = 'daily' AND COALESCE(up.post_type, 'daily') = 'daily'))))
     ORDER BY score DESC, up.created_at DESC, up.id DESC
     -- OFFSET 0 keeps the checks below after the sort, so they run in rank
     -- order and stop with the page.
    OFFSET 0
  )
  SELECT r.id, r.own_visibility, r.score, r.created_at
    FROM ranked r
   WHERE (r.user_id = p_caller
          OR (NOT public._is_user_socially_suspended(r.user_id)
              AND public._can_view_post(p_caller, r.id)))
     AND private.feed_daily_post_has_content(p_caller, r.id)
   LIMIT p_limit
  OFFSET p_offset;
END;
$function$;

REVOKE ALL ON FUNCTION private.feed_post_points(uuid, text, text[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.feed_post_score(double precision, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.refresh_feed_ranking(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.feed_daily_post_has_content(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.feed_page(uuid, boolean, integer, integer) FROM PUBLIC, anon, authenticated, service_role;

-- From here: the current bodies, with only the choice of posts replaced.

CREATE OR REPLACE FUNCTION public._get_community_feed_v1(lim integer DEFAULT 20, page_offset integer DEFAULT 0)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb, visibility text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
  WITH rows AS (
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
            JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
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
    FROM private.feed_page(_caller, false, _lim, _offset) s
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
          JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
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
                FROM private.counted_exercise_sets es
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
  ORDER BY r.score DESC, r.sort_created_at DESC, r.post_id DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public._get_discover_feed_v1(lim integer DEFAULT 20, page_offset integer DEFAULT 0)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb, visibility text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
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
  WITH rows AS (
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
            JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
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
    FROM private.feed_page(_caller, true, _lim, _offset) s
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
          JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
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
                FROM private.counted_exercise_sets es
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
  ORDER BY r.score DESC, r.sort_created_at DESC, r.post_id DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public._get_social_feed_v122(lim integer DEFAULT 20, cursor_post_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[])
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  ),
  -- Newest first, then checked one at a time until the page is full. Checking
  -- every post the caller could ever scroll to took longer with each month of
  -- history.
  page AS (
    SELECT newest.id
      FROM (
        SELECT up.id
          FROM public.user_posts up
          JOIN visible_users vu ON vu.user_id = up.user_id
         WHERE up.deleted = false
           AND COALESCE(up.moderation_hidden, false) = false
           -- b51: hide authors the caller muted (scope all), or their Daily
           -- Baseline posts (scope daily). Applied before the cursor limit so
           -- pages stay full.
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
        OFFSET 0
      ) AS newest
     WHERE public._can_view_post(_caller, newest.id)
     LIMIT LEAST(GREATEST(lim, 1), 50)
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
          JOIN private.counted_exercise_sets es ON es.workout_exercise_id = we.id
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

  FROM page
  JOIN public.user_posts up ON up.id = page.id
  JOIN public.user_profiles prof ON prof.id = up.user_id
  ORDER BY up.created_at DESC, up.id DESC;
END;
$function$;

SELECT private.refresh_feed_ranking();
SELECT cron.schedule('saker-feed-ranking', '* * * * *',
  $job$SELECT private.refresh_feed_ranking()$job$);

NOTIFY pgrst, 'reload schema';
COMMIT;
