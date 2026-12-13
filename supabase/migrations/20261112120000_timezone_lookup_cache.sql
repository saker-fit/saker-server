-- Forward only: progression reads stop scanning pg_timezone_names.
--
-- Production evidence (2026-11-11/12, project logs and pg_stat_statements):
-- public.get_personal_records() and public.get_my_progression(integer)
-- failed with 57014 (statement_timeout, 8 s for authenticated) at 21:48Z
-- (five calls at once), 22:41Z, 22:53Z, 23:13Z and 00:19Z. Data volume is
-- tiny (largest athlete: 813 exercise sets, 262 xp_events). No lock waits
-- were logged for those sessions (log_lock_waits on, deadlock_timeout 1 s)
-- and the recompute drains next to each failure finished in 0.01-0.15 s.
--
-- The cost is the time zone check. private.personal_records_for,
-- private.progression_user_timezone and private.passport_activity_match
-- each validated a zone with EXISTS (SELECT ... FROM
-- pg_catalog.pg_timezone_names WHERE name = ...). That view is a
-- set-returning function that cannot use an index: every call walks the
-- whole tz database. Measured on production: 783 ms the first time in a
-- backend (it opens and parses ~1,200 zone files) and 59 ms on every later
-- call. personal_records_for took 1,265 ms in a fresh backend and 68.5 ms
-- warm, of which 57 ms was the zone scan. get_my_progression pays it twice
-- (progression_user_timezone, then personal_records_for through
-- badge_inputs_for). PostgREST recycles idle pool connections, so app calls
-- often land on a fresh backend, and a burst of fresh backends reading the
-- zone files at once is what passed 8 s on the small instance.
--
-- Fix: the valid zone names are kept in private.timezone_names (primary key
-- lookup) and private.timezone_or_utc(text) answers the same question the
-- EXISTS did: the exact name if Postgres knows it, otherwise 'UTC'. The
-- three functions are replaced with identical bodies apart from that call.
-- RPC signatures, results, owners, grants and comments are unchanged
-- (CREATE OR REPLACE keeps the ACL).
--
-- The list is filled here and refreshed weekly by pg_cron
-- (saker-timezone-names-refresh) in case a Postgres upgrade ships new tzdata;
-- until then a brand-new zone name falls back to UTC, the same result an
-- unknown name already had. The refresh never empties the list.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
DECLARE
  v_src text;
BEGIN
  IF to_regprocedure('private.personal_records_for(uuid)') IS NULL
     OR to_regprocedure('private.progression_user_timezone(uuid)') IS NULL
     OR to_regprocedure('private.passport_activity_match(uuid,uuid,uuid,bigint,jsonb)') IS NULL
     OR to_regprocedure('private.health_activity_recording_method(text,jsonb)') IS NULL
     OR to_regprocedure('public.build_exercise_display_name(text,text)') IS NULL
  THEN
    RAISE EXCEPTION 'timezone lookup cache requires the progression migrations (20261111120000..120300)';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'private.personal_records_for(uuid)'::regprocedure;
  IF position('total_distance_year_m' IN v_src) = 0
     OR position('pg_timezone_names' IN v_src) = 0 THEN
    RAISE EXCEPTION 'personal_records_for is not the 20261111120000 definition';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'private.passport_activity_match(uuid,uuid,uuid,bigint,jsonb)'::regprocedure;
  IF position('activity_already_used' IN v_src) = 0
     OR position('pg_timezone_names' IN v_src) = 0 THEN
    RAISE EXCEPTION 'passport_activity_match is not the 20261111120000 definition';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'private.progression_user_timezone(uuid)'::regprocedure;
  IF position('pg_timezone_names' IN v_src) = 0 THEN
    RAISE EXCEPTION 'progression_user_timezone is not the 20261111120100 definition';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Zone list and lookup
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.timezone_names (
  name text PRIMARY KEY,
  refreshed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.timezone_names ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.timezone_names FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE private.timezone_names TO service_role;

COMMENT ON TABLE private.timezone_names IS
  'Names listed by pg_catalog.pg_timezone_names, kept as a table so a zone '
  'check is a primary-key lookup instead of a scan of the tz database. '
  'Refreshed weekly by private.refresh_timezone_names() (pg_cron '
  'saker-timezone-names-refresh). No client access.';

CREATE OR REPLACE FUNCTION private.refresh_timezone_names()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_names text[];
  v_changed integer;
BEGIN
  SELECT array_agg(DISTINCT z.name) INTO v_names FROM pg_catalog.pg_timezone_names AS z;
  -- A broken tz install must not turn every athlete's zone into UTC.
  IF coalesce(cardinality(v_names), 0) < 300 THEN
    RAISE EXCEPTION 'pg_timezone_names returned % names; zone list left unchanged',
      coalesce(cardinality(v_names), 0);
  END IF;

  WITH added AS (
    INSERT INTO private.timezone_names(name)
    SELECT n FROM unnest(v_names) AS n
    ON CONFLICT (name) DO NOTHING
    RETURNING 1
  ), removed AS (
    DELETE FROM private.timezone_names AS t
     WHERE t.name <> ALL (v_names)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM added) + (SELECT count(*) FROM removed) INTO v_changed;
  RETURN v_changed;
END;
$function$;

REVOKE ALL ON FUNCTION private.refresh_timezone_names() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.refresh_timezone_names() TO service_role;

COMMENT ON FUNCTION private.refresh_timezone_names() IS
  'Syncs private.timezone_names with pg_catalog.pg_timezone_names and returns '
  'the number of names added or removed. Refuses to run on an implausibly '
  'short zone list.';

CREATE OR REPLACE FUNCTION private.timezone_or_utc(p_name text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT coalesce(
    (SELECT z.name FROM private.timezone_names AS z WHERE z.name = p_name),
    'UTC');
$function$;

REVOKE ALL ON FUNCTION private.timezone_or_utc(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.timezone_or_utc(text) TO service_role;

COMMENT ON FUNCTION private.timezone_or_utc(text) IS
  'p_name when it is exactly a name in pg_timezone_names (via '
  'private.timezone_names), otherwise UTC. NULL gives UTC.';

SELECT private.refresh_timezone_names();

-- ---------------------------------------------------------------------------
-- Callers (bodies as in 20261111120000 / 20261111120100 except the zone check)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_user_timezone(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.timezone_or_utc((
    SELECT profile.timezone
      FROM public.user_profiles AS profile
     WHERE profile.id = p_user_id));
$function$;

CREATE OR REPLACE FUNCTION private.passport_activity_match(
  p_user_id uuid,
  p_participation_id uuid,
  p_event_instance_id uuid,
  p_linked_activity_id bigint,
  p_metrics_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_activity record;
  v_event record;
  v_reference numeric;
  v_event_tz text;
  v_activity_day date;
  v_evidence text;
BEGIN
  IF p_user_id IS NULL OR p_linked_activity_id IS NULL
     OR p_event_instance_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_linked_activity');
  END IF;

  SELECT h.id, h.user_id, h.start_time, h.duration_seconds, h.distance_m,
         h.source, h.manual_overrides, h.recording_method, h.summary
    INTO v_activity
    FROM public.health_activities AS h
   WHERE h.id = p_linked_activity_id;

  IF NOT FOUND OR v_activity.user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_not_owned');
  END IF;

  v_evidence := CASE
    WHEN coalesce(v_activity.manual_overrides, '{}'::jsonb) <> '{}'::jsonb
      THEN 'edited'
    WHEN pg_catalog.lower(coalesce(v_activity.source, 'manual'))
      IN ('manual', 'user') THEN 'manual'
    WHEN private.health_activity_recording_method(
      v_activity.recording_method, v_activity.summary) = 'manual' THEN 'manual'
    ELSE 'device'
  END;
  IF v_evidence <> 'device' THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'evidence_' || v_evidence);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.activity_performance_exclusions AS x
     WHERE x.user_id = p_user_id
       AND x.source_type = 'health_activity'
       AND x.source_id = p_linked_activity_id::text
       AND x.restored_at IS NULL
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_excluded');
  END IF;

  SELECT ei.date, ei.timezone_name, ei.canonical_distance_meters
    INTO v_event
    FROM public.event_instances AS ei
   WHERE ei.id = p_event_instance_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'event_missing');
  END IF;

  v_event_tz := private.timezone_or_utc(v_event.timezone_name);
  v_activity_day := (v_activity.start_time AT TIME ZONE v_event_tz)::date;
  -- One day either side absorbs time zone uncertainty and late-night starts.
  IF v_activity_day NOT BETWEEN v_event.date - 1 AND v_event.date + 1 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'date_outside_window');
  END IF;

  IF coalesce(v_activity.duration_seconds, 0) <= 0 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'missing_duration');
  END IF;

  -- The reference distance comes from the event row. A client-entered result
  -- distance is used only when the event has none, and it is bounded to the
  -- plausible race range.
  v_reference := nullif(v_event.canonical_distance_meters, 0);
  IF v_reference IS NULL
     AND jsonb_typeof(p_metrics_payload -> 'distanceMeters') = 'number' THEN
    v_reference := (p_metrics_payload ->> 'distanceMeters')::numeric;
  END IF;
  IF v_reference IS NULL OR v_reference < 400 OR v_reference > 400000 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_reference_distance');
  END IF;

  -- GPS overstates race distance more often than it understates it.
  IF coalesce(v_activity.distance_m, 0) < v_reference * 0.93
     OR coalesce(v_activity.distance_m, 0) > v_reference * 1.20 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'distance_outside_tolerance');
  END IF;

  -- One activity can back only one live verified entry (first saved wins).
  IF EXISTS (
    SELECT 1
      FROM public.user_event_participations AS other
     WHERE other.user_id = p_user_id
       AND other.linked_activity_id = p_linked_activity_id
       AND other.deleted_at IS NULL
       AND other.verification_status = 'verified'
       AND other.id IS DISTINCT FROM p_participation_id
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_already_used');
  END IF;

  RETURN jsonb_build_object(
    'matched', true,
    'reason', 'activity_matched',
    'activity_day', v_activity_day,
    'reference_distance_m', v_reference,
    'activity_distance_m', v_activity.distance_m
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.personal_records_for(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_exercises jsonb;
  v_cardio jsonb;
  v_timezone text;
  v_year_start timestamptz;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('exercise_records', '{}'::jsonb,
                              'cardio_records', '{}'::jsonb);
  END IF;

  v_timezone := private.timezone_or_utc((
    SELECT profile.timezone
      FROM public.user_profiles AS profile
     WHERE profile.id = p_user_id));
  v_year_start := pg_catalog.date_trunc(
    'year', pg_catalog.now() AT TIME ZONE v_timezone
  ) AT TIME ZONE v_timezone;

  WITH raw_sets AS (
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
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS weight_rank,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_weight_workout_id', best_weight_workout_id,
    'best_volume_kg', best_volume_kg,
    'best_volume_workout_id', best_volume_workout_id,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN weight_rank = 1 THEN workout_id END) AS best_weight_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN workout_id END) AS best_volume_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_activities AS (
    SELECT
      id,
      activity_type,
      distance_m,
      duration_seconds,
      start_time
    FROM public.health_activities
    WHERE user_id = p_user_id
      AND activity_type NOT IN ('strength_training', 'other')
  ),
  ranked_activities AS (
    SELECT
      raw_activities.*,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY distance_m DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS distance_rank,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY duration_seconds DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS duration_rank
    FROM raw_activities
  )
  SELECT COALESCE(jsonb_object_agg(activity_type, jsonb_build_object(
    'best_distance_m', best_distance_m,
    'best_distance_activity_id', best_distance_activity_id,
    'best_duration_s', best_duration_s,
    'best_duration_activity_id', best_duration_activity_id,
    'total_distance_m', total_distance_m,
    'activity_count', activity_count,
    'total_distance_year_m', total_distance_year_m,
    'activity_count_year', activity_count_year
  )), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      MAX(distance_m) AS best_distance_m,
      MAX(CASE WHEN distance_rank = 1 THEN id END) AS best_distance_activity_id,
      MAX(duration_seconds) AS best_duration_s,
      MAX(CASE WHEN duration_rank = 1 THEN id END) AS best_duration_activity_id,
      SUM(distance_m) AS total_distance_m,
      COUNT(*) AS activity_count,
      COALESCE(SUM(distance_m) FILTER (WHERE start_time >= v_year_start), 0)
        AS total_distance_year_m,
      COUNT(*) FILTER (WHERE start_time >= v_year_start) AS activity_count_year
    FROM ranked_activities
    GROUP BY activity_type
  ) sub;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- Weekly refresh
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $cron$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-timezone-names-refresh'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$cron$;

-- Sundays 04:23 UTC, clear of the 03:17 / 03:37 nightly jobs.
SELECT cron.schedule('saker-timezone-names-refresh', '23 4 * * 0',
  'select private.refresh_timezone_names();');

-- ---------------------------------------------------------------------------
-- Postcheck
-- ---------------------------------------------------------------------------
DO $postcheck$
BEGIN
  IF (SELECT count(*) FROM private.timezone_names) < 300
     OR NOT EXISTS (SELECT 1 FROM private.timezone_names WHERE name = 'America/Denver')
     OR private.timezone_or_utc('America/Denver') <> 'America/Denver'
     OR private.timezone_or_utc('Not/AZone') <> 'UTC'
     OR private.timezone_or_utc(NULL) <> 'UTC'
  THEN
    RAISE EXCEPTION 'timezone lookup cache postcheck failed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
     WHERE oid IN ('private.personal_records_for(uuid)'::regprocedure,
                   'private.progression_user_timezone(uuid)'::regprocedure,
                   'private.passport_activity_match(uuid,uuid,uuid,bigint,jsonb)'::regprocedure)
       AND position('pg_timezone_names' IN prosrc) > 0
  ) THEN
    RAISE EXCEPTION 'a progression function still scans pg_timezone_names';
  END IF;
  IF has_function_privilege('authenticated', 'private.personal_records_for(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.timezone_or_utc(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.refresh_timezone_names()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_personal_records()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_progression(integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_my_progression(integer)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'timezone lookup cache changed an RPC grant';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';

COMMIT;
