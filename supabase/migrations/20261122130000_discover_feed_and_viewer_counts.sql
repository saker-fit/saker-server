-- Forward only: the Social tab's Discover feed, and follow counts that match the follow lists.
--
-- 1. Discover (social wave 8). The app's Social tab becomes Following | Discover. Following is
--    get_social_feed (you + accepted follows), unchanged. Discover is a new RPC:
--      public.get_discover_feed(lim, page_offset)
--    It ranks the same candidates as get_community_feed (20261113100300) with these changes:
--      * the caller's own posts are left out;
--      * posts by anyone the caller has a user_follows row to (accepted OR pending) are left out;
--      * the "+3 for people you follow" score term is gone (nobody left in the set is followed);
--      * `visibility` is always NULL (it only ever described the caller's own posts).
--    Everything else is the community base verbatim: public profiles only, public posts only
--    (explicit visibility or the author's show_workouts default), _can_view_post, social
--    suspension, blocks in either direction, mutes (scope all, and daily for Daily Baseline
--    posts) applied before ranking and paging, moderation, the 14-day window, the 600-candidate
--    scoring cap, lim 1..50, page_offset 0..500, and the empty Daily Baseline filter.
--    The row shape is exactly get_community_feed's (pr_badges, title, total_calories_burned and
--    the author's Daily Baseline nutrition switch included), so the app parses both alike.
--      * public._get_discover_feed_v1: internal base, SECURITY DEFINER, search_path '', EXECUTE
--        revoked from PUBLIC, anon and authenticated (only get_discover_feed calls it).
--      * public.get_discover_feed: SECURITY DEFINER, search_path '', every name qualified,
--        EXECUTE for authenticated only. Signed-out callers get 42501 from the base.
--    Older app builds never call it. App builds with Discover call it and, when the server does
--    not have it yet (PGRST202), fall back to get_community_feed filtered on the device.
--
-- 2. Follow counts agree with the follow lists. get_followers / get_following
--    (20261114130100_social_block_filters.sql) leave out every listed account that has a block
--    in either direction with the CALLER, but get_user_profile and get_follow_counts counted
--    every accepted follow whose other side is not suspended. So X's profile could say
--    "1 Following" while X's Following list showed nobody to you (you and the one person X
--    follows have blocked each other). Both functions are re-created from their latest
--    definitions (production baseline) with one predicate added to each count: the counted
--    account has no block either way with the caller. Suspension filtering, the blocked /
--    suspended target -> NULL rules, follow_status, bio, privacy_settings and passport fields
--    are unchanged. Private profiles keep showing their counts; the app shows "This account is
--    private" over the list, as get_followers / get_following return no rows to non-followers.
--    Both move from search_path 'public' to '' (every name in the bodies is already qualified).
--    CREATE OR REPLACE keeps the owner, signature, return type and ACL.
--
-- Indexes: no new index. The added predicates use uf_unique (follower_id, following_id),
-- ub_unique (blocker_id, blocked_id), idx_blocks_blocked, and the candidate scan uses
-- idx_user_posts_live_created_at, as get_community_feed does.
--
-- Backward compatible: no table, column or policy changes; get_user_profile and
-- get_follow_counts keep their signatures and JSON keys; nothing existing is dropped.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1a. Internal base: the community base with the Discover candidate rules.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._get_discover_feed_v1(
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
      -- Discover never returns the caller's own posts, so there is no own
      -- visibility to report (the column stays for the shared row shape).
      NULL::text AS own_visibility
    FROM public.user_posts up
    JOIN public.user_profiles prof ON prof.id = up.user_id
    WHERE up.deleted = false
      AND COALESCE(up.moderation_hidden, false) = false
      AND up.created_at >= now() - interval '14 days'
      -- Discover: not the caller, and nobody the caller follows or asked to
      -- follow (accepted or pending).
      AND up.user_id <> _caller
      AND NOT EXISTS (
        SELECT 1
          FROM public.user_follows uf
         WHERE uf.follower_id = _caller
           AND uf.following_id = up.user_id
      )
      AND COALESCE(prof.is_public, false)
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

COMMENT ON FUNCTION public._get_discover_feed_v1(INT, INT) IS
  'Internal base for get_discover_feed: ranked public posts from public profiles the caller does not follow or have a pending request to (and not the caller), last 14 days, blocks, mutes, suspensions and moderation applied before paging.';

REVOKE ALL ON FUNCTION public._get_discover_feed_v1(INT, INT)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1b. Public Discover feed: the get_community_feed row shape.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.get_discover_feed(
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
STABLE
SECURITY DEFINER
SET search_path = ''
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
    private.post_pr_badges(
      feed.post_id, feed.sleep_seconds, feed.total_steps, feed.resting_hr
    ),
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
  FROM public._get_discover_feed_v1(lim, page_offset)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_discover_feed(INT, INT) IS
  'Discover feed for the Social tab: ranked public posts from public profiles in the last 14 days by people the caller does not follow and has no pending request to (never the caller), with blocks, mutes, suspensions and moderation applied, PR badges, post title and calories burned. Same row shape as get_community_feed.';

REVOKE ALL ON FUNCTION public.get_discover_feed(INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_discover_feed(INT, INT) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2a. get_user_profile: counts leave out accounts blocked either way with the
--     caller, as get_followers / get_following do.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_profile(target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _caller            UUID := auth.uid();
  _profile           RECORD;
  _follow_status     TEXT := 'none';
  _is_following      BOOLEAN := false;
  _is_follower       BOOLEAN := false;
  _follower_count    BIGINT;
  _following_count   BIGINT;
  _can_view_hardware BOOLEAN := false;
  _pinned_hardware   UUID[] := '{}'::uuid[];
  _result            JSONB;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = target_id)
       OR (blocker_id = target_id AND blocked_id = _caller)
  ) THEN
    RETURN NULL;
  END IF;

  IF _caller <> target_id AND public._is_user_socially_suspended(target_id) THEN
    RETURN NULL;
  END IF;

  SELECT *
    INTO _profile
    FROM public.user_profiles
   WHERE id = target_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = target_id
       AND status = 'accepted'
  ) INTO _is_following;

  SELECT EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = target_id
       AND following_id = _caller
       AND status = 'accepted'
  ) INTO _is_follower;

  IF NOT _is_following AND EXISTS (
    SELECT 1 FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = target_id
       AND status = 'pending'
  ) THEN
    _follow_status := 'pending';
  ELSIF _is_following AND _is_follower THEN
    _follow_status := 'mutual';
  ELSIF _is_following THEN
    _follow_status := 'following';
  ELSE
    _follow_status := 'none';
  END IF;

  SELECT count(*)
    INTO _follower_count
    FROM public.user_follows uf
   WHERE uf.following_id = target_id
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.follower_id)
     -- Social wave 8: the block rule get_followers applies to its rows.
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.follower_id)
           OR (b.blocker_id = uf.follower_id AND b.blocked_id = _caller)
     );

  SELECT count(*)
    INTO _following_count
    FROM public.user_follows uf
   WHERE uf.follower_id = target_id
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.following_id)
     -- Social wave 8: the block rule get_following applies to its rows.
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.following_id)
           OR (b.blocker_id = uf.following_id AND b.blocked_id = _caller)
     );

  _can_view_hardware := public._can_see_section(
    _caller,
    target_id,
    'show_hardware'
  );

  IF _can_view_hardware THEN
    SELECT COALESCE(array_agg(uep.id ORDER BY uep.pin_order), '{}'::uuid[])
      INTO _pinned_hardware
      FROM public.user_event_participations uep
     WHERE uep.user_id = target_id
       AND uep.is_pinned_highlight = true;
  END IF;

  _result := jsonb_build_object(
    'id', _profile.id,
    'username', _profile.username,
    'display_name', _profile.display_name,
    'avatar_url', _profile.avatar_url,
    'is_public', _profile.is_public,
    'follow_status', _follow_status,
    'follower_count', _follower_count,
    'following_count', _following_count,
    'created_at', _profile.created_at,
    'can_view_hardware', _can_view_hardware,
    'pinned_hardware', to_jsonb(COALESCE(_pinned_hardware, '{}'::uuid[]))
  );

  IF _profile.is_public OR _is_following OR _caller = target_id THEN
    _result := _result || jsonb_build_object('bio', _profile.bio);
  END IF;

  IF _caller = target_id THEN
    _result := _result || jsonb_build_object(
      'privacy_settings', _profile.privacy_settings
    );
  END IF;

  RETURN _result;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2b. get_follow_counts: the same count rule.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_follow_counts(target_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _caller UUID := auth.uid();
  _target UUID;
  _follower_count INT;
  _following_count INT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  _target := COALESCE(target_id, _caller);

  IF _caller <> _target AND public._is_user_socially_suspended(_target) THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO _follower_count
    FROM public.user_follows uf
   WHERE uf.following_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.follower_id)
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.follower_id)
           OR (b.blocker_id = uf.follower_id AND b.blocked_id = _caller)
     );

  SELECT count(*)::int INTO _following_count
    FROM public.user_follows uf
   WHERE uf.follower_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.following_id)
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.following_id)
           OR (b.blocker_id = uf.following_id AND b.blocked_id = _caller)
     );

  RETURN jsonb_build_object(
    'follower_count', _follower_count,
    'following_count', _following_count
  );
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
