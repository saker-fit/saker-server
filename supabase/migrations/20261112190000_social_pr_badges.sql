-- Forward only: personal-record (PR) badges on social posts.
--
-- Every feed and post-detail row gains `pr_badges`, a JSON array of the
-- records the post set, each judged against the author's own history BEFORE
-- that post (a later, better effort never takes an old post's trophy away):
--
--   lift    (workout posts)  per exercise: heaviest_weight, best_e1rm (Epley,
--           1-12 reps), best_set_volume (load x reps, with `reps`). Exercises
--           are keyed exactly like private.personal_records_for. Needs at
--           least one earlier completed set of that exercise.
--   cardio  (activity posts) longest_distance within the same activity type
--           (needs one earlier activity of that type), and for runs `fastest`
--           in the 1 Mile/5K/10K/Half/Marathon whole-activity buckets used by
--           _running_best_effort, ranked 1-3 among this and earlier runs in
--           the bucket (needs at least one earlier run in the bucket).
--   daily   (daily posts)    lowest_rhr, most_sleep, most_steps against
--           health_daily_summaries before the post date (non-zero values
--           only; needs 14 earlier days with that metric). Judged on the
--           values the feed row actually shows, so a metric the author hides
--           (privacy_settings.show_sleep) never earns a visible badge.
--
-- Badge shape: {kind, metric, rank, value, reps?, exercise?, label?} with
-- metric units (kg, metres, seconds, bpm, steps). Posts that set no record
-- get [].
--
-- get_social_feed, get_community_feed and get_user_feed are renamed to
-- internal bases and re-exposed with one trailing column, the same pattern
-- as 20260823184559_apply_v123_social_sport_cards.sql; their visibility,
-- block, moderation, cursor and limit behaviour is unchanged and badges are
-- computed only for the rows a page returns. get_post_detail adds the
-- `pr_badges` key. _running_best_effort now ranks only runs up to the post's
-- run, so it agrees with the badges for clients that still read it.
BEGIN;

-- Lift history lookups walk the author's earlier workouts by logged_at
-- (idx_workouts_user_logged) and then their exercises and sets.
CREATE INDEX IF NOT EXISTS idx_exercise_sets_workout_exercise_completed
  ON public.exercise_sets (workout_exercise_id)
  WHERE is_completed = true;

CREATE INDEX IF NOT EXISTS idx_health_daily_summaries_user_date
  ON public.health_daily_summaries (user_id, summary_date);

-- ---------------------------------------------------------------------------
-- Lifts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.workout_pr_badges(
  p_user_id uuid,
  p_workout_id bigint
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH target AS (
    SELECT w.id, w.logged_at
      FROM public.workouts AS w
     WHERE w.id = p_workout_id
       AND w.user_id = p_user_id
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
    JOIN public.exercise_sets AS es
      ON es.workout_exercise_id = we.id
     AND es.is_completed = true
    LEFT JOIN public.exercises AS e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises AS ue ON ue.id = we.user_exercise_id
    WHERE COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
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
       AND p.load_now > COALESCE(p.load_before, 0) + 0.001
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
       AND p.e1rm_now > p.e1rm_before + 0.001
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
       AND p.volume_now > p.volume_before + 0.001
  )
  SELECT COALESCE(
    jsonb_agg(badge ORDER BY order_index, first_we, metric_order),
    '[]'::jsonb
  )
  FROM badges;
$function$;

COMMENT ON FUNCTION private.workout_pr_badges(uuid, bigint) IS
  'Lift PR badges a workout set against the author''s earlier workouts.';

-- ---------------------------------------------------------------------------
-- Cardio
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.activity_pr_badges(
  p_user_id uuid,
  p_activity_id bigint
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH target AS (
    SELECT ha.id, ha.activity_type, ha.start_time, ha.distance_m,
           ha.duration_seconds
      FROM public.health_activities AS ha
     WHERE ha.id = p_activity_id
       AND ha.user_id = p_user_id
       AND ha.activity_type NOT IN ('strength_training', 'other')
  ),
  earlier AS (
    SELECT ha.distance_m, ha.duration_seconds
      FROM target AS t
      JOIN public.health_activities AS ha
        ON ha.user_id = p_user_id
       AND ha.activity_type = t.activity_type
       AND ha.id <> t.id
       AND (ha.start_time < t.start_time
            OR (ha.start_time = t.start_time AND ha.id < t.id))
  ),
  longest AS (
    SELECT 1 AS badge_order,
           jsonb_build_object(
             'kind', 'cardio', 'metric', 'longest_distance', 'rank', 1,
             'value', round(t.distance_m::numeric, 1)) AS badge
      FROM target AS t
     WHERE t.distance_m > 0
       AND EXISTS (SELECT 1 FROM earlier)
       AND t.distance_m > COALESCE(
         (SELECT max(distance_m) FROM earlier WHERE distance_m > 0), 0
       ) + 0.5
  ),
  buckets(label, min_m, max_m) AS (
    VALUES
      ('1 Mile'::text, 1529::double precision, 1690::double precision),
      ('5K'::text, 4750::double precision, 5250::double precision),
      ('10K'::text, 9500::double precision, 10500::double precision),
      ('Half Marathon'::text, 20043::double precision, 22153::double precision),
      ('Marathon'::text, 40085::double precision, 44305::double precision)
  ),
  fastest AS (
    SELECT 0 AS badge_order,
           jsonb_build_object(
             'kind', 'cardio', 'metric', 'fastest',
             'rank', r.effort_rank,
             'value', t.duration_seconds,
             'label', b.label) AS badge
      FROM target AS t
      JOIN buckets AS b ON t.distance_m BETWEEN b.min_m AND b.max_m
      CROSS JOIN LATERAL (
        SELECT 1 + count(DISTINCT e.duration_seconds)::int AS effort_rank,
               (SELECT count(*) FROM earlier AS x
                 WHERE x.distance_m BETWEEN b.min_m AND b.max_m
                   AND x.duration_seconds > 0) AS attempts
          FROM earlier AS e
         WHERE e.distance_m BETWEEN b.min_m AND b.max_m
           AND e.duration_seconds > 0
           AND e.duration_seconds <= t.duration_seconds
      ) AS r
     WHERE t.activity_type = 'running'
       AND t.duration_seconds > 0
       AND r.attempts > 0
       AND r.effort_rank <= 3
  )
  SELECT COALESCE(jsonb_agg(badge ORDER BY badge_order), '[]'::jsonb)
    FROM (SELECT * FROM fastest UNION ALL SELECT * FROM longest) AS all_badges;
$function$;

COMMENT ON FUNCTION private.activity_pr_badges(uuid, bigint) IS
  'Cardio PR badges an activity set against the author''s earlier activities.';

-- ---------------------------------------------------------------------------
-- Daily baseline
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.daily_pr_badges(
  p_user_id uuid,
  p_post_date date,
  p_sleep_seconds int,
  p_steps int,
  p_resting_hr int
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH history AS (
    SELECT
      count(*) FILTER (WHERE s.sleep_seconds > 0) AS sleep_days,
      max(s.sleep_seconds) FILTER (WHERE s.sleep_seconds > 0) AS sleep_best,
      count(*) FILTER (WHERE s.steps > 0) AS step_days,
      max(s.steps) FILTER (WHERE s.steps > 0) AS steps_best,
      count(*) FILTER (WHERE s.resting_hr > 0) AS rhr_days,
      min(s.resting_hr) FILTER (WHERE s.resting_hr > 0) AS rhr_best
    FROM public.health_daily_summaries AS s
    WHERE s.user_id = p_user_id
      AND s.summary_date < p_post_date
  ),
  badges AS (
    SELECT 1 AS badge_order,
           jsonb_build_object('kind', 'daily', 'metric', 'most_sleep',
                              'rank', 1, 'value', p_sleep_seconds) AS badge
      FROM history AS h
     WHERE COALESCE(p_sleep_seconds, 0) > 0
       AND h.sleep_days >= 14
       AND p_sleep_seconds > h.sleep_best
    UNION ALL
    SELECT 2,
           jsonb_build_object('kind', 'daily', 'metric', 'most_steps',
                              'rank', 1, 'value', p_steps)
      FROM history AS h
     WHERE COALESCE(p_steps, 0) > 0
       AND h.step_days >= 14
       AND p_steps > h.steps_best
    UNION ALL
    SELECT 3,
           jsonb_build_object('kind', 'daily', 'metric', 'lowest_rhr',
                              'rank', 1, 'value', p_resting_hr)
      FROM history AS h
     WHERE COALESCE(p_resting_hr, 0) > 0
       AND h.rhr_days >= 14
       AND p_resting_hr < h.rhr_best
  )
  SELECT COALESCE(jsonb_agg(badge ORDER BY badge_order), '[]'::jsonb)
    FROM badges;
$function$;

COMMENT ON FUNCTION private.daily_pr_badges(uuid, date, int, int, int) IS
  'Daily-baseline personal bests, judged on the values the caller can see.';

-- ---------------------------------------------------------------------------
-- Dispatcher. Daily values are the ones the caller's row shows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.post_pr_badges(
  p_post_id uuid,
  p_sleep_seconds int DEFAULT NULL,
  p_steps int DEFAULT NULL,
  p_resting_hr int DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(
    CASE post.post_type
      WHEN 'workout' THEN
        private.workout_pr_badges(post.user_id, post.workout_id)
      WHEN 'activity' THEN
        private.activity_pr_badges(post.user_id, post.activity_id)
      WHEN 'daily' THEN
        private.daily_pr_badges(post.user_id, post.post_date,
                                p_sleep_seconds, p_steps, p_resting_hr)
    END,
    '[]'::jsonb
  )
  FROM public.user_posts AS post
  WHERE post.id = p_post_id;
$function$;

COMMENT ON FUNCTION private.post_pr_badges(uuid, int, int, int) IS
  'PR badges for one post; callers must already have checked visibility.';

REVOKE ALL ON FUNCTION private.workout_pr_badges(uuid, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.activity_pr_badges(uuid, bigint)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.daily_pr_badges(uuid, date, int, int, int)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.post_pr_badges(uuid, int, int, int)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Running best effort: rank only up to this run.
-- ---------------------------------------------------------------------------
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
      ha.start_time,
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
      AND (ha.id = t.id
           OR ha.start_time < t.start_time
           OR (ha.start_time = t.start_time AND ha.id < t.id))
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
  'Internal whole-activity running rank, among this run and earlier runs, for the standard PR distance buckets.';

REVOKE ALL ON FUNCTION public._running_best_effort(UUID, BIGINT)
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- get_social_feed
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_social_feed(INT, UUID)
  RENAME TO _get_social_feed_v123;

REVOKE ALL ON FUNCTION public._get_social_feed_v123(INT, UUID)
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
  pr_badges JSONB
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
    feed.total_set_count,
    feed.workout_exercise_previews,
    feed.activity_name,
    feed.activity_source,
    feed.max_hr,
    feed.activity_calories,
    feed.running_best_effort,
    private.post_pr_badges(
      feed.post_id, feed.sleep_seconds, feed.total_steps, feed.resting_hr
    )
  FROM public._get_social_feed_v123(lim, cursor_post_id)
    WITH ORDINALITY AS feed
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_social_feed(INT, UUID) IS
  'Visible social feed with sport card metadata and PR badges.';

REVOKE ALL ON FUNCTION public.get_social_feed(INT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_social_feed(INT, UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- get_community_feed
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_community_feed(INT, INT)
  RENAME TO _get_community_feed_v1;

REVOKE ALL ON FUNCTION public._get_community_feed_v1(INT, INT)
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
  pr_badges JSONB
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
    )
  FROM public._get_community_feed_v1(lim, page_offset)
    WITH ORDINALITY AS feed
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_community_feed(INT, INT) IS
  'Ranked community feed: public posts from public profiles in the last 14 days plus the caller''s own posts (with their effective visibility), with PR badges.';

REVOKE ALL ON FUNCTION public.get_community_feed(INT, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_community_feed(INT, INT) TO authenticated;

-- ---------------------------------------------------------------------------
-- get_user_feed (profile activity pages)
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.get_user_feed(UUID, INT, UUID)
  RENAME TO _get_user_feed_v125;

REVOKE ALL ON FUNCTION public._get_user_feed_v125(UUID, INT, UUID)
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
  pr_badges JSONB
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
    private.post_pr_badges(
      feed.post_id, feed.sleep_seconds, feed.total_steps, feed.resting_hr
    )
  FROM public._get_user_feed_v125(target_user_id, lim, cursor_post_id)
    WITH ORDINALITY AS feed
  ORDER BY feed.ordinality;
$$;

COMMENT ON FUNCTION public.get_user_feed(UUID, INT, UUID) IS
  'One athlete''s visible posts for their activity page, with PR badges.';

REVOKE ALL ON FUNCTION public.get_user_feed(UUID, INT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_feed(UUID, INT, UUID)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- get_post_detail: same body as 20260823184559 plus `pr_badges`, added only
-- after the base implementation has applied its visibility checks.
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

  _result := _result || jsonb_build_object(
    'pr_badges',
    private.post_pr_badges(
      target_post_id,
      NULLIF(_result->'health'->>'sleep_seconds', '')::INT,
      NULLIF(_result->'health'->>'steps', '')::INT,
      NULLIF(_result->'health'->>'resting_hr', '')::INT
    )
  );

  RETURN _result;
END;
$$;

COMMENT ON FUNCTION public.get_post_detail(UUID) IS
  'Visible post detail enriched with an optional running effort and PR badges.';

REVOKE ALL ON FUNCTION public.get_post_detail(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_post_detail(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
