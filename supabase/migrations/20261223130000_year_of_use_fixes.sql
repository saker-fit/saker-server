-- Forward only: numbers that a simulated year of use showed to be wrong.
-- Functions only. No table, policy, grant or stored row changes; each function
-- is patched in place and the patch refuses to run unless it matches exactly.
--
-- 1. Days. get_planner_progress, get_user_profile_stats, compare_users and
--    get_user_personal_records used the server's UTC date. In the evening in
--    the Americas that is already tomorrow: the plan week turned over early,
--    the streak broke before the day's session and a new year began on
--    December 31. They now use the athlete's own time zone.
-- 2. Imported history. "This year" on the profile counted when a workout was
--    saved, so ten years of imported workouts all counted as this year.
-- 3. Calories. A food's numbers are for one serving. The profile's average
--    calories and the protein and fiber badges forgot how many were eaten.
-- 4. Plans. "7 days" covered eight dates, and the old copy of an edited plan
--    counted as a missed session.
-- 5. Records. The same weight in pounds is stored with a difference of about
--    one part in a million, depending on how it was entered, and that passed
--    for a new record. Within one part in 100,000 is now a tie.
-- 6. Posts. A workout post carried the UTC date, so an evening workout was
--    dated tomorrow, and the date of an old post was checked again on every
--    change, so moving to another time zone made it impossible to edit.
--    Posts already written keep their date.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.lift_beats(p_value double precision, p_best double precision)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT p_value > p_best * CASE WHEN p_best > 0 THEN 1.00001 ELSE 1 END;
$function$;
REVOKE ALL ON FUNCTION private.lift_beats(double precision, double precision)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.lift_beats(double precision, double precision) IS
  'Whether a lift is a real record over p_best, not the same pounds stored slightly differently. Same rule as beatsStrengthRecord in the app.';

DO $patch$
DECLARE
  _p record;
  _oid oid;
  _def text;
  _found integer;
  _before jsonb;
  _after jsonb;
BEGIN
  FOR _p IN
    SELECT * FROM (VALUES
      -- Planner progress
      (1, 'public.get_planner_progress(integer,integer)', 1,
       'v_today     date := CURRENT_DATE;',
       'v_zone      text := private.progression_user_timezone(auth.uid());'
       || E'\n    v_today     date := (now() AT TIME ZONE private.progression_user_timezone(auth.uid()))::date;'),
      (2, 'public.get_planner_progress(integer,integer)', 1,
       'scheduled_date >= v_today - (p_days_short || '' days'')::interval',
       'scheduled_date > v_today - p_days_short'),
      (3, 'public.get_planner_progress(integer,integer)', 1,
       'scheduled_date >= v_today - (p_days_long || '' days'')::interval',
       'scheduled_date > v_today - p_days_long'),
      (4, 'public.get_planner_progress(integer,integer)', 2,
       E'WHERE user_id = v_uid\n      AND (\n',
       E'WHERE user_id = v_uid\n      AND COALESCE(is_current, true)\n      AND (\n'),
      (5, 'public.get_planner_progress(integer,integer)', 1,
       E'WHERE user_id = v_uid\n              AND is_completed = true',
       E'WHERE user_id = v_uid\n              AND COALESCE(is_current, true)\n              AND is_completed = true'),
      (6, 'public.get_planner_progress(integer,integer)', 1,
       E'WHERE user_id = v_uid\n                  AND scheduled_date',
       E'WHERE user_id = v_uid\n                  AND COALESCE(is_current, true)\n                  AND scheduled_date'),
      (7, 'public.get_planner_progress(integer,integer)', 1,
       'start_time >= v_week_start',
       'start_time >= v_week_start::timestamp AT TIME ZONE v_zone'),
      (8, 'public.get_planner_progress(integer,integer)', 1,
       'start_time < v_today + interval ''1 day''',
       'start_time < (v_today + 1)::timestamp AT TIME ZONE v_zone'),
      -- Profile statistics
      (10, 'public.get_user_profile_stats(uuid)', 1,
       '_year_start     DATE := date_trunc(''year'', current_date)::date;',
       '_zone           TEXT := private.progression_user_timezone(target_user_id);'
       || E'\n  _today          DATE := (now() AT TIME ZONE private.progression_user_timezone(target_user_id))::date;'
       || E'\n  _year_start     DATE := date_trunc(''year'', now() AT TIME ZONE private.progression_user_timezone(target_user_id))::date;'),
      (11, 'public.get_user_profile_stats(uuid)', 1,
       E'\n          AND created_at >= _year_start',
       E'\n          AND COALESCE(workout_date, (logged_at AT TIME ZONE _zone)::date) >= _year_start'),
      (12, 'public.get_user_profile_stats(uuid)', 1,
       'AND w.created_at >= _year_start',
       'AND COALESCE(w.workout_date, (w.logged_at AT TIME ZONE _zone)::date) >= _year_start'),
      (13, 'public.get_user_profile_stats(uuid)', 1,
       'start_time >= _year_start', 'start_time >= _year_start::timestamp AT TIME ZONE _zone'),
      (14, 'public.get_user_profile_stats(uuid)', 2,
       'SUM(calories)', 'SUM(calories * quantity)'),
      (15, 'public.get_user_profile_stats(uuid)', 2,
       'GROUP BY logged_at::date', 'GROUP BY (logged_at AT TIME ZONE _zone)::date'),
      (16, 'public.get_user_profile_stats(uuid)', 1,
       'logged_at >= now() - interval ''30 days''',
       'logged_at >= (_today - 30)::timestamp AT TIME ZONE _zone'),
      (17, 'public.get_user_profile_stats(uuid)', 1,
       'logged_at >= _year_start', 'logged_at >= _year_start::timestamp AT TIME ZONE _zone'),
      (18, 'public.get_user_profile_stats(uuid)', 1,
       'current_date - 30', '_today - 30'),
      -- Each person's year in Compare and on a profile
      (20, 'public.compare_users(uuid)', 1,
       'v_year_start timestamptz := date_trunc(''year'', now());',
       'v_year_start timestamptz := date_trunc(''year'', now() AT TIME ZONE private.progression_user_timezone(auth.uid()))'
       || E'\n    AT TIME ZONE private.progression_user_timezone(auth.uid());'),
      (21, 'public.compare_users(uuid)', 1,
       E'  SELECT jsonb_object_agg(activity_type, cardio_obj)\n  INTO v_them_cardio',
       E'  v_year_start := date_trunc(''year'', now() AT TIME ZONE private.progression_user_timezone(p_target_id))\n'
       || E'    AT TIME ZONE private.progression_user_timezone(p_target_id);\n\n'
       || E'  SELECT jsonb_object_agg(activity_type, cardio_obj)\n  INTO v_them_cardio'),
      (22, 'public.get_user_personal_records(uuid)', 1,
       'v_year_start timestamptz := date_trunc(''year'', now());',
       'v_year_start timestamptz := date_trunc(''year'', now() AT TIME ZONE private.progression_user_timezone(target_user_id))'
       || E'\n    AT TIME ZONE private.progression_user_timezone(target_user_id);'),
      -- Badges
      (30, 'private.badge_v3_values(uuid,text)', 1,
       'sum(coalesce(f.protein_g, 0))', 'sum(coalesce(f.protein_g, 0) * coalesce(f.quantity, 1))'),
      (31, 'private.badge_v3_values(uuid,text)', 1,
       'sum(coalesce(f.fiber_g, 0))', 'sum(coalesce(f.fiber_g, 0) * coalesce(f.quantity, 1))'),
      (32, 'private.badge_v3_values(uuid,text)', 1,
       E'm.top > max(m.top) OVER (PARTITION BY m.exercise_key ORDER BY m.t, m.workout_id\n'
       || '                                    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS is_pr',
       E'private.lift_beats(m.top::double precision,\n'
       || E'             (max(m.top) OVER (PARTITION BY m.exercise_key ORDER BY m.t, m.workout_id\n'
       || '                               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING))::double precision) AS is_pr'),
      -- Record badges on a workout
      (40, 'private.workout_pr_badges(uuid,bigint)', 1,
       'p.load_now > COALESCE(p.load_before, 0) + 0.001', 'private.lift_beats(p.load_now, p.load_before)'),
      (41, 'private.workout_pr_badges(uuid,bigint)', 1,
       'p.e1rm_now > p.e1rm_before + 0.001', 'private.lift_beats(p.e1rm_now, p.e1rm_before)'),
      (42, 'private.workout_pr_badges(uuid,bigint)', 1,
       'p.volume_now > p.volume_before + 0.001', 'private.lift_beats(p.volume_now, p.volume_before)'),
      -- Records in the last 12 months on the profile
      (45, 'public.get_my_pr_count(integer)', 1,
       'h.load_now > h.load_before + 0.001', 'private.lift_beats(h.load_now, h.load_before)'),
      (46, 'public.get_my_pr_count(integer)', 1,
       'h.e1rm_now > h.e1rm_before + 0.001', 'private.lift_beats(h.e1rm_now, h.e1rm_before)'),
      (47, 'public.get_my_pr_count(integer)', 1,
       'h.volume_now > h.volume_before + 0.001', 'private.lift_beats(h.volume_now, h.volume_before)'),
      -- Post dates
      (50, 'public.create_workout_post(integer,text,text)', 1,
       '(logged_at AT TIME ZONE ''UTC'')::date', 'public.health_activity_local_date(user_id, logged_at)'),
      (51, 'public.user_posts_integrity_guard()', 1,
       'SELECT (w.logged_at AT TIME ZONE ''UTC'')::date',
       'SELECT public.health_activity_local_date(w.user_id, w.logged_at)'),
      (52, 'public.user_posts_integrity_guard()', 1,
       'IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN'
       || E'\n        RAISE EXCEPTION ''Workout post_date',
       E'IF NEW.post_date IS DISTINCT FROM _linked_post_date\n'
       || E'         AND (TG_OP = ''INSERT'' OR NEW.post_date IS DISTINCT FROM OLD.post_date\n'
       || E'              OR NEW.workout_id IS DISTINCT FROM OLD.workout_id) THEN'
       || E'\n        RAISE EXCEPTION ''Workout post_date'),
      (53, 'public.user_posts_integrity_guard()', 1,
       'IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN'
       || E'\n        RAISE EXCEPTION ''Activity post_date',
       E'IF NEW.post_date IS DISTINCT FROM _linked_post_date\n'
       || E'         AND (TG_OP = ''INSERT'' OR NEW.post_date IS DISTINCT FROM OLD.post_date\n'
       || E'              OR NEW.activity_id IS DISTINCT FROM OLD.activity_id) THEN'
       || E'\n        RAISE EXCEPTION ''Activity post_date')
    ) AS t(step, fn, expected, old_text, new_text)
    ORDER BY step
  LOOP
    _oid := to_regprocedure(_p.fn);
    IF _oid IS NULL THEN
      RAISE EXCEPTION 'year of use fixes: % is missing', _p.fn;
    END IF;
    -- A body pasted on Windows has CRLF line ends.
    _def := pg_catalog.replace(pg_catalog.pg_get_functiondef(_oid), pg_catalog.chr(13), '');
    _found := (length(_def) - length(replace(_def, _p.old_text, ''))) / length(_p.old_text);
    IF _found <> _p.expected THEN
      RAISE EXCEPTION 'year of use fixes: step % found its text % times in %, expected %',
        _p.step, _found, _p.fn, _p.expected;
    END IF;
    SELECT to_jsonb(p) - ARRAY['prosrc', 'xmin'] INTO _before
      FROM pg_catalog.pg_proc AS p WHERE p.oid = _oid;
    EXECUTE replace(_def, _p.old_text, _p.new_text);
    SELECT to_jsonb(p) - ARRAY['prosrc', 'xmin'] INTO _after
      FROM pg_catalog.pg_proc AS p WHERE p.oid = _oid;
    IF _after IS DISTINCT FROM _before THEN
      RAISE EXCEPTION 'year of use fixes: % changed more than its body', _p.fn;
    END IF;
  END LOOP;
END
$patch$;

COMMIT;
