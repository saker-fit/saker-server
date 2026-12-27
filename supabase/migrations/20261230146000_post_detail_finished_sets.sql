-- Forward only: a post's detail says which sets were done.
--
-- get_post_detail left is_completed out, so the app counted every planned set of a posted workout: the
-- feed said 4,172 lbs and 4 sets, the opened post 20,462 lbs and 8 sets. The feed was right.
--
-- Same function as in 20261230144000 plus one key. Never run 144000 after this file.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public._get_post_detail_v122(target_post_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _post RECORD;
  _workouts JSONB := '[]'::jsonb;
  _activities JSONB := '[]'::jsonb;
  _nutrition JSONB := public._empty_post_nutrition();
  _health JSONB := public._empty_post_health();
  _like_count INT := 0;
  _liked_by_me BOOLEAN := false;
  _comment_count INT := 0;
  _author_username TEXT;
  _author_display_name TEXT;
  _author_avatar_url TEXT;
  _author_timezone TEXT := 'UTC';
  _can_nutrition BOOLEAN := false;
  _can_sleep BOOLEAN := false;
  _vis RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_date,
    up.post_type,
    up.workout_id,
    up.activity_id,
    up.caption,
    up.image_url,
    up.image_urls,
    up.muscle_volumes,
    up.hr_zone_data,
    up.passport_payload
    INTO _post
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT
    prof.username,
    prof.display_name,
    prof.avatar_url,
    COALESCE(NULLIF(prof.timezone, ''), 'UTC')
    INTO _author_username, _author_display_name, _author_avatar_url, _author_timezone
    FROM public.user_profiles prof
   WHERE prof.id = _post.user_id;

  _can_nutrition := public._can_see_section(_caller, _post.user_id, 'show_nutrition');
  _can_sleep := public._can_see_section(_caller, _post.user_id, 'show_sleep');
  -- Website privacy switches (round 2, DBF-04): activity details, heart rate and
  -- lift numbers are shown to others only where the author shares them.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(_caller, _post.user_id);

  SELECT count(*)::INT
    INTO _like_count
    FROM public.post_likes pl
   WHERE pl.post_id = target_post_id;

  SELECT EXISTS(
    SELECT 1
      FROM public.post_likes pl
     WHERE pl.post_id = target_post_id
       AND pl.user_id = _caller
  )
    INTO _liked_by_me;

  SELECT count(*)::INT
    INTO _comment_count
    FROM public.post_comments pc
   WHERE pc.post_id = target_post_id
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
     );

  IF _post.post_type = 'workout' THEN
    SELECT COALESCE(
      jsonb_agg(w_row ORDER BY w_row->>'logged_at' DESC),
      '[]'::jsonb
    )
      INTO _workouts
      FROM (
        SELECT jsonb_build_object(
          'id', w.id,
          'name', w.name,
          'workout_date', w.workout_date,
          'duration_seconds', w.duration_seconds,
          'average_hr', CASE WHEN _vis.heart_rate THEN w.average_hr END,
          'max_hr', CASE WHEN _vis.heart_rate THEN w.max_hr END,
          'notes', CASE WHEN _caller = _post.user_id THEN w.notes END,
          'logged_at', w.logged_at,
          'exercises', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key', COALESCE(
                  'exercise:' || we.exercise_id::text,
                  'user_exercise:' || we.user_exercise_id::text,
                  'label:' || public.resolve_exercise_display_name(
                    COALESCE(e.canonical_name, ue.canonical_name),
                    COALESCE(e.variation, ue.variation)
                  ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                ),
                'display_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_id', we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment', COALESCE(e.equipment, ue.equipment, ''),
                'notes', CASE WHEN _caller = _post.user_id THEN we.notes END,
                'sets', COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      -- Round 5 (DBF5-04): every per-set number follows share_lift_numbers.
                      'set_number', es.set_number,
                      'reps', CASE WHEN _vis.lifts THEN es.reps END,
                      -- A bodyweight set stores body weight in its load, which has its own switch.
                      'weight_kg', CASE WHEN _vis.lifts
                        AND (_vis.bodyweight OR pg_catalog.lower(pg_catalog.btrim(COALESCE(e.equipment, ue.equipment, ''))) <> 'bodyweight')
                        THEN es.weight_kg END,
                      'entered_weight', CASE WHEN _vis.lifts THEN es.entered_weight END,
                      'entered_unit', es.entered_unit,
                      'rpe', CASE WHEN _vis.lifts THEN es.rpe END,
                      'set_type', es.set_type,
                      -- Without this the app takes every set as done.
                      'is_completed', es.is_completed,
                      'time_seconds', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'time_seconds')::INT END,
                      'distance_meters', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'distance_meters')::double precision END,
                      'calories', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'calories')::double precision END
                    )
                    ORDER BY es.set_number
                  )
                    FROM public.exercise_sets es
                   WHERE es.workout_exercise_id = we.id
                ), '[]'::jsonb)
              )
              ORDER BY we.order_index
            )
              FROM public.workout_exercises we
              LEFT JOIN public.exercises e ON e.id = we.exercise_id
              LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
             WHERE we.workout_id = w.id
          ), '[]'::jsonb)
        ) AS w_row
          FROM public.workouts w
         WHERE w.id = _post.workout_id
      ) sub;
  ELSIF _post.post_type = 'activity' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', ha.id,
          'external_id', CASE WHEN _caller = _post.user_id THEN ha.external_id END,
          'activity_type', ha.activity_type,
          -- Round 3 (DBF3-08): name, times and source follow activity_visibility too.
          'name', CASE WHEN _vis.activity THEN ha.name END,
          'start_time', CASE WHEN _vis.activity THEN ha.start_time END,
          'duration_seconds', CASE WHEN _vis.activity THEN ha.duration_seconds END,
          'distance_m', CASE WHEN _vis.activity THEN ha.distance_m END,
          'calories', CASE WHEN _vis.activity THEN ha.calories END,
          'avg_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.avg_hr END,
          'max_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.max_hr END,
          'hr_zone_data', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.hr_zone_data END,
          'logged_at', CASE WHEN _vis.activity THEN ha.logged_at END,
          'source', CASE WHEN _vis.activity THEN ha.source END,
          'fit_file_hash', CASE WHEN _caller = _post.user_id THEN ha.fit_file_hash END
        )
      ),
      '[]'::jsonb
    )
      INTO _activities
      FROM public.health_activities ha
     WHERE ha.id = _post.activity_id;
  ELSIF _post.post_type = 'daily' THEN
    IF _post.post_date < ((now() AT TIME ZONE _author_timezone)::date)
       AND _can_nutrition THEN
      SELECT jsonb_build_object(
        'total_calories', COALESCE(sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_protein', COALESCE(sum(COALESCE(fl.protein_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_carbs', COALESCE(sum(COALESCE(fl.carbs_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fat', COALESCE(sum(COALESCE(fl.fat_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fiber', COALESCE(sum(COALESCE(fl.fiber_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'meal_count', count(*)::INT
      )
        INTO _nutrition
        FROM public.food_logs fl
       WHERE fl.user_id = _post.user_id
         AND (fl.logged_at AT TIME ZONE _author_timezone)::date = _post.post_date;
    END IF;

    IF _can_sleep THEN
      SELECT COALESCE(
        jsonb_build_object(
          'steps', COALESCE(hs.steps, 0),
          'resting_hr', CASE WHEN _vis.heart_rate THEN COALESCE(hs.resting_hr, 0) ELSE 0 END,
          'sleep_seconds', COALESCE(hs.sleep_seconds, 0),
          'hrv_rmssd', CASE WHEN _vis.heart_rate THEN COALESCE(hs.hrv_rmssd, 0) ELSE 0 END,
          'active_calories', COALESCE(hs.active_calories, 0),
          'total_calories', COALESCE(hs.total_calories, 0)
        ),
        public._empty_post_health()
      )
        INTO _health
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _post.user_id
         AND hs.summary_date = _post.post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := jsonb_build_object(
    'post_id', _post.id,
    'post_date', _post.post_date,
    'post_type', _post.post_type,
    'caption', _post.caption,
    'image_url', _post.image_url,
    'image_urls', COALESCE(to_jsonb(_post.image_urls), '[]'::jsonb),
    'author_id', _post.user_id,
    'author_username', _author_username,
    'author_display_name', _author_display_name,
    'author_avatar_url', _author_avatar_url,
    'workouts', COALESCE(_workouts, '[]'::jsonb),
    'activities', COALESCE(_activities, '[]'::jsonb),
    'nutrition', COALESCE(_nutrition, public._empty_post_nutrition()),
    'health', COALESCE(_health, public._empty_post_health()),
    'like_count', _like_count,
    'liked_by_me', _liked_by_me,
    'comment_count', _comment_count,
    'muscle_volumes', CASE WHEN _vis.lifts THEN _post.muscle_volumes END,
    'hr_zone_data', CASE
      WHEN _vis.heart_rate AND (_post.post_type <> 'activity' OR _vis.activity)
      THEN COALESCE(_post.hr_zone_data, (
        SELECT ha.hr_zone_data
          FROM public.health_activities ha
         WHERE ha.id = _post.activity_id
      ))
    END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    'passport_payload', private.saker_passport_payload_for_viewer(
      NULLIF(_post.passport_payload, '{}'::jsonb), _vis.run_performances, _vis.lifts)
  );

  RETURN _result;
END;
$function$;

REVOKE ALL ON FUNCTION public._get_post_detail_v122(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._get_post_detail_v122(uuid) TO service_role;

COMMIT;
