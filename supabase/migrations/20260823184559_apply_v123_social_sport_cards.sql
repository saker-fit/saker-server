-- Normalized forward migration copied byte-for-byte from the immutable
-- historical artifact before this provenance header:
-- supabase_v123_social_sport_cards.sql
-- Source SHA-256: a3d931720de8d2b3b76490353e6b6f49b2444826c373c403c2703e927e8b9680

-- ============================================================================
-- V123 - Strava/Hevy social sport cards
-- ============================================================================
-- Enriches the existing social feed contract without changing its arguments or
-- visibility/moderation behavior. Running best efforts intentionally rank only
-- whole activities inside the same distance buckets used by personal records;
-- no intermediate split is inferred.

BEGIN;

CREATE INDEX IF NOT EXISTS idx_health_activities_running_effort_rank
  ON public.health_activities (
    user_id,
    activity_type,
    distance_m,
    duration_seconds,
    id
  )
  WHERE distance_m > 0
    AND duration_seconds > 0;

CREATE OR REPLACE FUNCTION public._running_best_effort(
  p_user_id UUID,
  p_activity_id BIGINT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH buckets(label, min_m, max_m) AS (
    VALUES
      ('1 Mile'::TEXT, 1529::DOUBLE PRECISION, 1690::DOUBLE PRECISION),
      ('5K'::TEXT, 4750::DOUBLE PRECISION, 5250::DOUBLE PRECISION),
      ('10K'::TEXT, 9500::DOUBLE PRECISION, 10500::DOUBLE PRECISION),
      ('Half Marathon'::TEXT, 20043::DOUBLE PRECISION, 22153::DOUBLE PRECISION),
      ('Marathon'::TEXT, 40085::DOUBLE PRECISION, 44305::DOUBLE PRECISION)
  ),
  target AS (
    SELECT
      ha.id,
      b.label,
      b.min_m,
      b.max_m
    FROM public.health_activities ha
    JOIN buckets b ON ha.distance_m BETWEEN b.min_m AND b.max_m
    WHERE ha.id = p_activity_id
      AND ha.user_id = p_user_id
      AND ha.activity_type = 'running'
      AND ha.duration_seconds > 0
  ),
  ranked AS (
    SELECT
      ha.id,
      t.label,
      ha.duration_seconds,
      dense_rank() OVER (ORDER BY ha.duration_seconds ASC) AS effort_rank,
      count(*) OVER () AS attempt_count
    FROM public.health_activities ha
    CROSS JOIN target t
    WHERE ha.user_id = p_user_id
      AND ha.activity_type = 'running'
      AND ha.distance_m BETWEEN t.min_m AND t.max_m
      AND ha.duration_seconds > 0
  )
  SELECT CASE
    WHEN ranked.effort_rank <= 3 THEN jsonb_build_object(
      'label', ranked.label,
      'duration_seconds', ranked.duration_seconds,
      'rank', ranked.effort_rank::INT,
      'attempt_count', ranked.attempt_count::INT
    )
    ELSE NULL
  END
  FROM ranked
  WHERE ranked.id = p_activity_id;
$$;

COMMENT ON FUNCTION public._running_best_effort(UUID, BIGINT) IS
  'Internal whole-activity running rank for the standard PR distance buckets.';

REVOKE ALL ON FUNCTION public._running_best_effort(UUID, BIGINT)
  FROM PUBLIC, anon, authenticated;

-- Preserve the exact v122 feed implementation as an internal base. The public
-- wrapper appends fields only after that implementation has applied its caller,
-- visibility, block, suspension, moderation, cursor, and limit checks.
ALTER FUNCTION public.get_social_feed(INT, UUID)
  RENAME TO _get_social_feed_v122;

REVOKE ALL ON FUNCTION public._get_social_feed_v122(INT, UUID)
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
  running_best_effort JSONB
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
  FROM public._get_social_feed_v122(lim, cursor_post_id) feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN LATERAL (
    SELECT
      (
        SELECT count(es.id)::INT
        FROM public.workout_exercises we
        JOIN public.exercise_sets es ON es.workout_exercise_id = we.id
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
              FROM public.exercise_sets es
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
   AND activity_meta.id = post.activity_id;
$$;

COMMENT ON FUNCTION public.get_social_feed(INT, UUID) IS
  'Visible social feed with sport-specific workout/activity card metadata.';

REVOKE ALL ON FUNCTION public.get_social_feed(INT, UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_social_feed(INT, UUID)
  TO authenticated;

-- Preserve the existing post-detail implementation and append the optional
-- effort only after its visibility and moderation checks return a result.
ALTER FUNCTION public.get_post_detail(UUID)
  RENAME TO _get_post_detail_v122;

REVOKE ALL ON FUNCTION public._get_post_detail_v122(UUID)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_post_detail(target_post_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _result JSONB;
  _activity_id BIGINT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  _result := public._get_post_detail_v122(target_post_id);
  IF _result IS NULL THEN
    RETURN NULL;
  END IF;

  IF _result->>'post_type' = 'activity' THEN
    SELECT up.activity_id
      INTO _activity_id
      FROM public.user_posts up
     WHERE up.id = target_post_id;

    _result := _result || jsonb_build_object(
      'running_best_effort',
      public._running_best_effort(
        (_result->>'author_id')::UUID,
        _activity_id
      )
    );
  END IF;

  RETURN _result;
END;
$$;

COMMENT ON FUNCTION public.get_post_detail(UUID) IS
  'Visible post detail enriched with an optional whole-activity running effort.';

REVOKE ALL ON FUNCTION public.get_post_detail(UUID)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_post_detail(UUID)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
