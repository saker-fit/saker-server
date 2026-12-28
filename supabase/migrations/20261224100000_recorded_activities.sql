-- Forward only: runs, walks, hikes and rides recorded with the phone's own GPS in Saker.
--
-- What this adds
--   source 'saker' in health_activities and health_activity_streams, with external_id
--   'saker:<client uuid>'.
--   public.save_recorded_activity(uuid, jsonb, jsonb)
--       the app stores one finished recording: the activity and its route in one step. Safe to
--       repeat: the phone keeps the recording until this has answered.
--
-- One run is one row (SPEC-06, SPEC-13), whichever copy arrives first
--   * Garmin and the phone's recording: the watch's copy stays, in the same row, so its id, post
--     and plan link stay. When the phone recorded clearly more of the run, the phone's stays.
--   * Health Connect / Apple Health and the recording: the recording stays, and the app fills heart
--     rate from the phone's readings.
--   * A manual entry is left alone.
--   Two copies are the same run when their times overlap by 80% of the shorter one: nobody runs
--   twice at the same moment, so the distances don't have to agree.
--
-- Replaced functions (the changes are small and marked by 'saker')
--   saker_semantic.garmin_upsert_activity, public.save_my_activity_streams,
--   public.delete_health_activity, private.health_activities_drop_phone_streams.
--
-- Additive: older app builds do not call the new function.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.health_activity_streams
  DROP CONSTRAINT health_activity_streams_source_check,
  ADD CONSTRAINT health_activity_streams_source_check
    CHECK (source IN ('garmin', 'apple_health', 'health_connect', 'saker'));

-- Whether a recording and another copy are the same outing. Watches and phones name a slow run or
-- a walk differently, so everything on foot counts as one kind.
CREATE FUNCTION private.saker_recording_same_run(
  p_a_type text, p_a_start timestamptz, p_a_seconds integer,
  p_b_type text, p_b_start timestamptz, p_b_seconds integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT COALESCE(
    (p_a_type = p_b_type OR (p_a_type IN ('running', 'walking', 'hiking')
                         AND p_b_type IN ('running', 'walking', 'hiking')))
    AND LEAST(p_a_seconds, p_b_seconds) > 0
    AND extract(epoch FROM
          LEAST(p_a_start + pg_catalog.make_interval(secs => p_a_seconds),
                p_b_start + pg_catalog.make_interval(secs => p_b_seconds))
          - GREATEST(p_a_start, p_b_start)) >= 0.80 * LEAST(p_a_seconds, p_b_seconds), false);
$function$;

-- Whether the recording holds clearly more of the run than the other copy: past the difference
-- two devices always have (50 m or 8%).
CREATE FUNCTION private.saker_recording_is_fuller(
  p_distance double precision, p_seconds integer,
  p_other_distance double precision, p_other_seconds integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN COALESCE(p_distance, 0) > 0 AND COALESCE(p_other_distance, 0) > 0
      THEN p_distance - p_other_distance > GREATEST(50, p_distance * 0.08)
    ELSE COALESCE(p_distance, 0) > 0 AND COALESCE(p_seconds, 0) > COALESCE(p_other_seconds, 0) * 1.25
  END;
$function$;

-- A Health Connect / Apple Health copy of a recorded run is skipped.
CREATE FUNCTION private.health_activities_skip_recorded_duplicates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF EXISTS (
       SELECT 1 FROM public.health_activities AS r
        WHERE r.user_id = NEW.user_id
          AND r.source = 'saker'
          AND r.external_id IS DISTINCT FROM NEW.external_id
          AND r.start_time BETWEEN NEW.start_time - interval '24 hours' AND NEW.start_time + interval '24 hours'
          AND private.saker_recording_same_run(
                r.activity_type, r.start_time, r.duration_seconds,
                NEW.activity_type, NEW.start_time, NEW.duration_seconds)) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER health_activities_skip_recorded_duplicates
  BEFORE INSERT ON public.health_activities
  FOR EACH ROW WHEN (NEW.source IN ('health_connect', 'apple_health'))
  EXECUTE FUNCTION private.health_activities_skip_recorded_duplicates();

-- As before, but a recorded route stays until Garmin's own samples replace it: Garmin sends the
-- activity first and its samples later, or never.
CREATE OR REPLACE FUNCTION private.health_activities_drop_phone_streams()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM public.health_activity_streams AS s
   WHERE s.activity_id = NEW.id AND s.source NOT IN ('garmin', 'saker');
  IF FOUND THEN
    DELETE FROM private.activity_best_efforts AS e WHERE e.activity_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$function$;

-- Unchanged but for the saker source.
CREATE OR REPLACE FUNCTION public.save_my_activity_streams(p_activity_id bigint, p_streams jsonb, p_laps jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_source text;
  v_points integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  -- The row lock keeps Garmin from taking the activity over halfway.
  SELECT ha.source INTO v_source FROM public.health_activities AS ha
   WHERE ha.id = p_activity_id AND ha.user_id = v_caller
     FOR UPDATE;
  IF NOT FOUND OR v_source NOT IN ('apple_health', 'health_connect', 'saker') THEN
    RAISE EXCEPTION 'Not a phone activity of the caller' USING ERRCODE = '42501';
  END IF;

  -- Each step is checked before the next one relies on it.
  IF jsonb_typeof(p_streams) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_laps) IS DISTINCT FROM 'array'
     OR octet_length(p_streams::text) + octet_length(p_laps::text) > 1048576
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v)
                 WHERE e.k NOT IN ('t', 'dist', 'speed', 'elev', 'lat', 'lng')
                    OR jsonb_typeof(e.v) <> 'array')
     OR NOT p_streams ?& ARRAY['t', 'dist'] THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;
  v_points := jsonb_array_length(p_streams -> 't');
  IF v_points NOT BETWEEN 2 AND 5000
     OR jsonb_array_length(p_laps) > 500
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v)
                 WHERE jsonb_array_length(e.v) <> v_points)
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v), jsonb_array_elements(e.v) AS x(v)
                 WHERE CASE jsonb_typeof(x.v)
                         WHEN 'null' THEN e.k = 't'
                         WHEN 'number' THEN abs((x.v #>> '{}')::numeric) > CASE e.k
                           WHEN 'lat' THEN 90 WHEN 'lng' THEN 180 WHEN 'speed' THEN 200
                           WHEN 'elev' THEN 20000 ELSE 10000000 END
                         ELSE true END) THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1
               FROM (SELECT (x.v #>> '{}')::numeric AS s,
                            lag((x.v #>> '{}')::numeric, 1, -1) OVER (ORDER BY x.ord) AS before
                       FROM jsonb_array_elements(p_streams -> 't') WITH ORDINALITY AS x(v, ord)) AS q
              WHERE q.s <= q.before)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_laps) AS l(v)
                 WHERE CASE WHEN jsonb_typeof(l.v) <> 'object' THEN true
                            ELSE EXISTS (SELECT 1 FROM jsonb_each(l.v) AS f(k, v)
                                          WHERE f.k NOT IN ('index', 'start_offset_s', 'duration_s',
                                                            'distance_m', 'avg_speed_mps')
                                             OR jsonb_typeof(f.v) NOT IN ('number', 'null')) END) THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.health_activity_streams AS s (activity_id, user_id, source, streams, laps, updated_at)
  VALUES (p_activity_id, v_caller, v_source, p_streams, p_laps, now())
  ON CONFLICT (activity_id) DO UPDATE
     SET source = EXCLUDED.source, streams = EXCLUDED.streams, laps = EXCLUDED.laps,
         updated_at = EXCLUDED.updated_at
   WHERE s.user_id = EXCLUDED.user_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_health_activity(p_activity_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.health_activities;
  v_impact jsonb;
  v_dismissed boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.health_activities AS a
  WHERE a.id = p_activity_id AND a.user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;

  v_impact := pg_catalog.jsonb_build_object(
    'has_post', EXISTS (
      SELECT 1 FROM public.user_posts AS p
      WHERE p.activity_id = p_activity_id AND p.user_id = v_uid
    ),
    'completes_planned_workout', EXISTS (
      SELECT 1 FROM public.planned_workouts AS pw
      WHERE pw.completed_health_activity_id = p_activity_id AND pw.user_id = v_uid
    ),
    'linked_passport_entry', EXISTS (
      SELECT 1 FROM public.user_event_participations AS uep
      WHERE uep.linked_activity_id = p_activity_id AND uep.user_id = v_uid
    )
  );

  -- An import gets a tombstone so the next sync does not bring it back. A
  -- manual entry or a run recorded in Saker has nothing to come back from.
  IF v_row.source IS NULL OR v_row.source NOT IN ('manual', 'saker') THEN
    INSERT INTO public.health_activity_dismissals (
      user_id, external_id, source, fit_file_hash, activity_type, name,
      start_time, duration_seconds, distance_m
    )
    VALUES (
      v_uid,
      COALESCE(NULLIF(v_row.external_id, ''), 'activity:' || v_row.id::text),
      v_row.source,
      v_row.fit_file_hash,
      v_row.activity_type,
      pg_catalog.left(v_row.name, 200),
      v_row.start_time,
      v_row.duration_seconds,
      v_row.distance_m
    )
    ON CONFLICT (user_id, external_id) DO UPDATE
      SET dismissed_at = pg_catalog.now(),
          fit_file_hash = COALESCE(EXCLUDED.fit_file_hash, public.health_activity_dismissals.fit_file_hash);
    v_dismissed := true;
  END IF;

  DELETE FROM public.health_activities AS a
  WHERE a.id = p_activity_id AND a.user_id = v_uid;

  RETURN v_impact || pg_catalog.jsonb_build_object(
    'deleted', true,
    'dismissed', v_dismissed
  );
END;
$$;

-- As in 20261220100000, plus the rules above for a run recorded in Saker.
CREATE OR REPLACE FUNCTION saker_semantic.garmin_upsert_activity(
  p_garmin_user_id text, p_activity jsonb, p_streams jsonb, p_laps jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid;
  v_garmin_id text := p_activity ->> 'activity_id';
  v_external_id text;
  v_type text := COALESCE(NULLIF(p_activity ->> 'activity_type', ''), 'other');
  v_name text := LEFT(COALESCE(NULLIF(btrim(p_activity ->> 'name'), ''), 'Activity'), 200);
  v_start timestamptz := (p_activity ->> 'start_time')::timestamptz;
  v_seconds integer := GREATEST(0, LEAST(COALESCE((p_activity ->> 'duration_seconds')::numeric, 0), 604800))::integer;
  v_distance double precision := GREATEST(0, COALESCE((p_activity ->> 'distance_m')::double precision, 0));
  v_calories integer := GREATEST(0, LEAST(COALESCE((p_activity ->> 'calories')::numeric, 0), 50000))::integer;
  v_avg_hr integer := NULLIF(LEAST(GREATEST(COALESCE((p_activity ->> 'avg_hr')::numeric, 0), 0), 250)::integer, 0);
  v_max_hr integer := NULLIF(LEAST(GREATEST(COALESCE((p_activity ->> 'max_hr')::numeric, 0), 0), 250)::integer, 0);
  v_summary jsonb := CASE WHEN jsonb_typeof(p_activity -> 'summary') = 'object'
                          THEN p_activity -> 'summary' ELSE '{}'::jsonb END;
  v_row public.health_activities%ROWTYPE;
  v_status text;
  v_id bigint;
  v_workout bigint;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF v_garmin_id IS NULL OR v_garmin_id !~ '^[0-9A-Za-z_-]{1,64}$' OR v_start IS NULL THEN
    RAISE EXCEPTION 'Invalid Garmin activity.' USING ERRCODE = '22023';
  END IF;
  v_user := private.saker_garmin_account_for_push(p_garmin_user_id);
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unlinked', 'activity_id', NULL);
  END IF;
  v_external_id := 'garmin:' || v_garmin_id;
  v_summary := v_summary || pg_catalog.jsonb_build_object('recording_method', 'garmin',
    'garmin_activity_id', v_garmin_id);
  IF v_avg_hr IS NOT NULL THEN v_summary := v_summary || pg_catalog.jsonb_build_object('avg_hr_bpm', v_avg_hr); END IF;
  IF v_max_hr IS NOT NULL THEN v_summary := v_summary || pg_catalog.jsonb_build_object('max_hr_bpm', v_max_hr); END IF;

  -- Lifting: the Saker workout is the record; Garmin only fills its heart rate.
  IF v_type = 'strength_training' THEN
    UPDATE public.workouts AS w
       SET average_hr = COALESCE(w.average_hr, v_avg_hr),
           max_hr = COALESCE(w.max_hr, v_max_hr),
           hr_source = COALESCE(w.hr_source, 'garmin'),
           hr_source_name = COALESCE(w.hr_source_name, 'Garmin')
     WHERE w.id = (
       SELECT w2.id FROM public.workouts AS w2
        WHERE w2.user_id = v_user
          AND w2.logged_at BETWEEN v_start - interval '1 hour' AND v_start + interval '12 hours'
          AND private.saker_activities_same_session(
                w2.logged_at - pg_catalog.make_interval(secs => GREATEST(w2.duration_seconds, 0)),
                w2.duration_seconds, NULL, v_start, v_seconds, NULL)
        ORDER BY abs(extract(epoch FROM (w2.logged_at - pg_catalog.make_interval(secs => GREATEST(w2.duration_seconds, 0))) - v_start))
        LIMIT 1)
    RETURNING w.id INTO v_workout;
    RETURN pg_catalog.jsonb_build_object(
      'status', CASE WHEN v_workout IS NULL THEN 'strength_unmatched' ELSE 'strength_attached' END,
      'activity_id', NULL);
  END IF;

  SELECT * INTO v_row FROM public.health_activities AS a
   WHERE a.user_id = v_user AND a.external_id = v_external_id;
  IF FOUND THEN
    UPDATE public.health_activities AS a
       SET activity_type = CASE WHEN a.manual_overrides ? 'activity_type' THEN a.activity_type ELSE v_type END,
           name = CASE WHEN a.manual_overrides ? 'name' THEN a.name ELSE v_name END,
           start_time = v_start,
           duration_seconds = v_seconds,
           distance_m = v_distance,
           calories = v_calories,
           avg_hr = COALESCE(v_avg_hr, a.avg_hr),
           max_hr = COALESCE(v_max_hr, a.max_hr),
           summary = a.summary || v_summary
     WHERE a.id = v_row.id;
    v_id := v_row.id;
    v_status := 'updated';
  ELSE
    -- An existing row for the same session from another source?
    SELECT * INTO v_row FROM public.health_activities AS a
     WHERE a.user_id = v_user
       AND a.source IS DISTINCT FROM 'garmin'
       AND a.start_time BETWEEN v_start - interval '6 hours' AND v_start + interval '6 hours'
       AND CASE WHEN a.source = 'saker' THEN private.saker_recording_same_run(
                       a.activity_type, a.start_time, a.duration_seconds, v_type, v_start, v_seconds)
                ELSE private.saker_activity_kinds_match(a.activity_type, v_type)
                     AND private.saker_activities_same_session(
                       a.start_time, a.duration_seconds, a.distance_m, v_start, v_seconds, v_distance) END
     ORDER BY (a.source = 'manual') DESC, abs(extract(epoch FROM a.start_time - v_start))
     LIMIT 1;
    IF FOUND AND v_row.source = 'manual' THEN
      -- Entered in Saker: keep what was typed, fill blanks only.
      UPDATE public.health_activities AS a
         SET avg_hr = COALESCE(a.avg_hr, v_avg_hr),
             max_hr = COALESCE(a.max_hr, v_max_hr),
             distance_m = CASE WHEN COALESCE(a.distance_m, 0) > 0 THEN a.distance_m ELSE v_distance END,
             calories = CASE WHEN COALESCE(a.calories, 0) > 0 THEN a.calories ELSE v_calories END,
             summary = pg_catalog.jsonb_build_object('garmin_activity_id', v_garmin_id) || a.summary
       WHERE a.id = v_row.id;
      v_id := v_row.id;
      v_status := 'kept_manual';
    ELSIF FOUND AND v_row.source = 'saker' AND private.saker_recording_is_fuller(
            v_row.distance_m, v_row.duration_seconds, v_distance, v_seconds) THEN
      -- The phone recorded clearly more of this run than the watch: it stays as it is.
      RETURN pg_catalog.jsonb_build_object('status', 'kept_recording', 'activity_id', v_row.id);
    ELSIF FOUND THEN
      -- Recorded with the phone / Health Connect / Apple Health / file copy: Garmin takes the row over in place.
      UPDATE public.health_activities AS a
         SET external_id = v_external_id,
             source = 'garmin',
             activity_type = CASE WHEN a.manual_overrides ? 'activity_type' THEN a.activity_type ELSE v_type END,
             name = CASE WHEN a.manual_overrides ? 'name' THEN a.name ELSE v_name END,
             start_time = v_start,
             duration_seconds = v_seconds,
             distance_m = v_distance,
             calories = v_calories,
             avg_hr = COALESCE(v_avg_hr, a.avg_hr),
             max_hr = COALESCE(v_max_hr, a.max_hr),
             summary = a.summary || v_summary || pg_catalog.jsonb_build_object(
               'replaced_source', a.source, 'replaced_external_id', a.external_id)
       WHERE a.id = v_row.id;
      v_id := v_row.id;
      v_status := 'merged';
    ELSE
      INSERT INTO public.health_activities (
        user_id, external_id, activity_type, name, start_time, duration_seconds, distance_m,
        calories, avg_hr, max_hr, source, summary)
      VALUES (v_user, v_external_id, v_type, v_name, v_start, v_seconds, v_distance,
        v_calories, v_avg_hr, v_max_hr, 'garmin', v_summary)
      RETURNING id INTO v_id;
      v_status := 'inserted';
    END IF;
  END IF;

  -- The person deleted this activity before: b_health_activity_dismissal_skip
  -- dropped the insert, so there is no row to hang samples on.
  IF v_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'dismissed');
  END IF;

  IF jsonb_typeof(p_streams) = 'object' AND p_streams <> '{}'::jsonb THEN
    INSERT INTO public.health_activity_streams AS s (activity_id, user_id, source, streams, laps, updated_at)
    VALUES (v_id, v_user, 'garmin', p_streams,
      CASE WHEN jsonb_typeof(p_laps) = 'array' THEN p_laps ELSE '[]'::jsonb END, pg_catalog.now())
    ON CONFLICT (activity_id) DO UPDATE
       SET source = EXCLUDED.source, streams = EXCLUDED.streams, laps = EXCLUDED.laps, updated_at = EXCLUDED.updated_at
     WHERE s.user_id = EXCLUDED.user_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object('status', v_status, 'activity_id', v_id);
END;
$function$;

-- p_activity: the fields of log_manual_activity, plus elapsed_seconds and elevation_gain_m.
-- p_samples: {"streams": ..., "laps": ...} as save_my_activity_streams takes them, or null.
-- Returns the row, plus "status": "saved", "exists" (a repeated call) or "watch" (Garmin's copy of
-- the run was here already and stays).
CREATE FUNCTION public.save_recorded_activity(p_client_id uuid, p_activity jsonb, p_samples jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_external_id text := 'saker:' || p_client_id::text;
  v_fields jsonb;
  v_start timestamptz;
  v_seconds integer;
  v_elapsed integer;
  v_climb double precision;
  v_summary jsonb;
  v_row public.health_activities%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_client_id IS NULL OR jsonb_typeof(p_activity) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The activity must be a JSON object.';
  END IF;
  -- One save at a time for each person: two phones, or a retry while the first is still running.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('save_recorded_activity:' || v_uid::text, 0));

  -- Saved before; maybe Garmin has taken the row over since.
  SELECT * INTO v_row FROM public.health_activities AS a
   WHERE a.user_id = v_uid
     AND (a.external_id = v_external_id
          OR (a.source = 'garmin' AND a.summary ->> 'replaced_external_id' = v_external_id))
   LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('status', 'exists');
  END IF;

  BEGIN
    v_start := (p_activity ->> 'start_time')::timestamptz;
    v_seconds := (p_activity ->> 'duration_seconds')::integer;
    v_elapsed := (p_activity ->> 'elapsed_seconds')::integer;
    v_climb := (p_activity ->> 'elevation_gain_m')::double precision;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format
    OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'A number or date is not valid.';
  END;
  IF v_seconds IS NULL OR v_seconds < 60 OR v_seconds > 604800
     OR COALESCE(v_elapsed, v_seconds) NOT BETWEEN v_seconds AND 1209600
     OR COALESCE(v_climb, 0) NOT BETWEEN 0 AND 50000
     OR lower(btrim(COALESCE(p_activity ->> 'activity_type', ''))) NOT IN ('running', 'walking', 'hiking', 'cycling')
     OR (p_samples IS NOT NULL AND jsonb_typeof(p_samples) NOT IN ('object', 'null')) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The recording is not valid.';
  END IF;
  -- A phone whose clock runs ahead must not lose the run. A typed-in activity stops at 24 hours;
  -- a recorded one may be longer.
  v_start := LEAST(v_start, pg_catalog.now() - pg_catalog.make_interval(secs => v_seconds));
  v_fields := public.saker_manual_activity_fields(p_activity
    || pg_catalog.jsonb_build_object('start_time', v_start, 'duration_seconds', LEAST(v_seconds, 86400)));
  v_summary := (v_fields -> 'summary') || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'provenance', pg_catalog.jsonb_build_object('recording_method', 'active', 'origin_package', 'saker'),
    'elapsed_seconds', v_elapsed,
    'elevation_gain_m', v_climb));

  IF (SELECT pg_catalog.count(*) FROM public.health_activities AS a
       WHERE a.user_id = v_uid AND a.source = 'saker'
         AND a.logged_at > pg_catalog.now() - interval '1 day') >= 50 THEN
    RAISE EXCEPTION 'You''ve added a lot of activities today. Try again later.' USING ERRCODE = 'PT429';
  END IF;

  -- The watch may have been first: the phone had no signal, or was saved later.
  SELECT * INTO v_row FROM public.health_activities AS a
   WHERE a.user_id = v_uid
     AND a.source IN ('garmin', 'health_connect', 'apple_health')
     AND a.start_time BETWEEN v_start - interval '24 hours' AND v_start + interval '24 hours'
     AND private.saker_recording_same_run(v_fields ->> 'activity_type', v_start, v_seconds,
           a.activity_type, a.start_time, a.duration_seconds)
   ORDER BY (a.source = 'garmin') DESC, abs(extract(epoch FROM a.start_time - v_start))
   LIMIT 1
     FOR UPDATE;
  IF FOUND AND v_row.source = 'garmin' AND NOT private.saker_recording_is_fuller(
       (v_fields ->> 'distance_m')::double precision, v_seconds, v_row.distance_m, v_row.duration_seconds) THEN
    RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('status', 'watch');
  END IF;

  IF FOUND THEN
    -- Nothing of Garmin's stays in a row that now says Saker (its agreement treats them apart).
    DELETE FROM public.health_activity_streams AS s WHERE s.activity_id = v_row.id;
    DELETE FROM private.activity_best_efforts AS e WHERE e.activity_id = v_row.id;
    UPDATE public.health_activities AS a
       SET external_id = v_external_id,
           source = 'saker',
           activity_type = v_fields ->> 'activity_type',
           name = v_fields ->> 'name',
           start_time = v_start,
           duration_seconds = v_seconds,
           distance_m = (v_fields ->> 'distance_m')::double precision,
           calories = CASE WHEN v_row.source = 'garmin' THEN 0 ELSE a.calories END,
           avg_hr = CASE WHEN v_row.source = 'garmin' THEN NULL ELSE a.avg_hr END,
           max_hr = CASE WHEN v_row.source = 'garmin' THEN NULL ELSE a.max_hr END,
           hr_zone_data = CASE WHEN v_row.source = 'garmin' THEN NULL ELSE a.hr_zone_data END,
           summary = v_summary || pg_catalog.jsonb_build_object('replaced_source', v_row.source)
     WHERE a.id = v_row.id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.health_activities (
      user_id, external_id, activity_type, name, start_time, duration_seconds, distance_m, calories,
      source, logged_at, summary)
    VALUES (v_uid, v_external_id, v_fields ->> 'activity_type', v_fields ->> 'name', v_start, v_seconds,
      (v_fields ->> 'distance_m')::double precision, 0, 'saker', pg_catalog.now(), v_summary)
    RETURNING * INTO v_row;
  END IF;

  IF jsonb_typeof(p_samples) = 'object' THEN
    PERFORM public.save_my_activity_streams(v_row.id, p_samples -> 'streams',
      COALESCE(p_samples -> 'laps', '[]'::jsonb));
  END IF;
  RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('status', 'saved');
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_recording_same_run(text, timestamptz, integer, text, timestamptz, integer)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_recording_is_fuller(double precision, integer, double precision, integer)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.health_activities_skip_recorded_duplicates()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.save_recorded_activity(uuid, jsonb, jsonb)
  FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.save_recorded_activity(uuid, jsonb, jsonb) TO authenticated;

COMMENT ON FUNCTION public.save_recorded_activity(uuid, jsonb, jsonb) IS
  'Stores an activity the caller recorded with the phone''s GPS in Saker, with its route. Repeatable. Never heart rate.';

COMMIT;
