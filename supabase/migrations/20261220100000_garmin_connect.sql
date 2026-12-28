-- Forward only: Garmin Connect (Developer Program, Starter tier) and data source rules.
--
-- What this adds
--   private.garmin_connections        one row per Saker account linked to a Garmin account.
--                                     Tokens are AES-256-GCM ciphertext made by the Saker API
--                                     (key GARMIN_TOKEN_KEY on Render only); the database never
--                                     sees a usable token.
--   private.garmin_oauth_states       PKCE state for a connect that is in progress (15 minutes).
--   private.garmin_workout_pushes     which planned workout was sent to which Garmin workout and
--                                     calendar day, so a resend replaces instead of duplicating.
--   public.garmin_daily_metrics       Garmin's daily numbers (steps, resting HR, sleep, sleep
--                                     score, HRV, Body Battery, stress, VO2 max). Owner reads only.
--   public.health_activity_streams    per-activity samples (HR, speed, distance, position,
--                                     elevation, cadence, power) and laps. Owner reads only.
--   public.health_daily_summaries.metric_sources
--                                     which source each daily number came from.
--
-- Data source rules (docs/specs/SPEC-06_GARMIN_AND_DATA_SOURCES.md)
--   Trust order: entered in Saker (manual) > Garmin direct > Health Connect / Apple Health.
--   * Activities: one real activity is one row. A Garmin activity that matches an existing
--     Health Connect / Apple Health row (same kind, start within 2 minutes, or 80% overlap with
--     similar distance) takes that row over in place, so its id, posts and plan links stay. A
--     matching manual row is kept as entered; Garmin only fills blanks and adds its samples.
--     A Health Connect / Apple Health insert that matches a Garmin row is skipped (trigger
--     health_activities_skip_garmin_duplicates).
--   * Lifting: the Saker workout is the record. A Garmin strength activity never becomes a
--     health activity; it fills average/max heart rate on the Saker workout it overlaps.
--   * Daily numbers: one source per number per day, never summed. A Garmin value replaces the
--     Health Connect / Apple Health value for that number on that day (trigger
--     health_daily_summaries_apply_garmin), whichever arrives first.
--
-- Access
--   * The Saker API connects as saker_semantic, which has no USAGE on public or private, so it
--     gets SECURITY DEFINER functions in schema saker_semantic, EXECUTE granted to saker_semantic
--     only, each also checking its caller (private.saker_garmin_require_api_role).
--   * Clients read their own garmin_daily_metrics and health_activity_streams rows and their own
--     link status (public.get_my_garmin_status()). No client writes any of the new tables.
--
-- Account data
--   Every new table references auth.users ON DELETE CASCADE (streams also cascade from their
--   activity), so account deletion and activity deletion remove them.
--
-- Additive: older app builds ignore the new tables and column; the triggers only act when a
-- Garmin row exists, which no older build can create.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- Private tables ----------------------------------------------------------------------------

CREATE TABLE private.garmin_connections (
  user_id            uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  garmin_user_id     text NOT NULL UNIQUE CHECK (garmin_user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  access_token_enc   text NOT NULL CHECK (access_token_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  refresh_token_enc  text NOT NULL CHECK (refresh_token_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  access_expires_at  timestamptz NOT NULL,
  refresh_expires_at timestamptz,
  permissions        text[] NOT NULL DEFAULT '{}'::text[],
  connected_at       timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  last_push_at       timestamptz
);

CREATE TABLE private.garmin_oauth_states (
  state_hash    text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  user_id       uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  verifier_enc  text NOT NULL CHECK (verifier_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX garmin_oauth_states_user_id_idx ON private.garmin_oauth_states (user_id);
CREATE INDEX garmin_oauth_states_expires_at_idx ON private.garmin_oauth_states (expires_at);

-- No foreign key to planned_workouts on purpose: when a planned workout is deleted the row has
-- to outlive it so the API can delete the Garmin copy on the next send.
CREATE TABLE private.garmin_workout_pushes (
  user_id             uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  planned_workout_id  bigint NOT NULL,
  scheduled_date      date NOT NULL,
  garmin_workout_id   bigint NOT NULL,
  garmin_schedule_id  bigint,
  content_hash        text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  pushed_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, planned_workout_id, scheduled_date)
);
CREATE INDEX garmin_workout_pushes_user_date_idx
  ON private.garmin_workout_pushes (user_id, scheduled_date);

ALTER TABLE private.garmin_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.garmin_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.garmin_workout_pushes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.garmin_connections, private.garmin_oauth_states,
  private.garmin_workout_pushes FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Public tables (owner read only) -----------------------------------------------------------

CREATE TABLE public.garmin_daily_metrics (
  user_id                 uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  calendar_date           date NOT NULL,
  steps                   integer CHECK (steps IS NULL OR steps BETWEEN 0 AND 500000),
  distance_m              double precision CHECK (distance_m IS NULL OR distance_m >= 0),
  active_kcal             integer CHECK (active_kcal IS NULL OR active_kcal BETWEEN 0 AND 50000),
  bmr_kcal                integer CHECK (bmr_kcal IS NULL OR bmr_kcal BETWEEN 0 AND 50000),
  resting_hr              integer CHECK (resting_hr IS NULL OR resting_hr BETWEEN 20 AND 250),
  avg_stress              integer CHECK (avg_stress IS NULL OR avg_stress BETWEEN 0 AND 100),
  max_stress              integer CHECK (max_stress IS NULL OR max_stress BETWEEN 0 AND 100),
  body_battery_high       integer CHECK (body_battery_high IS NULL OR body_battery_high BETWEEN 0 AND 100),
  body_battery_low        integer CHECK (body_battery_low IS NULL OR body_battery_low BETWEEN 0 AND 100),
  body_battery_charged    integer CHECK (body_battery_charged IS NULL OR body_battery_charged BETWEEN 0 AND 100),
  body_battery_drained    integer CHECK (body_battery_drained IS NULL OR body_battery_drained BETWEEN 0 AND 100),
  sleep_seconds           integer CHECK (sleep_seconds IS NULL OR sleep_seconds BETWEEN 0 AND 86400),
  sleep_deep_seconds      integer CHECK (sleep_deep_seconds IS NULL OR sleep_deep_seconds BETWEEN 0 AND 86400),
  sleep_light_seconds     integer CHECK (sleep_light_seconds IS NULL OR sleep_light_seconds BETWEEN 0 AND 86400),
  sleep_rem_seconds       integer CHECK (sleep_rem_seconds IS NULL OR sleep_rem_seconds BETWEEN 0 AND 86400),
  sleep_awake_seconds     integer CHECK (sleep_awake_seconds IS NULL OR sleep_awake_seconds BETWEEN 0 AND 86400),
  sleep_score             integer CHECK (sleep_score IS NULL OR sleep_score BETWEEN 0 AND 100),
  sleep_start             timestamptz,
  sleep_end               timestamptz,
  hrv_last_night_avg      integer CHECK (hrv_last_night_avg IS NULL OR hrv_last_night_avg BETWEEN 0 AND 400),
  hrv_last_night_5min_high integer CHECK (hrv_last_night_5min_high IS NULL OR hrv_last_night_5min_high BETWEEN 0 AND 400),
  vo2max                  double precision CHECK (vo2max IS NULL OR vo2max BETWEEN 0 AND 100),
  vo2max_cycling          double precision CHECK (vo2max_cycling IS NULL OR vo2max_cycling BETWEEN 0 AND 100),
  fitness_age             integer CHECK (fitness_age IS NULL OR fitness_age BETWEEN 0 AND 120),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, calendar_date)
);

CREATE TABLE public.health_activity_streams (
  activity_id  bigint PRIMARY KEY REFERENCES public.health_activities (id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  source       text NOT NULL CHECK (source IN ('garmin')),
  streams      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(streams) = 'object'),
  laps         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(laps) = 'array'),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT health_activity_streams_size_check
    CHECK (pg_column_size(streams) + pg_column_size(laps) <= 1048576)
);
CREATE INDEX health_activity_streams_user_id_idx ON public.health_activity_streams (user_id);

ALTER TABLE public.garmin_daily_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.health_activity_streams ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.garmin_daily_metrics, public.health_activity_streams
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT SELECT ON TABLE public.garmin_daily_metrics, public.health_activity_streams TO authenticated;

CREATE POLICY garmin_daily_metrics_select_own ON public.garmin_daily_metrics
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY health_activity_streams_select_own ON public.health_activity_streams
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

ALTER TABLE public.health_daily_summaries
  ADD COLUMN IF NOT EXISTS metric_sources jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Helpers (private) -------------------------------------------------------------------------

CREATE FUNCTION private.saker_garmin_require_api_role()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_role text := pg_catalog.current_setting('role', true);
  v_caller text := CASE WHEN v_role IS NULL OR v_role IN ('', 'none')
                        THEN session_user::text ELSE v_role END;
BEGIN
  IF v_caller IS DISTINCT FROM 'saker_semantic' THEN
    RAISE EXCEPTION 'Garmin functions are reserved for the Saker API role.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

-- Kinds that count as the same activity. 'other' matches nothing but 'other'.
CREATE FUNCTION private.saker_activity_kinds_match(p_a text, p_b text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT COALESCE(p_a, 'other') = COALESCE(p_b, 'other')
      OR (COALESCE(p_a, '') IN ('walking', 'hiking') AND COALESCE(p_b, '') IN ('walking', 'hiking'));
$function$;

-- Same real activity: start within 2 minutes and end within 2 minutes, or at least 80% of the
-- shorter one overlaps and the distances agree within max(50 m, 8%) (or one has no distance).
-- The same tolerances as HealthConnectService._areDuplicateActivityRecords in the app.
CREATE FUNCTION private.saker_activities_same_session(
  p_a_start timestamptz, p_a_seconds integer, p_a_distance double precision,
  p_b_start timestamptz, p_b_seconds integer, p_b_distance double precision)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $function$
DECLARE
  v_a_end timestamptz := p_a_start + pg_catalog.make_interval(secs => GREATEST(COALESCE(p_a_seconds, 0), 0));
  v_b_end timestamptz := p_b_start + pg_catalog.make_interval(secs => GREATEST(COALESCE(p_b_seconds, 0), 0));
  v_overlap double precision;
  v_shorter double precision;
  v_max_distance double precision;
BEGIN
  IF p_a_start IS NULL OR p_b_start IS NULL THEN
    RETURN false;
  END IF;
  IF abs(extract(epoch FROM p_a_start - p_b_start)) <= 120
     AND abs(extract(epoch FROM v_a_end - v_b_end)) <= 120 THEN
    RETURN true;
  END IF;
  v_overlap := extract(epoch FROM LEAST(v_a_end, v_b_end) - GREATEST(p_a_start, p_b_start));
  v_shorter := GREATEST(1, LEAST(COALESCE(p_a_seconds, 0), COALESCE(p_b_seconds, 0)));
  IF v_overlap <= 0 OR v_overlap / v_shorter < 0.80 THEN
    RETURN false;
  END IF;
  IF COALESCE(p_a_distance, 0) <= 0 OR COALESCE(p_b_distance, 0) <= 0 THEN
    RETURN true;
  END IF;
  v_max_distance := GREATEST(p_a_distance, p_b_distance);
  RETURN abs(p_a_distance - p_b_distance) <= GREATEST(50.0, v_max_distance * 0.08);
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_garmin_require_api_role() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_activity_kinds_match(text, text) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_activities_same_session(timestamptz, integer, double precision, timestamptz, integer, double precision)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Triggers: the data source rules -----------------------------------------------------------

-- A Health Connect / Apple Health insert that is a copy of a Garmin activity is skipped.
CREATE FUNCTION private.health_activities_skip_garmin_duplicates()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF NEW.source IN ('health_connect', 'apple_health') AND EXISTS (
       SELECT 1 FROM public.health_activities AS g
        WHERE g.user_id = NEW.user_id
          AND g.source = 'garmin'
          AND g.start_time BETWEEN NEW.start_time - interval '6 hours' AND NEW.start_time + interval '6 hours'
          AND private.saker_activity_kinds_match(g.activity_type, NEW.activity_type)
          AND private.saker_activities_same_session(
                g.start_time, g.duration_seconds, g.distance_m,
                NEW.start_time, NEW.duration_seconds, NEW.distance_m)) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.health_activities_skip_garmin_duplicates() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

CREATE TRIGGER health_activities_skip_garmin_duplicates
  BEFORE INSERT ON public.health_activities
  FOR EACH ROW EXECUTE FUNCTION private.health_activities_skip_garmin_duplicates();

-- Garmin's daily numbers replace Health Connect / Apple Health numbers on the same day.
-- A row the app marks source = 'manual' keeps what was entered.
CREATE FUNCTION private.health_daily_summaries_apply_garmin()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  g public.garmin_daily_metrics%ROWTYPE;
  v_sources jsonb := '{}'::jsonb;
BEGIN
  IF NEW.source IS NOT DISTINCT FROM 'manual' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO g FROM public.garmin_daily_metrics AS m
   WHERE m.user_id = NEW.user_id AND m.calendar_date = NEW.summary_date;
  IF NOT FOUND THEN
    NEW.metric_sources := COALESCE(NEW.metric_sources, '{}'::jsonb) - 'steps' - 'resting_hr'
      - 'sleep_seconds' - 'hrv_rmssd' - 'active_calories' - 'total_calories';
    RETURN NEW;
  END IF;
  IF COALESCE(g.steps, 0) > 0 THEN
    NEW.steps := g.steps; v_sources := v_sources || '{"steps":"garmin"}';
  END IF;
  IF COALESCE(g.resting_hr, 0) > 0 THEN
    NEW.resting_hr := g.resting_hr; v_sources := v_sources || '{"resting_hr":"garmin"}';
  END IF;
  IF COALESCE(g.sleep_seconds, 0) > 0 THEN
    NEW.sleep_seconds := g.sleep_seconds; v_sources := v_sources || '{"sleep_seconds":"garmin"}';
  END IF;
  IF COALESCE(g.hrv_last_night_avg, 0) > 0 THEN
    NEW.hrv_rmssd := g.hrv_last_night_avg; v_sources := v_sources || '{"hrv_rmssd":"garmin"}';
  END IF;
  IF COALESCE(g.active_kcal, 0) > 0 THEN
    NEW.active_calories := g.active_kcal; v_sources := v_sources || '{"active_calories":"garmin"}';
  END IF;
  IF COALESCE(g.active_kcal, 0) + COALESCE(g.bmr_kcal, 0) > 0 AND COALESCE(g.bmr_kcal, 0) > 0 THEN
    NEW.total_calories := COALESCE(g.active_kcal, 0) + g.bmr_kcal;
    v_sources := v_sources || '{"total_calories":"garmin"}';
  END IF;
  NEW.metric_sources := COALESCE(NEW.metric_sources, '{}'::jsonb) || v_sources;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.health_daily_summaries_apply_garmin() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

CREATE TRIGGER health_daily_summaries_apply_garmin
  BEFORE INSERT OR UPDATE ON public.health_daily_summaries
  FOR EACH ROW EXECUTE FUNCTION private.health_daily_summaries_apply_garmin();

-- Client read: the caller's own link status -------------------------------------------------

CREATE FUNCTION public.get_my_garmin_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_row private.garmin_connections%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM private.garmin_connections AS c WHERE c.user_id = v_user;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('linked', false);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'linked', true,
    'permissions', pg_catalog.to_jsonb(v_row.permissions),
    'connected_at', v_row.connected_at,
    'last_push_at', v_row.last_push_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.get_my_garmin_status() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_my_garmin_status() TO authenticated;

-- Saker API surface (role saker_semantic only) ----------------------------------------------

CREATE FUNCTION saker_semantic.garmin_begin_link(p_user_id uuid, p_state_hash text, p_verifier_enc text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RAISE EXCEPTION 'Unknown account.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM private.garmin_oauth_states AS s
   WHERE s.user_id = p_user_id OR s.expires_at < pg_catalog.now();
  INSERT INTO private.garmin_oauth_states (state_hash, user_id, verifier_enc, expires_at)
  VALUES (p_state_hash, p_user_id, p_verifier_enc, pg_catalog.now() + interval '15 minutes');
END;
$function$;

-- Returns the account and PKCE verifier once; a used or expired state returns no row.
CREATE FUNCTION saker_semantic.garmin_consume_link(p_state_hash text)
RETURNS TABLE (user_id uuid, verifier_enc text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  RETURN QUERY
    DELETE FROM private.garmin_oauth_states AS s
     WHERE s.state_hash = p_state_hash AND s.expires_at >= pg_catalog.now()
    RETURNING s.user_id, s.verifier_enc;
END;
$function$;

-- Links (or relinks) an account. A Garmin account can be linked to one Saker account; linking
-- it again from another Saker account moves it. Returns {"status": "linked" | "moved"}.
CREATE FUNCTION saker_semantic.garmin_save_connection(
  p_user_id uuid, p_garmin_user_id text, p_access_enc text, p_refresh_enc text,
  p_access_expires_at timestamptz, p_refresh_expires_at timestamptz, p_permissions text[])
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_moved integer;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RAISE EXCEPTION 'Unknown account.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM private.garmin_connections AS c
   WHERE c.garmin_user_id = p_garmin_user_id AND c.user_id <> p_user_id;
  GET DIAGNOSTICS v_moved = ROW_COUNT;
  INSERT INTO private.garmin_connections AS c (
    user_id, garmin_user_id, access_token_enc, refresh_token_enc, access_expires_at,
    refresh_expires_at, permissions)
  VALUES (p_user_id, p_garmin_user_id, p_access_enc, p_refresh_enc, p_access_expires_at,
    p_refresh_expires_at, COALESCE(p_permissions, '{}'::text[]))
  ON CONFLICT (user_id) DO UPDATE
     SET garmin_user_id = EXCLUDED.garmin_user_id,
         access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc,
         access_expires_at = EXCLUDED.access_expires_at,
         refresh_expires_at = EXCLUDED.refresh_expires_at,
         permissions = EXCLUDED.permissions,
         connected_at = CASE WHEN c.garmin_user_id = EXCLUDED.garmin_user_id
                             THEN c.connected_at ELSE pg_catalog.now() END,
         updated_at = pg_catalog.now();
  RETURN pg_catalog.jsonb_build_object('status', CASE WHEN v_moved > 0 THEN 'moved' ELSE 'linked' END);
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_get_connection(p_user_id uuid)
RETURNS TABLE (garmin_user_id text, access_token_enc text, refresh_token_enc text,
               access_expires_at timestamptz, refresh_expires_at timestamptz,
               permissions text[], connected_at timestamptz, last_push_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  RETURN QUERY
    SELECT c.garmin_user_id, c.access_token_enc, c.refresh_token_enc, c.access_expires_at,
           c.refresh_expires_at, c.permissions, c.connected_at, c.last_push_at
      FROM private.garmin_connections AS c WHERE c.user_id = p_user_id;
END;
$function$;

-- Stores refreshed tokens, only if the row still holds the refresh token they replace (a
-- concurrent refresh by another request wins; the caller then rereads).
CREATE FUNCTION saker_semantic.garmin_update_tokens(
  p_user_id uuid, p_previous_refresh_enc text, p_access_enc text, p_refresh_enc text,
  p_access_expires_at timestamptz, p_refresh_expires_at timestamptz)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_rows integer;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  UPDATE private.garmin_connections AS c
     SET access_token_enc = p_access_enc,
         refresh_token_enc = p_refresh_enc,
         access_expires_at = p_access_expires_at,
         refresh_expires_at = p_refresh_expires_at,
         updated_at = pg_catalog.now()
   WHERE c.user_id = p_user_id AND c.refresh_token_enc = p_previous_refresh_enc;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

-- Disconnect from Saker, or Garmin's deregistration. Returns the Garmin user id removed.
CREATE FUNCTION saker_semantic.garmin_delete_connection(p_user_id uuid, p_garmin_user_id text)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_removed text;
  v_user uuid;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  DELETE FROM private.garmin_connections AS c
   WHERE (p_user_id IS NOT NULL AND c.user_id = p_user_id)
      OR (p_user_id IS NULL AND c.garmin_user_id = p_garmin_user_id)
  RETURNING c.garmin_user_id, c.user_id INTO v_removed, v_user;
  IF v_user IS NOT NULL THEN
    DELETE FROM private.garmin_workout_pushes AS p WHERE p.user_id = v_user;
  END IF;
  RETURN v_removed;
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_set_permissions(p_garmin_user_id text, p_permissions text[])
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_rows integer;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  UPDATE private.garmin_connections AS c
     SET permissions = COALESCE(p_permissions, '{}'::text[]), updated_at = pg_catalog.now()
   WHERE c.garmin_user_id = p_garmin_user_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

-- Resolves a pushed Garmin user id to the linked Saker account and notes the push time.
CREATE FUNCTION private.saker_garmin_account_for_push(p_garmin_user_id text)
RETURNS uuid LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  v_user uuid;
BEGIN
  UPDATE private.garmin_connections AS c
     SET last_push_at = pg_catalog.now()
   WHERE c.garmin_user_id = p_garmin_user_id
  RETURNING c.user_id INTO v_user;
  RETURN v_user;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_garmin_account_for_push(text) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- One Garmin activity (summary, and samples/laps when the details push carries them).
-- p_activity keys: activity_id (Garmin id), activity_type (Saker kind), name, start_time,
-- duration_seconds, distance_m, calories, avg_hr, max_hr, summary (object).
-- Returns {"status": "unlinked" | "dismissed" | "inserted" | "updated" | "merged" | "kept_manual"
--          | "strength_attached" | "strength_unmatched", "activity_id": bigint | null}.
CREATE FUNCTION saker_semantic.garmin_upsert_activity(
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
       AND private.saker_activity_kinds_match(a.activity_type, v_type)
       AND private.saker_activities_same_session(
             a.start_time, a.duration_seconds, a.distance_m, v_start, v_seconds, v_distance)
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
    ELSIF FOUND THEN
      -- Health Connect / Apple Health / file copy: Garmin takes the row over in place.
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
       SET streams = EXCLUDED.streams, laps = EXCLUDED.laps, updated_at = EXCLUDED.updated_at
     WHERE s.user_id = EXCLUDED.user_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object('status', v_status, 'activity_id', v_id);
END;
$function$;

-- One Garmin daily push (dailies, sleeps, hrv, userMetrics or stressDetails) for one day.
-- Only the keys present are changed. Returns {"status": "unlinked" | "applied"}.
CREATE FUNCTION saker_semantic.garmin_upsert_daily(
  p_garmin_user_id text, p_calendar_date date, p_metrics jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid;
  m public.garmin_daily_metrics%ROWTYPE;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF p_calendar_date IS NULL OR jsonb_typeof(p_metrics) IS DISTINCT FROM 'object'
     OR p_calendar_date > (pg_catalog.now() + interval '2 days')::date THEN
    RAISE EXCEPTION 'Invalid Garmin daily summary.' USING ERRCODE = '22023';
  END IF;
  v_user := private.saker_garmin_account_for_push(p_garmin_user_id);
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unlinked');
  END IF;
  m := pg_catalog.jsonb_populate_record(NULL::public.garmin_daily_metrics,
         p_metrics || pg_catalog.jsonb_build_object('user_id', v_user, 'calendar_date', p_calendar_date));

  INSERT INTO public.garmin_daily_metrics AS t (
    user_id, calendar_date, steps, distance_m, active_kcal, bmr_kcal, resting_hr, avg_stress,
    max_stress, body_battery_high, body_battery_low, body_battery_charged, body_battery_drained,
    sleep_seconds, sleep_deep_seconds, sleep_light_seconds, sleep_rem_seconds, sleep_awake_seconds,
    sleep_score, sleep_start, sleep_end, hrv_last_night_avg, hrv_last_night_5min_high, vo2max,
    vo2max_cycling, fitness_age, updated_at)
  VALUES (
    v_user, p_calendar_date, m.steps, m.distance_m, m.active_kcal, m.bmr_kcal, m.resting_hr,
    m.avg_stress, m.max_stress, m.body_battery_high, m.body_battery_low, m.body_battery_charged,
    m.body_battery_drained, m.sleep_seconds, m.sleep_deep_seconds, m.sleep_light_seconds,
    m.sleep_rem_seconds, m.sleep_awake_seconds, m.sleep_score, m.sleep_start, m.sleep_end,
    m.hrv_last_night_avg, m.hrv_last_night_5min_high, m.vo2max, m.vo2max_cycling, m.fitness_age,
    pg_catalog.now())
  ON CONFLICT (user_id, calendar_date) DO UPDATE SET
    steps = COALESCE(EXCLUDED.steps, t.steps),
    distance_m = COALESCE(EXCLUDED.distance_m, t.distance_m),
    active_kcal = COALESCE(EXCLUDED.active_kcal, t.active_kcal),
    bmr_kcal = COALESCE(EXCLUDED.bmr_kcal, t.bmr_kcal),
    resting_hr = COALESCE(EXCLUDED.resting_hr, t.resting_hr),
    avg_stress = COALESCE(EXCLUDED.avg_stress, t.avg_stress),
    max_stress = COALESCE(EXCLUDED.max_stress, t.max_stress),
    body_battery_high = COALESCE(EXCLUDED.body_battery_high, t.body_battery_high),
    body_battery_low = COALESCE(EXCLUDED.body_battery_low, t.body_battery_low),
    body_battery_charged = COALESCE(EXCLUDED.body_battery_charged, t.body_battery_charged),
    body_battery_drained = COALESCE(EXCLUDED.body_battery_drained, t.body_battery_drained),
    sleep_seconds = COALESCE(EXCLUDED.sleep_seconds, t.sleep_seconds),
    sleep_deep_seconds = COALESCE(EXCLUDED.sleep_deep_seconds, t.sleep_deep_seconds),
    sleep_light_seconds = COALESCE(EXCLUDED.sleep_light_seconds, t.sleep_light_seconds),
    sleep_rem_seconds = COALESCE(EXCLUDED.sleep_rem_seconds, t.sleep_rem_seconds),
    sleep_awake_seconds = COALESCE(EXCLUDED.sleep_awake_seconds, t.sleep_awake_seconds),
    sleep_score = COALESCE(EXCLUDED.sleep_score, t.sleep_score),
    sleep_start = COALESCE(EXCLUDED.sleep_start, t.sleep_start),
    sleep_end = COALESCE(EXCLUDED.sleep_end, t.sleep_end),
    hrv_last_night_avg = COALESCE(EXCLUDED.hrv_last_night_avg, t.hrv_last_night_avg),
    hrv_last_night_5min_high = COALESCE(EXCLUDED.hrv_last_night_5min_high, t.hrv_last_night_5min_high),
    vo2max = COALESCE(EXCLUDED.vo2max, t.vo2max),
    vo2max_cycling = COALESCE(EXCLUDED.vo2max_cycling, t.vo2max_cycling),
    fitness_age = COALESCE(EXCLUDED.fitness_age, t.fitness_age),
    updated_at = EXCLUDED.updated_at;

  -- Make the daily summary row pick the Garmin numbers up (trigger
  -- health_daily_summaries_apply_garmin does the choosing).
  INSERT INTO public.health_daily_summaries AS d (user_id, summary_date, source)
  VALUES (v_user, p_calendar_date, 'garmin')
  ON CONFLICT (user_id, summary_date) DO UPDATE SET updated_at = pg_catalog.now();

  RETURN pg_catalog.jsonb_build_object('status', 'applied');
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_list_pushes(p_user_id uuid, p_from date, p_to date)
RETURNS TABLE (planned_workout_id bigint, scheduled_date date, garmin_workout_id bigint,
               garmin_schedule_id bigint, content_hash text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  RETURN QUERY
    SELECT p.planned_workout_id, p.scheduled_date, p.garmin_workout_id, p.garmin_schedule_id,
           p.content_hash
      FROM private.garmin_workout_pushes AS p
     WHERE p.user_id = p_user_id AND p.scheduled_date BETWEEN p_from AND p_to;
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_record_push(
  p_user_id uuid, p_planned_workout_id bigint, p_scheduled_date date,
  p_garmin_workout_id bigint, p_garmin_schedule_id bigint, p_content_hash text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  INSERT INTO private.garmin_workout_pushes AS p (
    user_id, planned_workout_id, scheduled_date, garmin_workout_id, garmin_schedule_id,
    content_hash, pushed_at)
  VALUES (p_user_id, p_planned_workout_id, p_scheduled_date, p_garmin_workout_id,
    p_garmin_schedule_id, p_content_hash, pg_catalog.now())
  ON CONFLICT (user_id, planned_workout_id, scheduled_date) DO UPDATE
     SET garmin_workout_id = EXCLUDED.garmin_workout_id,
         garmin_schedule_id = EXCLUDED.garmin_schedule_id,
         content_hash = EXCLUDED.content_hash,
         pushed_at = EXCLUDED.pushed_at;
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_forget_push(
  p_user_id uuid, p_planned_workout_id bigint, p_scheduled_date date)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  DELETE FROM private.garmin_workout_pushes AS p
   WHERE p.user_id = p_user_id AND p.planned_workout_id = p_planned_workout_id
     AND p.scheduled_date = p_scheduled_date;
END;
$function$;

-- Owner reads through the Saker API (ADR-0005: the app reaches the backend through the API).
CREATE FUNCTION saker_semantic.garmin_status(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_row private.garmin_connections%ROWTYPE;
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  SELECT * INTO v_row FROM private.garmin_connections AS c WHERE c.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('linked', false);
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'linked', true,
    'permissions', pg_catalog.to_jsonb(v_row.permissions),
    'connected_at', v_row.connected_at,
    'last_push_at', v_row.last_push_at);
END;
$function$;

CREATE FUNCTION saker_semantic.garmin_daily_metrics(p_user_id uuid, p_from date, p_to date)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 92 THEN
    RAISE EXCEPTION 'Invalid date range.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT pg_catalog.to_jsonb(m) - 'user_id'
      FROM public.garmin_daily_metrics AS m
     WHERE m.user_id = p_user_id AND m.calendar_date BETWEEN p_from AND p_to
     ORDER BY m.calendar_date;
END;
$function$;

-- The caller's own activity samples and laps, or NULL.
CREATE FUNCTION saker_semantic.activity_streams(p_user_id uuid, p_activity_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  RETURN (
    SELECT pg_catalog.jsonb_build_object('source', s.source, 'streams', s.streams,
             'laps', s.laps, 'updated_at', s.updated_at)
      FROM public.health_activity_streams AS s
     WHERE s.activity_id = p_activity_id AND s.user_id = p_user_id);
END;
$function$;

DO $grants$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'saker_semantic.garmin_begin_link(uuid,text,text)',
    'saker_semantic.garmin_consume_link(text)',
    'saker_semantic.garmin_save_connection(uuid,text,text,text,timestamptz,timestamptz,text[])',
    'saker_semantic.garmin_get_connection(uuid)',
    'saker_semantic.garmin_update_tokens(uuid,text,text,text,timestamptz,timestamptz)',
    'saker_semantic.garmin_delete_connection(uuid,text)',
    'saker_semantic.garmin_set_permissions(text,text[])',
    'saker_semantic.garmin_upsert_activity(text,jsonb,jsonb,jsonb)',
    'saker_semantic.garmin_upsert_daily(text,date,jsonb)',
    'saker_semantic.garmin_list_pushes(uuid,date,date)',
    'saker_semantic.garmin_record_push(uuid,bigint,date,bigint,bigint,text)',
    'saker_semantic.garmin_forget_push(uuid,bigint,date)',
    'saker_semantic.garmin_status(uuid)',
    'saker_semantic.garmin_daily_metrics(uuid,date,date)',
    'saker_semantic.activity_streams(uuid,bigint)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO saker_semantic', v_sig);
  END LOOP;
END
$grants$;

-- Garmin data is not passed to other Saker servers --------------------------------------------
-- The Garmin developer agreement (4.1) does not allow redirecting Garmin data to a third-party
-- endpoint, and another Saker server is one. A post whose activity, workout heart rate or daily
-- numbers came from Garmin is left out of what followers on other servers can pull.
CREATE FUNCTION private.saker_post_has_garmin_data(p_post_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_posts p
     WHERE p.id = p_post_id
       AND (
         (p.post_type = 'activity' AND EXISTS (
            SELECT 1 FROM public.health_activities a
             WHERE a.id = p.activity_id AND a.user_id = p.user_id AND a.source = 'garmin'))
         OR (p.post_type = 'workout' AND EXISTS (
            SELECT 1 FROM public.workouts w
             WHERE w.id = p.workout_id AND w.user_id = p.user_id AND w.hr_source = 'garmin'))
         OR (p.post_type = 'daily' AND EXISTS (
            SELECT 1 FROM public.health_daily_summaries s
             WHERE s.user_id = p.user_id AND s.summary_date = p.post_date
               AND (s.source = 'garmin' OR EXISTS (
                     SELECT 1 FROM pg_catalog.jsonb_each_text(s.metric_sources) m
                      WHERE m.value = 'garmin'))))
       )
  );
$function$;
REVOKE ALL ON FUNCTION private.saker_post_has_garmin_data(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Re-created from 20261208100000_follow_federation.sql with only the Garmin filter added.
create or replace function saker_fed.api_pull(p_token text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  follower saker_fed.followers;
  follow_status text;
  profile record;
  cards jsonb;
begin
  if not saker_fed.open_to(null) then
    return jsonb_build_object('status', 'ended');
  end if;
  select * into follower from saker_fed.followers f where f.token = p_token;
  if not found then
    -- Not confirmed yet, or not known at all.
    if exists (select 1 from saker_fed.follow_requests r where r.token = p_token) then
      return jsonb_build_object('status', 'waiting');
    end if;
    return jsonb_build_object('status', 'unknown');
  end if;
  if not saker_fed.open_to(follower.origin) then
    return jsonb_build_object('status', 'ended');
  end if;
  select uf.status into follow_status
    from public.user_follows uf
   where uf.follower_id = follower.shadow_user_id
     and uf.following_id = follower.target_user_id;
  if follow_status is null then
    -- Removed, refused or blocked on this server.
    delete from saker_fed.followers f where f.token = p_token;
    return jsonb_build_object('status', 'ended');
  end if;
  if follow_status <> 'accepted' then
    return jsonb_build_object('status', 'waiting');
  end if;

  select up.username, up.display_name into profile
    from public.user_profiles up where up.id = follower.target_user_id;

  perform saker_fed.act_as(follower.shadow_user_id);
  select coalesce(jsonb_agg(
           (to_jsonb(feed) - 'image_url' - 'image_urls' - 'author_avatar_url'
              - 'author_id' - 'ordinality')
           || jsonb_build_object(
                -- Pictures this follower may see, as links that expire.
                'image_urls', coalesce((
                  select jsonb_agg(link order by n)
                    from unnest(feed.image_urls) with ordinality as ref (value, n),
                         lateral saker_fed.signed_picture(follower.target_user_id, ref.value) as link
                   where link is not null and n <= 10
                ), '[]'::jsonb),
                'comments', coalesce((
                  select jsonb_agg(jsonb_build_object(
                           'id', c.id,
                           'author', coalesce(
                             (select rp.username || '@' || regexp_replace(rp.origin, '^https?://', '')
                                from saker_fed.remote_people rp where rp.shadow_user_id = c.user_id),
                             -- A local name can never contain "@", so it cannot
                             -- pass for someone on another server.
                             c.username, 'Someone'),
                           'body', left(c.body, 1000),
                           'created_at', c.created_at,
                           'mine', c.user_id = follower.shadow_user_id
                         ) order by c.created_at)
                    from (
                      select * from public.get_post_comments(feed.post_id) pc
                       order by pc.created_at desc limit 20
                    ) c
                ), '[]'::jsonb)
              )
           order by feed.ordinality), '[]'::jsonb)
    into cards
    from public.get_user_feed(follower.target_user_id, 20, null)
         with ordinality as feed
   -- Garmin data stays on this server (Garmin developer agreement 4.1).
   where not private.saker_post_has_garmin_data(feed.post_id);

  return jsonb_build_object(
    'status', 'accepted',
    'profile', jsonb_build_object(
      'username', profile.username,
      'display_name', profile.display_name
    ),
    'posts', cards
  );
end
$$;

-- Re-created from 20261209100000_follow_federation_post_detail.sql with only the Garmin check added.
create or replace function saker_fed.api_post(p_token text, p_post_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  follower saker_fed.followers;
  detail jsonb;
begin
  select * into follower from saker_fed.followers f
   where f.token = p_token and f.shadow_user_id is not null
     and saker_fed.open_to(f.origin);
  if not found or p_post_id is null or not exists (
    select 1 from public.user_posts p
     where p.id = p_post_id and p.user_id = follower.target_user_id
  ) or private.saker_post_has_garmin_data(p_post_id)
    or not exists (
    select 1 from public.user_follows uf
     where uf.follower_id = follower.shadow_user_id
       and uf.following_id = follower.target_user_id
       and uf.status = 'accepted'
  ) then
    return jsonb_build_object('ok', false);
  end if;

  perform saker_fed.act_as(follower.shadow_user_id);
  -- The same privacy rules as for a follower on this server.
  detail := public.get_post_detail(p_post_id);
  if detail is null then
    return jsonb_build_object('ok', false);
  end if;

  return jsonb_build_object(
    'ok', true,
    'post', (detail
              - 'author_id' - 'author_avatar_url' - 'image_url' - 'raw_image_refs'
              - 'image_urls')
            || jsonb_build_object(
                 'image_urls', coalesce((
                   select jsonb_agg(link order by n)
                     from jsonb_array_elements_text(
                            case when jsonb_typeof(detail -> 'image_urls') = 'array'
                                 then detail -> 'image_urls' else '[]'::jsonb end
                          ) with ordinality as ref (value, n),
                          lateral saker_fed.signed_picture(follower.target_user_id, ref.value) as link
                    where link is not null and n <= 10
                 ), '[]'::jsonb)
               ),
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id,
               'parent_comment_id', c.parent_comment_id,
               'author', coalesce(
                 (select rp.username || '@' || regexp_replace(rp.origin, '^https?://', '')
                    from saker_fed.remote_people rp where rp.shadow_user_id = c.user_id),
                 -- A local name can never contain "@", so it cannot pass for
                 -- someone on another server.
                 c.username, 'Someone'),
               'display_name', case
                 when exists (select 1 from saker_fed.remote_people rp
                               where rp.shadow_user_id = c.user_id) then null
                 else left(c.display_name, 80) end,
               'body', left(c.body, 1000),
               'created_at', c.created_at,
               'like_count', c.like_count,
               'mine', c.user_id = follower.shadow_user_id
             ) order by c.created_at)
        from (
          select * from public.get_post_comments(p_post_id) pc
           order by pc.created_at limit 200
        ) c
    ), '[]'::jsonb)
  );
end
$$;

-- Club totals sent to other servers leave Garmin out ------------------------------------------
-- The same rule covers the monthly totals a member's server sends to a club on another server.
-- private.challenge_activity_rows_without_garmin is private.challenge_activity_rows from
-- 20261212120000_monthly_challenges.sql with only the Garmin filter added. Clubs and challenges
-- on Saker Cloud itself still count Garmin activities.
CREATE FUNCTION private.challenge_activity_rows_without_garmin(p_user_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (sport text, duration_seconds numeric, distance_m numeric, plausible boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
WITH src AS (
  SELECT c.source_type,
         c.source_id,
         c.occurred_at,
         c.source_rank,
         greatest(coalesce(c.duration_seconds, 0), 0)::numeric AS dur,
         greatest(coalesce(c.distance_meters, 0), 0)::numeric AS dist,
         c.modality,
         pg_catalog.lower(coalesce(h.activity_type, h.name, ws.session_type_key, c.modality, '')) AS kind_text
    FROM private.performance_activity_canonical AS c
    LEFT JOIN public.health_activities AS h
      ON c.source_type = 'health_activity'
     AND h.id = CASE WHEN c.source_type = 'health_activity' AND c.source_id ~ '^[0-9]{1,18}$'
                     THEN c.source_id::bigint END
     AND h.user_id = c.user_id
    LEFT JOIN public.workout_sessions AS ws
      ON c.source_type = 'saker_workout'
     AND ws.id = CASE WHEN c.source_type = 'saker_workout' AND c.source_id ~ '^[0-9]{1,18}$'
                      THEN c.source_id::bigint END
     AND ws.user_id = c.user_id
   WHERE c.user_id = p_user_id
     AND c.source_type IN ('health_activity', 'logged_workout', 'saker_workout')
     AND c.occurred_at >= p_from
     AND c.occurred_at < p_to
     AND h.source IS DISTINCT FROM 'garmin'
),
classified AS (
  SELECT s.*,
         CASE
           WHEN s.modality = 'run' OR s.kind_text LIKE '%run%' THEN 'run'
           WHEN s.modality = 'bike' OR s.kind_text ~ '(bik|cycl|ride|spin)' THEN 'ride'
           WHEN s.kind_text LIKE '%swim%' THEN 'swim'
           WHEN s.modality = 'walk' OR s.kind_text ~ '(walk|hik)' THEN 'walk'
           WHEN s.modality = 'strength' OR s.kind_text ~ '(strength|weight|lift)' THEN 'strength'
           ELSE 'other'
         END AS sport,
         CASE WHEN s.source_type = 'health_activity' THEN s.occurred_at
              ELSE s.occurred_at - make_interval(secs => s.dur::double precision) END AS started_at
    FROM src AS s
),
timed AS (
  SELECT k.*,
         k.started_at + make_interval(secs => k.dur::double precision) AS ended_at,
         coalesce(private.saker_activity_is_plausible(
           CASE k.sport WHEN 'walk' THEN 'walk' WHEN 'other' THEN k.kind_text ELSE k.sport END,
           k.started_at, k.dur, k.dist), false)
           AND k.dur <= 86400 AS plausible
    FROM classified AS k
)
SELECT a.sport, a.dur, a.dist, a.plausible
  FROM timed AS a
 WHERE NOT EXISTS (
   SELECT 1
     FROM timed AS b
    WHERE (b.source_type, b.source_id) <> (a.source_type, a.source_id)
      AND (a.sport = b.sport OR a.sport = 'other' OR b.sport = 'other')
      AND (
        -- The same session twice: overlapping by at least half of the shorter one.
        (a.dur > 0 AND b.dur > 0
         AND b.started_at < a.ended_at AND a.started_at < b.ended_at
         AND extract(epoch FROM least(a.ended_at, b.ended_at) - greatest(a.started_at, b.started_at))
             >= 0.5 * least(a.dur, b.dur))
        -- A Saker session and the workout saved from it (one may have no duration).
        OR (a.sport = 'strength' AND b.sport = 'strength'
            AND (a.dur = 0 OR b.dur = 0)
            AND abs(extract(epoch FROM a.ended_at - b.ended_at)) <= 900)
      )
      -- A plausible copy always wins over an implausible one, so a bad import can never
      -- remove the real session and then be rejected itself.
      AND (b.plausible, b.source_rank, b.dist, b.dur, b.source_type, b.source_id)
          > (a.plausible, a.source_rank, a.dist, a.dur, a.source_type, a.source_id)
 );
$function$;
REVOKE ALL ON FUNCTION private.challenge_activity_rows_without_garmin(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- Re-created from 20261213120000_club_federation.sql: the same totals, from the rows above.
CREATE OR REPLACE FUNCTION saker_fed.member_totals(p_user uuid, p_period_start date, p_day_starts timestamptz[])
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH r AS (
    SELECT * FROM private.challenge_activity_rows_without_garmin(
      p_user, p_day_starts[1], p_day_starts[pg_catalog.array_length(p_day_starts, 1)])
  )
  SELECT jsonb_build_object(
    'period_start', p_period_start,
    'values', jsonb_build_object(
      'distance:run', (SELECT coalesce(sum(r.distance_m), 0) FROM r WHERE r.plausible AND r.sport = 'run'),
      'distance:ride', (SELECT coalesce(sum(r.distance_m), 0) FROM r WHERE r.plausible AND r.sport = 'ride'),
      'distance:walk', (SELECT coalesce(sum(r.distance_m), 0) FROM r WHERE r.plausible AND r.sport = 'walk'),
      'distance:swim', (SELECT coalesce(sum(r.distance_m), 0) FROM r WHERE r.plausible AND r.sport = 'swim'),
      'active_minutes', (SELECT floor(coalesce(sum(r.duration_seconds), 0) / 60) FROM r WHERE r.plausible),
      'lifting_sessions', (SELECT count(*) FROM r WHERE r.sport = 'strength'),
      'food_log_days', private.challenge_progress(p_user, 'food_log_days', NULL, p_day_starts)))
$$;
REVOKE ALL ON FUNCTION saker_fed.member_totals(uuid, date, timestamptz[]) FROM PUBLIC, anon, authenticated;

-- Retention: abandoned connect attempts. Hourly at :19.
DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN SELECT jobid FROM cron.job WHERE jobname = 'saker-garmin-oauth-state-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;
SELECT cron.schedule('saker-garmin-oauth-state-retention', '19 * * * *',
  $job$DELETE FROM private.garmin_oauth_states WHERE expires_at < now()$job$);

-- Comments ----------------------------------------------------------------------------------

COMMENT ON TABLE private.garmin_connections IS
  'Garmin Connect link per account. Tokens are AES-256-GCM ciphertext from the Saker API (key only on the API host). Written only through saker_semantic.garmin_* functions. Erased with the account.';
COMMENT ON TABLE private.garmin_oauth_states IS
  'PKCE state (sha256 of the state value) and encrypted verifier for a Garmin connect in progress; 15 minutes, single use.';
COMMENT ON TABLE private.garmin_workout_pushes IS
  'Planned workout -> Garmin workout and calendar day, so a resend replaces the Garmin copy. No FK to planned_workouts so a deleted plan can still be cleaned up on Garmin.';
COMMENT ON TABLE public.garmin_daily_metrics IS
  'Garmin daily numbers per local calendar day (Health API dailies, sleeps, hrv, userMetrics, stressDetails). Owner reads; written only by the Saker API. Overlaid onto health_daily_summaries by trigger.';
COMMENT ON TABLE public.health_activity_streams IS
  'Per-activity samples as parallel arrays (t seconds from start, hr, speed m/s, dist m, lat, lng, elev m, cad, power W) and laps. Owner reads; written only by the Saker API.';
COMMENT ON COLUMN public.health_daily_summaries.metric_sources IS
  'Which source supplied each daily number when it is not the row source, e.g. {"hrv_rmssd":"garmin"}.';
COMMENT ON FUNCTION public.get_my_garmin_status() IS
  'The caller''s own Garmin link: {"linked": bool, "permissions": [...], "connected_at", "last_push_at"}. No tokens.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.get_my_garmin_status()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_garmin_status()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'saker_semantic.garmin_upsert_activity(text,jsonb,jsonb,jsonb)', 'EXECUTE')
     OR has_function_privilege('service_role', 'saker_semantic.garmin_upsert_activity(text,jsonb,jsonb,jsonb)', 'EXECUTE')
     OR NOT has_function_privilege('saker_semantic', 'saker_semantic.garmin_upsert_activity(text,jsonb,jsonb,jsonb)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.garmin_connections', 'SELECT')
     OR has_table_privilege('saker_semantic', 'private.garmin_connections', 'SELECT')
     OR has_table_privilege('authenticated', 'public.garmin_daily_metrics', 'INSERT')
     OR has_table_privilege('authenticated', 'public.health_activity_streams', 'UPDATE')
     OR has_table_privilege('anon', 'public.health_activity_streams', 'SELECT')
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'saker-garmin-oauth-state-retention' AND active) <> 1 THEN
    RAISE EXCEPTION 'garmin connect grants, functions or retention job are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
