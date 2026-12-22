-- Forward only: "Workouts (30d)" counts lifts and cardio.
--
-- get_user_profile_stats.workout_count_30d counted only logged lifting
-- workouts (by created_at). It now counts every training session in the last
-- 30 days, lifts and cardio, through private.challenge_activity_rows (the
-- deduplicated activity list behind monthly challenges and club totals): a
-- session recorded twice (a watch copy of a Saker workout, the same run from
-- two apps) counts once, and implausible cardio imports are left out. Strength
-- sessions always count, like lifting_sessions in club totals.
--
-- Visibility is unchanged: the value is only returned when the viewer may see
-- the owner's workouts (show_workouts), as before. The rest of the function is
-- byte-for-byte the 20261206100000 version.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_user_profile_stats(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _val    RECORD;
  _can_workouts  BOOLEAN;
  _can_nutrition  BOOLEAN;
  _can_sleep      BOOLEAN;
  _can_routines   BOOLEAN;
  _member_since   TIMESTAMPTZ;
  _year_start     DATE := date_trunc('year', current_date)::date;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF NOT _can_see_user(_caller, target_user_id) THEN
    RETURN NULL;
  END IF;

  _can_workouts  := _can_see_section(_caller, target_user_id, 'show_workouts');
  _can_nutrition := _can_see_section(_caller, target_user_id, 'show_nutrition');
  _can_sleep     := _can_see_section(_caller, target_user_id, 'show_sleep');
  _can_routines  := _can_see_section(_caller, target_user_id, 'show_routines');

  -- Member since (always visible)
  SELECT created_at INTO _member_since
  FROM user_profiles WHERE id = target_user_id;

  _result := jsonb_build_object('member_since', _member_since);

  -- Workout stats — all-time + this year
  IF _can_workouts THEN
    _result := _result || jsonb_build_object(
      -- Lifts and cardio together, each session once: a watch copy of a
      -- Saker workout, or the same run from two apps, counts one time.
      'workout_count_30d', (
        SELECT count(*)
          FROM private.challenge_activity_rows(
            target_user_id, now() - interval '30 days', now()) AS r
         WHERE r.plausible OR r.sport = 'strength'
      ),
      'total_workouts', (
        SELECT count(*) FROM workouts WHERE user_id = target_user_id
      ),
      'total_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
      ),
      'total_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
      ),
      -- Year-scoped workout stats
      'year_workouts', (
        SELECT count(*) FROM workouts
        WHERE user_id = target_user_id
          AND created_at >= _year_start
      ),
      'year_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
          AND w.created_at >= _year_start
      ),
      'year_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
          AND start_time >= _year_start
      )
    );
  END IF;

  -- Round 2 (DBF-04): volume (lift numbers) and distance (activity) follow the
  -- owner's privacy switches; the keys stay with null values.
  IF _can_workouts THEN
    SELECT CASE WHEN v.lifts THEN _result
                ELSE _result || jsonb_build_object('total_volume_kg', NULL, 'year_volume_kg', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
    SELECT CASE WHEN v.activity THEN _result
                ELSE _result || jsonb_build_object('total_distance_m', NULL, 'year_distance_m', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
    -- Round 4 (DBF4-01): counts and totals are training history (share_training_history).
    SELECT CASE WHEN v.training_history THEN _result
                ELSE _result || jsonb_build_object(
                  'workout_count_30d', NULL, 'total_workouts', NULL, 'total_volume_kg', NULL,
                  'total_distance_m', NULL, 'year_workouts', NULL, 'year_volume_kg', NULL,
                  'year_distance_m', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
  END IF;

  -- Nutrition stats
  IF _can_nutrition THEN
    _result := _result || jsonb_build_object(
      'avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= now() - interval '30 days'
          GROUP BY logged_at::date
        ) sub
      ),
      'year_avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= _year_start
          GROUP BY logged_at::date
        ) sub
      )
    );
  END IF;

  -- Sleep stats
  IF _can_sleep THEN
    _result := _result || jsonb_build_object(
      'avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= (current_date - 30)
          AND sleep_seconds > 0
      ),
      'year_avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= _year_start
          AND sleep_seconds > 0
      )
    );
  END IF;

  -- Shared routine count
  IF _can_routines THEN
    _result := _result || jsonb_build_object(
      'shared_routine_count', (
        SELECT count(*)
        FROM routines
        WHERE user_id = target_user_id
          AND is_shared = true
      )
    );
  END IF;

  RETURN _result;
END;
$function$;

COMMIT;
