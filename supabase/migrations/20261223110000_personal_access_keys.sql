-- Forward only: personal access keys, so a person's own tools (Home Assistant, a script, a
-- dashboard) can read a small daily summary of their own account.
--
--   * A key reads one thing: private.personal_summary, a handful of numbers about today and this
--     week. It cannot change anything, sign in, or read posts, photos, notes or other people.
--   * The key is shown once. Only its SHA-256 is stored; a key is 32 random bytes, so the hash
--     cannot be reversed or guessed.
--   * Keys are made, listed and ended only by the signed-in person in Saker, never by a connected
--     AI account (those tokens carry client_id).
--   * The Saker API asks through its restricted database role, saker_semantic, with the hash.
--   * Numbers that came from Garmin are left out: its developer agreement (4.1) does not allow
--     passing them on to other software.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.personal_access_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  key_hash text NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  -- The last four characters, so the person can tell their keys apart.
  hint text NOT NULL CHECK (char_length(hint) = 4),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX personal_access_keys_user_idx ON private.personal_access_keys (user_id, created_at);
ALTER TABLE private.personal_access_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.personal_access_keys FROM PUBLIC, anon, authenticated, service_role;

-- The signed-in person, or an error for anyone else and for connected AI accounts.
CREATE FUNCTION private.personal_key_owner()
RETURNS uuid
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  RETURN _caller;
END;
$function$;

CREATE FUNCTION public.list_personal_access_keys()
RETURNS TABLE (id uuid, name text, hint text, created_at timestamptz, last_used_at timestamptz)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT k.id, k.name, k.hint, k.created_at, k.last_used_at
    FROM private.personal_access_keys AS k
   WHERE k.user_id = private.personal_key_owner()
   ORDER BY k.created_at DESC, k.id;
$function$;

-- Answers with the key itself, the only time it is ever shown.
CREATE FUNCTION public.create_personal_access_key(p_name text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
  _name text := btrim(regexp_replace(COALESCE(p_name, ''), '[[:cntrl:]]+', ' ', 'g'));
  _key text;
  _id uuid;
BEGIN
  IF char_length(_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'Give the key a name of up to 60 characters' USING ERRCODE = '22023';
  END IF;
  -- One at a time per person, so the limit holds.
  PERFORM pg_advisory_xact_lock(hashtextextended('personal_access_keys:' || _caller::text, 0));
  IF (SELECT count(*) FROM private.personal_access_keys AS k WHERE k.user_id = _caller) >= 10 THEN
    RAISE EXCEPTION 'You can have up to 10 keys. End one you no longer use first.' USING ERRCODE = '54000';
  END IF;
  _key := 'skr_' || rtrim(translate(replace(encode(extensions.gen_random_bytes(32), 'base64'), E'\n', ''), '+/', '-_'), '=');
  INSERT INTO private.personal_access_keys (user_id, name, key_hash, hint)
  VALUES (_caller, _name, encode(sha256(convert_to(_key, 'UTF8')), 'hex'), right(_key, 4))
  RETURNING personal_access_keys.id INTO _id;
  RETURN jsonb_build_object('id', _id, 'name', _name, 'key', _key);
END;
$function$;

CREATE FUNCTION public.end_personal_access_key(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := private.personal_key_owner();
BEGIN
  DELETE FROM private.personal_access_keys AS k WHERE k.id = p_id AND k.user_id = _caller;
  RETURN FOUND;
END;
$function$;

-- Whether an activity holds anything from Garmin: Garmin's own row, one it filled in, or one
-- with its samples attached.
CREATE FUNCTION private.activity_holds_garmin(p_source text, p_summary jsonb, p_activity_id bigint)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_source IS NOT DISTINCT FROM 'garmin'
     OR COALESCE(p_summary ? 'garmin_activity_id', false)
     OR EXISTS (SELECT 1 FROM public.health_activity_streams AS s
                 WHERE s.activity_id = p_activity_id AND s.source = 'garmin') THEN
    RETURN true;
  END IF;
  -- Numbers Garmin filled into a typed entry stay on record there even when a later save drops the
  -- Garmin id. The table comes with 20261223150000, which may not be in place yet.
  IF pg_catalog.to_regclass('private.garmin_filled_numbers') IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM private.garmin_filled_numbers AS g WHERE g.activity_id = p_activity_id);
END;
$function$;

-- Today and this week (from Monday) for one person, in their own time zone. A number the person
-- has not set or logged is null, never a made-up zero, except counts and sums, which start at 0.
CREATE FUNCTION private.personal_summary(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _zone text;
  _today date;
  _monday date;
  _from timestamptz;
  _until timestamptz;
  _week_from timestamptz;
  _food record;
  _plan public.nutrition_goal_plans%ROWTYPE;
  _target public.nutrition_goal_targets%ROWTYPE;
  _day integer;
  _count integer;
  _tdee double precision;
  _calorie_target integer;
  _protein_target double precision;
  _carbs_target double precision;
  _fat_target double precision;
  _weight_kg double precision;
  _weight_at timestamptz;
  _steps integer;
  _next record;
  _last record;
  _sessions integer;
  _minutes integer;
  _trained boolean;
  _streak integer := 0;
  _week date;
  _weeks date[];
BEGIN
  SELECT private.timezone_or_utc(p.timezone) INTO _zone FROM public.user_profiles AS p WHERE p.id = p_user;
  _zone := COALESCE(_zone, 'UTC');
  _today := (now() AT TIME ZONE _zone)::date;
  _monday := _today - (extract(isodow FROM _today)::integer - 1);
  _from := _today::timestamp AT TIME ZONE _zone;
  _until := (_today + 1)::timestamp AT TIME ZONE _zone;
  _week_from := _monday::timestamp AT TIME ZONE _zone;

  SELECT COALESCE(sum(f.calories * f.quantity), 0) AS kcal,
         COALESCE(sum(f.protein_g * f.quantity), 0) AS protein,
         COALESCE(sum(f.carbs_g * f.quantity), 0) AS carbs,
         COALESCE(sum(f.fat_g * f.quantity), 0) AS fat,
         count(*)::integer AS entries
    INTO _food
    FROM public.food_logs AS f
   WHERE f.user_id = p_user AND f.logged_at >= _from AND f.logged_at < _until;

  SELECT w.weight_kg, w.logged_at INTO _weight_kg, _weight_at
    FROM public.weight_logs AS w WHERE w.user_id = p_user
   ORDER BY w.logged_at DESC, w.id DESC LIMIT 1;

  -- The day's target, chosen as the app does (NutritionGoalService.resolveTargetForDate).
  SELECT * INTO _plan FROM public.nutrition_goal_plans AS n
   WHERE n.user_id = p_user AND n.is_active ORDER BY n.updated_at DESC, n.id DESC LIMIT 1;
  IF FOUND THEN
    _day := _today - COALESCE(_plan.start_date, _today);
    IF _plan.mode IN ('builder_static', 'builder_dynamic') THEN
      SELECT * INTO _target FROM public.nutrition_goal_targets AS t
       WHERE t.plan_id = _plan.id AND t.user_id = p_user
       ORDER BY (t.day_index <= _day) DESC, abs(t.day_index - _day), t.id LIMIT 1;
    ELSE
      SELECT count(*)::integer INTO _count FROM public.nutrition_goal_targets AS t
       WHERE t.plan_id = _plan.id AND t.user_id = p_user;
      IF _count > 0 THEN
        _day := ((_day % _count) + _count) % _count;
        SELECT * INTO _target FROM public.nutrition_goal_targets AS t
         WHERE t.plan_id = _plan.id AND t.user_id = p_user
         ORDER BY (t.day_index = _day) DESC, t.day_index, t.id LIMIT 1;
      END IF;
    END IF;
    _calorie_target := _target.calorie_target;
    _protein_target := _target.protein_g;
    _carbs_target := _target.carbs_g;
    _fat_target := _target.fat_g;
    -- A plan that follows the person's measured energy use.
    IF _plan.mode = 'builder_dynamic' AND _target.tdee_offset_kcal IS NOT NULL
       AND _target.protein_multiplier_bw IS NOT NULL AND _target.carb_percentage IS NOT NULL THEN
      SELECT COALESCE(g.effective_tdee_kcal, g.latest_tdee_kcal) INTO _tdee
        FROM public.nutrition_goal_preferences AS g WHERE g.user_id = p_user;
      IF _tdee IS NOT NULL THEN
        _calorie_target := GREATEST(round(_tdee + _target.tdee_offset_kcal)::integer, 1200);
        _protein_target := LEAST(COALESCE(_weight_kg, 70) * 2.20462 * _target.protein_multiplier_bw, 500);
        _carbs_target := LEAST(GREATEST(_calorie_target - _protein_target * 4, 0) * _target.carb_percentage / 4, 1000);
        _fat_target := LEAST(GREATEST(_calorie_target - _protein_target * 4, 0) * (1 - _target.carb_percentage) / 9, 300);
      END IF;
    END IF;
  END IF;

  SELECT NULLIF(s.steps, 0) INTO _steps
    FROM public.health_daily_summaries AS s
   WHERE s.user_id = p_user AND s.summary_date = _today
     AND COALESCE(s.metric_sources ->> 'steps', s.source) IS DISTINCT FROM 'garmin'
   ORDER BY s.updated_at DESC NULLS LAST LIMIT 1;

  SELECT count(*) FILTER (WHERE t.day >= _monday)::integer,
         COALESCE(round(sum(t.seconds) FILTER (WHERE t.day >= _monday) / 60.0), 0)::integer,
         COALESCE(bool_or(t.day = _today), false),
         array_agg(DISTINCT t.day - (extract(isodow FROM t.day)::integer - 1))
    INTO _sessions, _minutes, _trained, _weeks
    FROM private.personal_training_days(p_user, _zone, _today - 1100, _today) AS t;
  -- Weeks in a row with training. This week counts once it has any; until then last week's
  -- streak is still alive.
  _week := CASE WHEN _monday = ANY (COALESCE(_weeks, '{}')) THEN _monday ELSE _monday - 7 END;
  WHILE _week = ANY (COALESCE(_weeks, '{}')) LOOP
    _streak := _streak + 1;
    _week := _week - 7;
  END LOOP;

  SELECT t.name, t.kind, t.day, t.seconds, t.at INTO _last
    FROM private.personal_training_days(p_user, _zone, _today - 1100, _today) AS t
   ORDER BY t.at DESC LIMIT 1;

  SELECT pw.name, pw.workout_type, pw.scheduled_date INTO _next
    FROM public.planned_workouts AS pw
   WHERE pw.user_id = p_user AND pw.scheduled_date >= _today AND pw.is_current
     AND NOT pw.is_completed AND NOT pw.is_skipped
   ORDER BY pw.scheduled_date, pw.sort_order, pw.id LIMIT 1;

  RETURN jsonb_build_object(
    'version', 1,
    -- Tells a tool that two keys belong to one account, and nothing more.
    'account', left(encode(sha256(convert_to('saker-personal-summary:' || p_user::text, 'UTF8')), 'hex'), 32),
    'date', _today,
    'time_zone', _zone,
    'nutrition', jsonb_build_object(
      'calories', round(_food.kcal::numeric),
      'calorie_target', _calorie_target,
      'calories_left', _calorie_target - round(_food.kcal::numeric),
      'protein_g', round(_food.protein::numeric, 1),
      'protein_target_g', round(_protein_target::numeric),
      'carbs_g', round(_food.carbs::numeric, 1),
      'carbs_target_g', round(_carbs_target::numeric),
      'fat_g', round(_food.fat::numeric, 1),
      'fat_target_g', round(_fat_target::numeric),
      'entries', _food.entries,
      'water_ml', (SELECT COALESCE(sum(w.amount_ml), 0)::integer FROM public.water_logs AS w
                    WHERE w.user_id = p_user AND w.logged_at >= _from AND w.logged_at < _until),
      'fasting_since', (SELECT f.start_time FROM public.fasting_sessions AS f
                         WHERE f.user_id = p_user AND f.end_time IS NULL
                         ORDER BY f.start_time DESC LIMIT 1)),
    'body', jsonb_build_object(
      'weight_kg', round(_weight_kg::numeric, 2),
      'weighed_at', _weight_at,
      'steps', _steps),
    'training', jsonb_build_object(
      'trained_today', _trained,
      'sessions_this_week', _sessions,
      'minutes_this_week', _minutes,
      'week_streak', _streak,
      'last', CASE WHEN _last.at IS NULL THEN NULL ELSE jsonb_build_object(
        'name', _last.name, 'type', _last.kind, 'date', _last.day,
        'minutes', round(_last.seconds / 60.0)) END,
      'next', CASE WHEN _next.scheduled_date IS NULL THEN NULL ELSE jsonb_build_object(
        'name', _next.name, 'type', _next.workout_type, 'date', _next.scheduled_date) END));
END;
$function$;

-- Every session of a person in a range of days: Saker's own workouts, and activities that hold
-- nothing from Garmin.
CREATE FUNCTION private.personal_training_days(p_user uuid, p_zone text, p_from date, p_to date)
RETURNS TABLE (day date, at timestamptz, seconds integer, name text, kind text)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(w.workout_date, (w.logged_at AT TIME ZONE p_zone)::date), w.logged_at,
         GREATEST(w.duration_seconds, 0), w.name, 'lifting'
    FROM public.workouts AS w
   WHERE w.user_id = p_user
     AND COALESCE(w.workout_date, (w.logged_at AT TIME ZONE p_zone)::date) BETWEEN p_from AND p_to
  UNION ALL
  SELECT (a.start_time AT TIME ZONE p_zone)::date, a.start_time,
         GREATEST(COALESCE(a.duration_seconds, 0), 0), COALESCE(NULLIF(a.name, ''), a.activity_type), a.activity_type
    FROM public.health_activities AS a
   WHERE a.user_id = p_user
     AND a.start_time >= (p_from::timestamp AT TIME ZONE p_zone)
     AND a.start_time < ((p_to + 1)::timestamp AT TIME ZONE p_zone)
     AND NOT private.activity_holds_garmin(a.source, a.summary, a.id)
$function$;

-- For the Saker API only: the summary for the key with this SHA-256, or null when there is no such
-- key or its account can no longer be used.
CREATE FUNCTION saker_semantic.personal_key_summary(p_key_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _key private.personal_access_keys%ROWTYPE;
BEGIN
  IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN NULL;
  END IF;
  SELECT k.* INTO _key FROM private.personal_access_keys AS k
    JOIN auth.users AS u ON u.id = k.user_id
   WHERE k.key_hash = p_key_hash
     AND u.deleted_at IS NULL
     AND (u.banned_until IS NULL OR u.banned_until <= now())
     AND NOT private.saker_account_deletion_blocks_access(k.user_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- Often enough to show "used today", without a write for every read.
  IF _key.last_used_at IS NULL OR _key.last_used_at < now() - interval '10 minutes' THEN
    UPDATE private.personal_access_keys AS k SET last_used_at = now() WHERE k.id = _key.id;
  END IF;
  RETURN private.personal_summary(_key.user_id);
END;
$function$;

REVOKE ALL ON FUNCTION private.personal_key_owner() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.activity_holds_garmin(text, jsonb, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.personal_training_days(uuid, text, date, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.personal_summary(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.list_personal_access_keys() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_personal_access_key(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.end_personal_access_key(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.personal_key_summary(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_personal_access_keys() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_personal_access_key(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.end_personal_access_key(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION saker_semantic.personal_key_summary(text) TO saker_semantic;

COMMENT ON TABLE private.personal_access_keys IS
  'Keys a person made so their own tools can read private.personal_summary. Holds hashes only.';

NOTIFY pgrst, 'reload schema';
COMMIT;
