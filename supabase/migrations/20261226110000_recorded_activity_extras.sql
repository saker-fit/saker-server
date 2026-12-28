-- Forward only: calories, a strap's heart rate and trimming for runs recorded in Saker (SPEC-14).
--
-- What this adds
--   save_recorded_activity also stores calories, avg_hr, max_hr and pauses, and a heart rate stream.
--       Heart rate here comes from a Bluetooth strap the person connected to Saker. Heart rate from
--       Apple Health or Health Connect is still refused with a route.
--   save_my_activity_streams takes 'hr' for the source 'saker' only.
--   public.trim_recorded_activity(bigint, integer, integer)
--       the owner cuts the start or the end off a saved recording. What was cut is gone.
--
-- Additive: older app builds send none of the new fields and are not affected. No stored row changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- [[from, to], ...] in whole seconds from the start, in order.
CREATE FUNCTION private.saker_recording_pauses_valid(p_pauses jsonb, p_elapsed integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT CASE
    WHEN p_pauses IS NULL THEN true
    WHEN jsonb_typeof(p_pauses) <> 'array' OR octet_length(p_pauses::text) > 20000 THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_pauses) AS x(v)
       WHERE x.v::text !~ '^\[[0-9]{1,7}, [0-9]{1,7}\]$'
          OR CASE WHEN x.v::text ~ '^\[[0-9]{1,7}, [0-9]{1,7}\]$'
                  THEN (x.v ->> 0)::integer >= (x.v ->> 1)::integer
                       OR (x.v ->> 1)::integer > p_elapsed + 1
                  ELSE true END)
  END;
$function$;

-- As in 20261224100000, plus heart rate for a recording made in Saker.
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
                       AND NOT (e.k = 'hr' AND v_source = 'saker')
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
                           WHEN 'elev' THEN 20000 WHEN 'hr' THEN 250 ELSE 10000000 END
                           OR (e.k = 'hr' AND (x.v #>> '{}')::numeric < 30)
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

-- As in 20261224100000, plus calories, heart rate and pauses.
CREATE OR REPLACE FUNCTION public.save_recorded_activity(p_client_id uuid, p_activity jsonb, p_samples jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_external_id text := 'saker:' || p_client_id::text;
  v_fields jsonb;
  v_start timestamptz;
  v_seconds integer;
  v_elapsed integer;
  v_climb double precision;
  v_calories integer;
  v_avg_hr integer;
  v_max_hr integer;
  v_pauses jsonb := NULLIF(p_activity -> 'pauses', 'null'::jsonb);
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
    v_max_hr := (p_activity ->> 'max_hr')::integer;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format
    OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'A number or date is not valid.';
  END;
  IF v_seconds IS NULL OR v_seconds < 60 OR v_seconds > 604800
     OR COALESCE(v_elapsed, v_seconds) NOT BETWEEN v_seconds AND 1209600
     OR COALESCE(v_climb, 0) NOT BETWEEN 0 AND 50000
     OR v_max_hr NOT BETWEEN 30 AND 250
     OR NOT private.saker_recording_pauses_valid(v_pauses, COALESCE(v_elapsed, v_seconds))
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
    'elevation_gain_m', v_climb,
    'pauses', NULLIF(v_pauses, '[]'::jsonb)));
  v_calories := COALESCE((v_fields ->> 'calories')::integer, 0);
  v_avg_hr := (v_fields ->> 'avg_hr')::integer;
  v_max_hr := GREATEST(v_max_hr, v_avg_hr);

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
           -- The other app may have measured the calories; a strap's heart rate beats a wrist's.
           calories = CASE WHEN v_row.source = 'garmin' OR COALESCE(a.calories, 0) = 0 THEN v_calories
                           ELSE a.calories END,
           avg_hr = CASE WHEN v_row.source = 'garmin' OR v_avg_hr IS NOT NULL THEN v_avg_hr ELSE a.avg_hr END,
           max_hr = CASE WHEN v_row.source = 'garmin' OR v_avg_hr IS NOT NULL THEN v_max_hr ELSE a.max_hr END,
           hr_zone_data = CASE WHEN v_row.source = 'garmin' THEN NULL ELSE a.hr_zone_data END,
           summary = v_summary || pg_catalog.jsonb_build_object('replaced_source', v_row.source)
     WHERE a.id = v_row.id
    RETURNING * INTO v_row;
  ELSE
    INSERT INTO public.health_activities (
      user_id, external_id, activity_type, name, start_time, duration_seconds, distance_m, calories,
      avg_hr, max_hr, source, logged_at, summary)
    VALUES (v_uid, v_external_id, v_fields ->> 'activity_type', v_fields ->> 'name', v_start, v_seconds,
      (v_fields ->> 'distance_m')::double precision, v_calories, v_avg_hr, v_max_hr,
      'saker', pg_catalog.now(), v_summary)
    RETURNING * INTO v_row;
  END IF;

  IF jsonb_typeof(p_samples) = 'object' THEN
    PERFORM public.save_my_activity_streams(v_row.id, p_samples -> 'streams',
      COALESCE(p_samples -> 'laps', '[]'::jsonb));
  END IF;
  RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('status', 'saved');
END;
$function$;

-- Keeps the recording from second p_from to second p_to after its start.
CREATE FUNCTION public.trim_recorded_activity(p_activity_id bigint, p_from integer, p_to integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_row public.health_activities%ROWTYPE;
  v_streams jsonb;
  v_old_elapsed integer;
  v_elapsed integer := p_to - p_from;
  v_seconds integer;
  v_first integer;
  v_last integer;
  v_from_meters double precision;
  v_meters double precision;
  v_all_meters double precision;
  v_climb_share double precision;
  v_pauses jsonb;
  v_has_hr boolean;
  v_avg_hr integer;
  v_max_hr integer;
BEGIN
  IF v_uid IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.health_activities AS a
   WHERE a.id = p_activity_id AND a.user_id = v_uid
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;
  SELECT s.streams INTO v_streams FROM public.health_activity_streams AS s
   WHERE s.activity_id = p_activity_id AND s.source = 'saker'
     FOR UPDATE;
  IF v_row.source IS DISTINCT FROM 'saker' OR v_streams IS NULL THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023',
      DETAIL = 'Only an activity recorded in Saker, with its route, can be trimmed.';
  END IF;

  v_old_elapsed := GREATEST(v_row.duration_seconds,
    COALESCE((v_row.summary ->> 'elapsed_seconds')::integer, 0), (v_streams -> 't' ->> -1)::integer);
  IF p_from IS NULL OR p_to IS NULL OR p_from < 0 OR p_to > v_old_elapsed OR p_from >= p_to
     OR (p_from = 0 AND p_to = v_old_elapsed) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'That start or end is not in the activity.';
  END IF;

  SELECT min(x.ord), max(x.ord) INTO v_first, v_last
    FROM jsonb_array_elements_text(v_streams -> 't') WITH ORDINALITY AS x(v, ord)
   WHERE x.v::numeric BETWEEN p_from AND p_to;

  -- Time standing still or paused. Recordings from before pauses were kept: spread evenly.
  IF v_row.summary ? 'pauses' OR v_row.duration_seconds >= v_old_elapsed THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_array(q.a - p_from, q.b - p_from) ORDER BY q.a), '[]'::jsonb),
           v_elapsed - COALESCE(sum(q.b - q.a), 0)
      INTO v_pauses, v_seconds
      FROM (SELECT GREATEST((x.v ->> 0)::integer, p_from) AS a, LEAST((x.v ->> 1)::integer, p_to) AS b
              FROM jsonb_array_elements(COALESCE(v_row.summary -> 'pauses', '[]'::jsonb)) AS x(v)) AS q
     WHERE q.b > q.a;
  ELSE
    v_seconds := round(v_elapsed::numeric * v_row.duration_seconds / v_old_elapsed);
  END IF;
  IF v_seconds < 60 OR v_first IS NULL OR v_last <= v_first THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Keep at least one minute of the activity.';
  END IF;

  v_from_meters := COALESCE((v_streams -> 'dist' ->> (v_first - 1))::double precision, 0);
  v_meters := GREATEST(0, COALESCE((v_streams -> 'dist' ->> (v_last - 1))::double precision, 0) - v_from_meters);
  v_all_meters := COALESCE((v_streams -> 'dist' ->> -1)::double precision, 0);
  -- The app measured the climb better than these thinned-out heights can, so its number is shared out.
  SELECT sum(q.up) FILTER (WHERE q.ord > v_first AND q.ord <= v_last) / NULLIF(sum(q.up), 0) INTO v_climb_share
    FROM (SELECT x.ord, GREATEST(0, (x.v #>> '{}')::numeric
                   - lag((x.v #>> '{}')::numeric) OVER (ORDER BY x.ord))::double precision AS up
            FROM jsonb_array_elements(COALESCE(v_streams -> 'elev', '[]'::jsonb)) WITH ORDINALITY AS x(v, ord)) AS q;
  v_has_hr := v_streams ? 'hr';
  SELECT round(avg(x.v::numeric))::integer, max(x.v::numeric)::integer INTO v_avg_hr, v_max_hr
    FROM jsonb_array_elements_text(COALESCE(v_streams -> 'hr', '[]'::jsonb)) WITH ORDINALITY AS x(v, ord)
   WHERE x.ord BETWEEN v_first AND v_last;

  SELECT jsonb_object_agg(s.k, s.kept) INTO v_streams
    FROM (SELECT e.k, jsonb_agg(CASE
                   WHEN jsonb_typeof(x.v) <> 'number' THEN x.v
                   WHEN e.k = 't' THEN to_jsonb((x.v #>> '{}')::numeric - p_from)
                   WHEN e.k = 'dist' THEN to_jsonb(round(((x.v #>> '{}')::double precision - v_from_meters)::numeric, 1))
                   ELSE x.v END ORDER BY x.ord) AS kept
            FROM jsonb_each(v_streams) AS e(k, v), jsonb_array_elements(e.v) WITH ORDINALITY AS x(v, ord)
           WHERE x.ord BETWEEN v_first AND v_last
           GROUP BY e.k) AS s;

  UPDATE public.health_activities AS a
     SET start_time = a.start_time + pg_catalog.make_interval(secs => p_from),
         duration_seconds = v_seconds,
         distance_m = round(v_meters),
         calories = CASE WHEN v_all_meters > 0 THEN round(COALESCE(a.calories, 0) * v_meters / v_all_meters)
                         ELSE a.calories END,
         avg_hr = CASE WHEN v_has_hr THEN v_avg_hr ELSE a.avg_hr END,
         max_hr = CASE WHEN v_has_hr THEN v_max_hr ELSE a.max_hr END,
         hr_zone_data = NULL,
         summary = (a.summary - 'pauses') || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'elapsed_seconds', v_elapsed,
           'elevation_gain_m', CASE WHEN a.summary ? 'elevation_gain_m'
             THEN round(((a.summary ->> 'elevation_gain_m')::double precision
                         * COALESCE(v_climb_share, v_elapsed::double precision / v_old_elapsed))::numeric) END,
           'pauses', NULLIF(v_pauses, '[]'::jsonb),
           'trimmed', true))
   WHERE a.id = p_activity_id
  RETURNING * INTO v_row;
  -- Best efforts follow by trigger.
  UPDATE public.health_activity_streams AS s
     SET streams = v_streams, laps = '[]'::jsonb, updated_at = pg_catalog.now()
   WHERE s.activity_id = p_activity_id;
  RETURN pg_catalog.to_jsonb(v_row);
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_recording_pauses_valid(jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.trim_recorded_activity(bigint, integer, integer)
  FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.trim_recorded_activity(bigint, integer, integer) TO authenticated;

COMMENT ON FUNCTION public.save_recorded_activity(uuid, jsonb, jsonb) IS
  'Stores an activity the caller recorded with the phone''s GPS in Saker, with its route. Repeatable. Heart rate only from a strap connected to Saker.';
COMMENT ON FUNCTION public.trim_recorded_activity(bigint, integer, integer) IS
  'The owner cuts the start or end off an activity recorded in Saker. What was cut is deleted.';

COMMIT;
