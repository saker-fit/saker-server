-- SPEC-03 phase 1: type in a cardio activity, edit it, and delete any
-- activity so that a deleted import stays deleted.
--
-- Manual activities live in health_activities with source 'manual' and
-- external_id 'manual:<client uuid>' (the unique (user_id, external_id) key
-- makes a retried save idempotent). The provenance trigger derives
-- recording_method 'manual' from the summary, as for any other writer.
--
-- Deleting an imported activity leaves a tombstone in
-- health_activity_dismissals. A BEFORE INSERT trigger skips any later insert
-- or upsert of that external id (or of that FIT file hash) without an error,
-- so a device sync batch that still contains it succeeds, for every app build
-- and for the website's FIT upload. Restoring removes the tombstone.
--
-- Writes to the dismissals table go only through the two SECURITY DEFINER
-- functions below; clients can read their own rows. Direct deletes of
-- health_activities stay allowed as before (older builds use them).

-- ---------------------------------------------------------------------------
-- Dismissals
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.health_activity_dismissals (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  external_id text NOT NULL,
  source text,
  fit_file_hash text,
  activity_type text NOT NULL,
  name text NOT NULL,
  start_time timestamptz NOT NULL,
  duration_seconds integer,
  distance_m double precision,
  dismissed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, external_id),
  CONSTRAINT health_activity_dismissals_external_id_length
    CHECK (pg_catalog.char_length(external_id) BETWEEN 1 AND 512),
  CONSTRAINT health_activity_dismissals_name_length
    CHECK (pg_catalog.char_length(name) <= 200)
);

CREATE INDEX IF NOT EXISTS health_activity_dismissals_fit_hash
  ON public.health_activity_dismissals (user_id, fit_file_hash)
  WHERE fit_file_hash IS NOT NULL;

COMMENT ON TABLE public.health_activity_dismissals IS
  'Imported activities the owner deleted. A later sync or upload of the same external id or FIT file hash is skipped. Only enough to list them for Restore; no heart rate or route.';

ALTER TABLE public.health_activity_dismissals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.health_activity_dismissals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.health_activity_dismissals TO authenticated;
GRANT ALL ON TABLE public.health_activity_dismissals TO service_role;

DROP POLICY IF EXISTS health_activity_dismissals_select ON public.health_activity_dismissals;
CREATE POLICY health_activity_dismissals_select
  ON public.health_activity_dismissals
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS saker_live_account ON public.health_activity_dismissals;
CREATE POLICY saker_live_account
  ON public.health_activity_dismissals
  AS RESTRICTIVE
  TO authenticated
  USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));

-- ---------------------------------------------------------------------------
-- Skip trigger. Named to run after a_saker_account_write_barrier and before
-- health_activities_provenance (BEFORE triggers fire in name order).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.health_activity_dismissal_skip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.health_activity_dismissals AS d
    WHERE d.user_id = NEW.user_id
      AND (
        (NEW.external_id IS NOT NULL AND d.external_id = NEW.external_id)
        OR (NEW.fit_file_hash IS NOT NULL AND d.fit_file_hash = NEW.fit_file_hash)
      )
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.health_activity_dismissal_skip() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS b_health_activity_dismissal_skip ON public.health_activities;
CREATE TRIGGER b_health_activity_dismissal_skip
  BEFORE INSERT ON public.health_activities
  FOR EACH ROW EXECUTE FUNCTION private.health_activity_dismissal_skip();

-- ---------------------------------------------------------------------------
-- Shared validation for a manual activity. Returns the clean values or raises
-- 22023 with a DETAIL the app shows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.saker_manual_activity_fields(p_activity jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_type text;
  v_start timestamptz;
  v_duration integer;
  v_distance double precision;
  v_calories integer;
  v_avg_hr integer;
  v_effort integer;
  v_name text;
  v_notes text;
BEGIN
  IF p_activity IS NULL OR pg_catalog.jsonb_typeof(p_activity) <> 'object' THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The activity must be a JSON object.';
  END IF;
  IF pg_catalog.octet_length(p_activity::text) > 8192 THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The activity is too large.';
  END IF;

  v_type := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_activity ->> 'activity_type', '')));
  IF v_type NOT IN ('running', 'cycling', 'swimming', 'walking', 'hiking', 'rowing', 'elliptical', 'other') THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Choose an activity type.';
  END IF;

  BEGIN
    v_start := (p_activity ->> 'start_time')::timestamptz;
    v_duration := (p_activity ->> 'duration_seconds')::integer;
    v_distance := NULLIF(p_activity ->> 'distance_m', '')::double precision;
    v_calories := NULLIF(p_activity ->> 'calories', '')::integer;
    v_avg_hr := NULLIF(p_activity ->> 'avg_hr', '')::integer;
    v_effort := NULLIF(p_activity ->> 'perceived_effort', '')::integer;
  EXCEPTION WHEN invalid_text_representation OR invalid_datetime_format
    OR datetime_field_overflow OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'A number or date is not valid.';
  END;

  IF v_start IS NULL OR v_start > pg_catalog.now() + interval '5 minutes'
     OR v_start < timestamptz '2000-01-01 00:00:00+00' THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The start time can''t be in the future.';
  END IF;
  IF v_duration IS NULL OR v_duration < 60 OR v_duration > 86400 THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Duration must be between 1 minute and 24 hours.';
  END IF;
  IF v_distance IS NOT NULL AND (v_distance < 0 OR v_distance > 1000000 OR v_distance = 'NaN'::double precision) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Distance must be up to 1,000 km.';
  END IF;
  IF v_calories IS NOT NULL AND (v_calories < 0 OR v_calories > 20000) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Calories must be between 0 and 20,000.';
  END IF;
  IF v_avg_hr IS NOT NULL AND (v_avg_hr < 30 OR v_avg_hr > 250) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Average heart rate must be between 30 and 250.';
  END IF;
  IF v_effort IS NOT NULL AND (v_effort < 1 OR v_effort > 10) THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'Effort must be between 1 and 10.';
  END IF;

  v_name := pg_catalog.btrim(COALESCE(p_activity ->> 'name', ''));
  IF v_name = '' THEN
    v_name := 'Activity';
  END IF;
  IF pg_catalog.char_length(v_name) > 100 THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The name is too long.';
  END IF;
  v_notes := pg_catalog.btrim(COALESCE(p_activity ->> 'notes', ''));
  IF pg_catalog.char_length(v_notes) > 2000 THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'The notes are too long.';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'activity_type', v_type,
    'name', v_name,
    'start_time', v_start,
    'duration_seconds', v_duration,
    'distance_m', CASE WHEN v_type = 'other' THEN 0 ELSE COALESCE(v_distance, 0) END,
    'calories', v_calories,
    'avg_hr', v_avg_hr,
    'summary', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'provenance', pg_catalog.jsonb_build_object(
        'recording_method', 'manual',
        'origin_package', 'saker'
      ),
      'perceived_effort', v_effort,
      'notes', NULLIF(v_notes, '')
    ))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.saker_manual_activity_fields(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saker_manual_activity_fields(jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- Log, edit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_manual_activity(p_client_id uuid, p_activity jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_external_id text;
  v_fields jsonb;
  v_row public.health_activities;
  v_recent integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF p_client_id IS NULL THEN
    RAISE EXCEPTION 'Invalid activity.' USING ERRCODE = '22023', DETAIL = 'p_client_id is required.';
  END IF;
  v_external_id := 'manual:' || p_client_id::text;

  -- A retry returns the first save.
  SELECT * INTO v_row FROM public.health_activities AS a
  WHERE a.user_id = v_uid AND a.external_id = v_external_id;
  IF FOUND THEN
    RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('created', false);
  END IF;

  v_fields := public.saker_manual_activity_fields(p_activity);

  SELECT pg_catalog.count(*)::integer INTO v_recent
  FROM public.health_activities AS a
  WHERE a.user_id = v_uid
    AND a.source = 'manual'
    AND a.logged_at > pg_catalog.now() - interval '1 day';
  IF v_recent >= 50 THEN
    RAISE EXCEPTION 'You''ve added a lot of activities today. Try again later.'
      USING ERRCODE = 'PT429';
  END IF;

  INSERT INTO public.health_activities (
    user_id, external_id, activity_type, name, start_time, duration_seconds,
    distance_m, calories, avg_hr, source, logged_at, summary
  )
  VALUES (
    v_uid,
    v_external_id,
    v_fields ->> 'activity_type',
    v_fields ->> 'name',
    (v_fields ->> 'start_time')::timestamptz,
    (v_fields ->> 'duration_seconds')::integer,
    (v_fields ->> 'distance_m')::double precision,
    (v_fields ->> 'calories')::integer,
    (v_fields ->> 'avg_hr')::integer,
    'manual',
    pg_catalog.now(),
    v_fields -> 'summary'
  )
  ON CONFLICT (user_id, external_id) DO NOTHING
  RETURNING * INTO v_row;

  IF v_row.id IS NULL THEN
    SELECT * INTO v_row FROM public.health_activities AS a
    WHERE a.user_id = v_uid AND a.external_id = v_external_id;
    RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('created', false);
  END IF;
  RETURN pg_catalog.to_jsonb(v_row) || pg_catalog.jsonb_build_object('created', true);
END;
$$;

REVOKE ALL ON FUNCTION public.log_manual_activity(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_manual_activity(uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_manual_activity(p_activity_id bigint, p_activity jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_fields jsonb;
  v_row public.health_activities;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.health_activities AS a
  WHERE a.id = p_activity_id AND a.user_id = v_uid
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.source IS DISTINCT FROM 'manual' THEN
    RAISE EXCEPTION 'Only activities you entered can be edited.' USING ERRCODE = '42501';
  END IF;

  v_fields := public.saker_manual_activity_fields(p_activity);

  UPDATE public.health_activities AS a
  SET activity_type = v_fields ->> 'activity_type',
      name = v_fields ->> 'name',
      start_time = (v_fields ->> 'start_time')::timestamptz,
      duration_seconds = (v_fields ->> 'duration_seconds')::integer,
      distance_m = (v_fields ->> 'distance_m')::double precision,
      calories = (v_fields ->> 'calories')::integer,
      avg_hr = (v_fields ->> 'avg_hr')::integer,
      summary = v_fields -> 'summary'
  WHERE a.id = p_activity_id AND a.user_id = v_uid
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.update_manual_activity(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_manual_activity(bigint, jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- Delete and its impact
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.health_activity_delete_impact(p_activity_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.health_activities AS a
    WHERE a.id = p_activity_id AND a.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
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
END;
$$;

REVOKE ALL ON FUNCTION public.health_activity_delete_impact(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.health_activity_delete_impact(bigint) TO authenticated;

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
  -- manual entry has nothing to come back from.
  IF v_row.source IS DISTINCT FROM 'manual' THEN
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

REVOKE ALL ON FUNCTION public.delete_health_activity(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_health_activity(bigint) TO authenticated;

-- ---------------------------------------------------------------------------
-- Restore
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_dismissed_health_activities()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(d) - 'user_id' ORDER BY d.dismissed_at DESC), '[]'::jsonb)
  FROM (
    SELECT *
    FROM public.health_activity_dismissals AS x
    WHERE x.user_id = (SELECT auth.uid())
    ORDER BY x.dismissed_at DESC
    LIMIT 200
  ) AS d;
$$;

REVOKE ALL ON FUNCTION public.list_dismissed_health_activities() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_dismissed_health_activities() TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_dismissed_health_activity(p_external_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.health_activity_dismissals AS d
  WHERE d.user_id = v_uid AND d.external_id = p_external_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN pg_catalog.jsonb_build_object('restored', v_count > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.restore_dismissed_health_activity(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_dismissed_health_activity(text) TO authenticated;

NOTIFY pgrst, 'reload schema';
