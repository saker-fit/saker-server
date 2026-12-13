-- Forward only: server badges and milestone XP (PROG-03, closes BADGE-03).
--
-- public.badge_definitions / public.badge_tiers mirror the Dart catalog in
-- lib/models/badges.dart (criteria version 2). private.badge_evaluate(jsonb)
-- mirrors BadgeEvaluator on the same input shape the app reads
-- (get_personal_records + health_daily_summaries + passport entry count).
-- Parity: test/fixtures/progression/badge_catalog_v2.json and
-- badge_parity_v2.json are consumed by test/badge_server_parity_test.dart and
-- by scripts/release/supabase_progression_matrix.sql.
--
-- public.user_badges records each (badge, tier) once, never deleted except
-- with the account. Milestone XP (badge tiers, Event Passport, all-time PRs,
-- weekly consistency, completed planned workouts) is derived in
-- private.progression_milestone_rows with the caps of rule version 1.
--
-- Ride badges read the best distance across every ride spelling
-- (private.badge_is_ride_type: FIT 'bike', Health Connect 'cycling', ...).
-- Distance milestone badges (rule v1 milestones.badge_tier_evidence) are
-- earned from any data, but their tier XP needs a qualifying verified,
-- device or Saker-recorded activity; otherwise the ledger row has xp 0 and
-- details.zero_reason = 'unverified_evidence'.
BEGIN;
-- Fail fast instead of queueing every client read/write behind a lock wait
-- on the hot tables this migration alters or attaches triggers to.
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regprocedure('private.progression_milestone_rows(uuid,jsonb,text)') IS NULL
     OR to_regprocedure('private.progression_prepare_milestones(uuid,jsonb,text)') IS NULL
     OR to_regprocedure('private.progression_summary_extras(uuid,jsonb,text)') IS NULL
     OR to_regprocedure('private.personal_records_for(uuid)') IS NULL
     OR to_regprocedure('private.passport_activity_match(uuid,uuid,uuid,bigint,jsonb)') IS NULL
     OR to_regprocedure('private.progression_purge_user(uuid)') IS NULL
  THEN
    RAISE EXCEPTION 'badges/milestones require the progression engine migration';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------
CREATE TABLE public.badge_definitions (
  key text PRIMARY KEY CHECK (key ~ '^[a-z0-9_]{1,64}$'),
  name text NOT NULL,
  description text NOT NULL,
  category text NOT NULL CHECK (category IN (
    'running', 'cycling', 'strength', 'recovery', 'heart', 'steps', 'events')),
  unit text NOT NULL CHECK (unit IN (
    'meters', 'kilograms', 'count', 'steps', 'nights', 'bpm')),
  icon_name text NOT NULL,
  sort_order integer NOT NULL,
  criteria_version integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true
);

CREATE TABLE public.badge_tiers (
  badge_key text NOT NULL REFERENCES public.badge_definitions (key) ON DELETE CASCADE,
  tier_index integer NOT NULL CHECK (tier_index >= 0),
  title text NOT NULL,
  label text NOT NULL,
  rarity text NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'epic', 'legendary')),
  threshold numeric NOT NULL,
  PRIMARY KEY (badge_key, tier_index)
);

ALTER TABLE public.badge_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.badge_tiers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.badge_definitions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.badge_tiers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.badge_definitions TO authenticated;
GRANT SELECT ON TABLE public.badge_tiers TO authenticated;
GRANT ALL ON TABLE public.badge_definitions TO service_role;
GRANT ALL ON TABLE public.badge_tiers TO service_role;
CREATE POLICY badge_definitions_read ON public.badge_definitions
  FOR SELECT TO authenticated USING (true);
CREATE POLICY badge_tiers_read ON public.badge_tiers
  FOR SELECT TO authenticated USING (true);

COMMENT ON TABLE public.badge_definitions IS
  'Badge catalog (criteria version 2), seeded from lib/models/badges.dart. '
  'Read-only to clients.';
COMMENT ON TABLE public.badge_tiers IS
  'Badge tiers with rarity and threshold in canonical units (meters, kg, '
  'counts, bpm). For unit bpm a tier is reached by staying UNDER threshold.';

INSERT INTO public.badge_definitions
  (key, name, description, category, unit, icon_name, sort_order, criteria_version)
VALUES
  ('run_5k', '5K', 'Complete a single run of at least 5 km.', 'running', 'meters', 'run', 1, 2),
  ('run_10k', '10K', 'Complete a single run of at least 10 km.', 'running', 'meters', 'run', 2, 2),
  ('run_half', 'Half Marathon', 'Complete a single run of at least 13.1 miles (21.1 km).', 'running', 'meters', 'run', 3, 2),
  ('run_marathon', 'Marathon', 'Complete a single run of at least 26.2 miles (42.2 km).', 'running', 'meters', 'run', 4, 2),
  ('run_ultra', 'Ultramarathon', 'Complete a single run of at least 50 km.', 'running', 'meters', 'run', 5, 2),
  ('ride_metric_century', 'Metric Century', 'Complete a single ride of at least 100 km.', 'cycling', 'meters', 'bike', 6, 2),
  ('ride_century', 'Century Ride', 'Complete a single ride of at least 100 miles.', 'cycling', 'meters', 'bike', 7, 2),
  ('run_year', 'Yearly Miles', 'Distance run in the current calendar year.', 'running', 'meters', 'route', 8, 2),
  ('bench', 'Bench Press', 'Your best barbell bench press top set.', 'strength', 'kilograms', 'barbell', 9, 2),
  ('squat', 'Squat', 'Your best barbell back squat top set.', 'strength', 'kilograms', 'barbell', 10, 2),
  ('deadlift', 'Deadlift', 'Your best barbell deadlift top set (conventional or sumo).', 'strength', 'kilograms', 'barbell', 11, 2),
  ('strength_club', 'Strength Club', 'Your best barbell squat, bench press and deadlift top sets added together.', 'strength', 'kilograms', 'barbell', 12, 2),
  ('sets', 'Working Sets', 'Working sets logged across all your workouts.', 'strength', 'count', 'stack', 13, 2),
  ('sleep_streak', 'Sleep Streak', 'Nights in a row with at least 7 hours of sleep.', 'recovery', 'nights', 'moon', 14, 2),
  ('rhr', 'Resting Heart Rate', 'Resting heart rate under the target on 3 different days. Three days are required so one stray reading cannot earn it.', 'heart', 'bpm', 'heart', 15, 2),
  ('steps_day', 'Step Day', 'Most steps walked in a single day.', 'steps', 'steps', 'steps', 16, 2),
  ('races', 'Race Passport', 'Events in your Event Passport.', 'events', 'count', 'flag', 17, 2);

INSERT INTO public.badge_tiers (badge_key, tier_index, title, label, rarity, threshold)
VALUES
  ('run_5k', 0, '5K Finisher', '5K', 'common', 5000),
  ('run_10k', 0, '10K Finisher', '10K', 'uncommon', 10000),
  ('run_half', 0, 'Half Marathon', '13.1', 'rare', 21097.5),
  ('run_marathon', 0, 'Marathon', '26.2', 'epic', 42195),
  ('run_ultra', 0, 'Ultramarathon', '50K', 'legendary', 50000),
  ('ride_metric_century', 0, 'Metric Century', '100K', 'rare', 100000),
  ('ride_century', 0, 'Century Ride', '100', 'epic', 160934.4),
  ('run_year', 0, '50 Mile Year', '50', 'common', 80467.2),
  ('run_year', 1, '100 Mile Year', '100', 'uncommon', 160934.4),
  ('run_year', 2, '250 Mile Year', '250', 'rare', 402336),
  ('run_year', 3, '500 Mile Year', '500', 'epic', 804672),
  ('run_year', 4, '1,000 Mile Year', '1K', 'legendary', 1609344),
  ('bench', 0, 'One-Plate Bench', '135', 'common', 61.2350),
  ('bench', 1, 'Two-Plate Bench', '225', 'rare', 102.0583),
  ('bench', 2, 'Three-Plate Bench', '315', 'epic', 142.8816),
  ('bench', 3, 'Four-Plate Bench', '405', 'legendary', 183.7049),
  ('squat', 0, 'One-Plate Squat', '135', 'common', 61.2350),
  ('squat', 1, 'Two-Plate Squat', '225', 'uncommon', 102.0583),
  ('squat', 2, 'Three-Plate Squat', '315', 'rare', 142.8816),
  ('squat', 3, 'Four-Plate Squat', '405', 'epic', 183.7049),
  ('squat', 4, 'Five-Plate Squat', '495', 'legendary', 224.5282),
  ('deadlift', 0, 'Two-Plate Deadlift', '225', 'common', 102.0583),
  ('deadlift', 1, 'Three-Plate Deadlift', '315', 'uncommon', 142.8816),
  ('deadlift', 2, 'Four-Plate Deadlift', '405', 'rare', 183.7049),
  ('deadlift', 3, 'Five-Plate Deadlift', '495', 'epic', 224.5282),
  ('deadlift', 4, 'Six-Plate Deadlift', '585', 'legendary', 265.3515),
  ('strength_club', 0, '500 lb Club', '500', 'common', 226.7962),
  ('strength_club', 1, '750 lb Club', '750', 'uncommon', 340.1943),
  ('strength_club', 2, '900 lb Club', '900', 'rare', 408.2331),
  ('strength_club', 3, '1000 lb Club', '1000', 'epic', 453.5924),
  ('strength_club', 4, '1200 lb Club', '1200', 'legendary', 544.3108),
  ('sets', 0, '100 Sets', '100', 'common', 100),
  ('sets', 1, '1,000 Sets', '1K', 'uncommon', 1000),
  ('sets', 2, '5,000 Sets', '5K', 'rare', 5000),
  ('sets', 3, '10,000 Sets', '10K', 'epic', 10000),
  ('sleep_streak', 0, '7 Nights 7h+', '7', 'common', 7),
  ('sleep_streak', 1, '14 Nights 7h+', '14', 'uncommon', 14),
  ('sleep_streak', 2, '30 Nights 7h+', '30', 'rare', 30),
  ('sleep_streak', 3, '60 Nights 7h+', '60', 'epic', 60),
  ('sleep_streak', 4, '100 Nights 7h+', '100', 'legendary', 100),
  ('rhr', 0, 'RHR Under 60', '<60', 'common', 60),
  ('rhr', 1, 'RHR Under 55', '<55', 'uncommon', 55),
  ('rhr', 2, 'RHR Under 50', '<50', 'rare', 50),
  ('rhr', 3, 'RHR Under 45', '<45', 'epic', 45),
  ('rhr', 4, 'RHR Under 40', '<40', 'legendary', 40),
  ('steps_day', 0, '10K Step Day', '10K', 'common', 10000),
  ('steps_day', 1, '15K Step Day', '15K', 'uncommon', 15000),
  ('steps_day', 2, '20K Step Day', '20K', 'rare', 20000),
  ('steps_day', 3, '30K Step Day', '30K', 'epic', 30000),
  ('steps_day', 4, '40K Step Day', '40K', 'legendary', 40000),
  ('races', 0, 'First Race', '1', 'common', 1),
  ('races', 1, 'Race Regular', '5', 'uncommon', 5),
  ('races', 2, 'Race Veteran', '10', 'rare', 10),
  ('races', 3, 'Race Collector', '25', 'epic', 25),
  ('races', 4, 'Race Legend', '50', 'legendary', 50);

-- ---------------------------------------------------------------------------
-- Earned badges (BADGE-03)
-- ---------------------------------------------------------------------------
CREATE TABLE public.user_badges (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  badge_id text NOT NULL,
  tier_index integer NOT NULL CHECK (tier_index >= 0),
  earned_at timestamptz NOT NULL DEFAULT now(),
  achieved_on date,
  criteria_version integer NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence) = 'object'),
  CONSTRAINT user_badges_unique UNIQUE (user_id, badge_id, tier_index),
  CONSTRAINT user_badges_tier_fkey FOREIGN KEY (badge_id, tier_index)
    REFERENCES public.badge_tiers (badge_key, tier_index)
);
CREATE INDEX user_badges_user_idx ON public.user_badges (user_id, earned_at DESC);

ALTER TABLE public.user_badges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_badges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_badges TO authenticated;
GRANT ALL ON TABLE public.user_badges TO service_role;
CREATE POLICY user_badges_select_own ON public.user_badges
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);

DO $fence$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['badge_definitions', 'badge_tiers', 'user_badges'] LOOP
    EXECUTE format('CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL '
                   'TO authenticated USING ((SELECT public.saker_account_access_allowed())) '
                   'WITH CHECK ((SELECT public.saker_account_access_allowed()))', v_table);
  END LOOP;
END
$fence$;

COMMENT ON TABLE public.user_badges IS
  'Badge tiers earned (BADGE-03). One row per (user, badge, tier), written '
  'only by the progression engine. earned_at = when the server recorded it; '
  'achieved_on = data date when known (sleep, RHR, steps). Owner SELECT only.';

-- ---------------------------------------------------------------------------
-- Badge inputs and evaluation (mirror of BadgeEvaluator)
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.badge_inputs_for(p_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'records', private.personal_records_for(p_user_id),
    'daily_summaries', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'summary_date', d.summary_date,
               'steps', coalesce(d.steps, 0),
               'resting_hr', coalesce(d.resting_hr, 0),
               'sleep_seconds', coalesce(d.sleep_seconds, 0))
             ORDER BY d.summary_date)
        FROM public.health_daily_summaries AS d
       WHERE d.user_id = p_user_id), '[]'::jsonb),
    'passport_entry_count', (
      SELECT count(*) FROM public.user_event_participations AS p
       WHERE p.user_id = p_user_id AND p.deleted_at IS NULL));
$function$;

COMMENT ON FUNCTION private.badge_inputs_for(uuid) IS
  'Badge evaluator inputs for one user, in the app''s BadgeInputs shape: '
  'records (get_personal_records), daily_summaries (all history), '
  'passport_entry_count (live entries).';

-- The Dart predicates are independent (an exercise named "bench squat" could
-- match two); evaluate each separately.
CREATE FUNCTION private.badge_lift_matches(p_row jsonb, p_kind text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
DECLARE
  v_name text := pg_catalog.lower(coalesce(p_row ->> 'display_name', '') || ' '
                                  || coalesce(p_row ->> 'exercise_key', ''));
  v_barbell boolean := pg_catalog.lower(coalesce(p_row ->> 'equipment', '') || ' '
                                        || coalesce(p_row ->> 'display_name', ''))
                       LIKE '%barbell%';
  v_needle text;
  v_exclude text[];
  v_word text;
BEGIN
  IF NOT v_barbell THEN
    RETURN false;
  END IF;
  CASE p_kind
    WHEN 'squat' THEN
      v_needle := 'squat';
      v_exclude := ARRAY['front','split','goblet','hack','smith','jump',
        'overhead','zercher','box','bulgarian','sissy','pistol'];
    WHEN 'bench' THEN
      v_needle := 'bench';
      v_exclude := ARRAY['incline','decline','close','floor','smith','dumbbell',
        'pin','board','spoto','reverse'];
    WHEN 'deadlift' THEN
      v_needle := 'deadlift';
      v_exclude := ARRAY['romanian','rdl','stiff','single','deficit','rack',
        'block','snatch','trap','hex','smith'];
    ELSE
      RETURN false;
  END CASE;
  IF strpos(v_name, v_needle) = 0 THEN
    RETURN false;
  END IF;
  FOREACH v_word IN ARRAY v_exclude LOOP
    IF strpos(v_name, v_word) > 0 THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END;
$function$;

-- Every health_activities.activity_type spelling that is a ride (Health
-- Connect 'cycling', FIT uploads 'bike', other imports). Mirror of
-- badgeRideActivityTypes / normalizeBadgeActivityType in
-- lib/models/badges.dart.
CREATE FUNCTION private.badge_is_ride_type(p_activity_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT coalesce(pg_catalog.regexp_replace(
           pg_catalog.btrim(pg_catalog.lower(p_activity_type), E' \t\r\n'),
           '[-[:space:]]+', '_', 'g')
         = ANY (ARRAY[
           'bike', 'biking', 'bicycling', 'cycle', 'cycling', 'ride',
           'indoor_cycling', 'stationary_biking', 'biking_stationary',
           'cycling_stationary', 'road_cycling', 'road_biking',
           'mountain_biking', 'gravel_cycling', 'virtual_ride', 'virtualride',
           'virtual_cycling', 'e_bike', 'ebike', 'e_biking', 'e_bike_ride',
           'ebikeride']), false);
$function$;

COMMENT ON FUNCTION private.badge_is_ride_type(text) IS
  'True for every activity_type spelling that counts as a ride for the ride '
  'badges. Mirror of isBadgeRideActivityType in lib/models/badges.dart.';

CREATE FUNCTION private.badge_evaluate(p_inputs jsonb)
RETURNS TABLE (
  badge_key text,
  tier_index integer,
  value numeric,
  progress numeric,
  tier_dates jsonb
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_records jsonb := coalesce(p_inputs -> 'records', '{}'::jsonb);
  v_days jsonb := coalesce(p_inputs -> 'daily_summaries', '[]'::jsonb);
  v_badge record;
  v_value numeric;
  v_tier integer;
  v_dates jsonb;
  v_next numeric;
  v_squat numeric;
  v_bench numeric;
  v_dead numeric;
  v_tier_row record;
  v_count integer;
  v_ride numeric;
BEGIN
  -- Best ride across every ride spelling.
  SELECT coalesce(max((c.value ->> 'best_distance_m')::numeric), 0)
    INTO v_ride
    FROM jsonb_each(coalesce(v_records -> 'cardio_records', '{}'::jsonb)) AS c
   WHERE jsonb_typeof(c.value) = 'object'
     AND private.badge_is_ride_type(c.key);

  -- Lift bests (max best_weight_kg among matching exercises).
  SELECT coalesce(max((e.value ->> 'best_weight_kg')::numeric)
                  FILTER (WHERE private.badge_lift_matches(e.value, 'squat')), 0),
         coalesce(max((e.value ->> 'best_weight_kg')::numeric)
                  FILTER (WHERE private.badge_lift_matches(e.value, 'bench')), 0),
         coalesce(max((e.value ->> 'best_weight_kg')::numeric)
                  FILTER (WHERE private.badge_lift_matches(e.value, 'deadlift')), 0)
    INTO v_squat, v_bench, v_dead
    FROM jsonb_each(coalesce(v_records -> 'exercise_records', '{}'::jsonb)) AS e
   WHERE jsonb_typeof(e.value) = 'object';

  FOR v_badge IN
    SELECT d.key FROM public.badge_definitions AS d
     WHERE d.is_active ORDER BY d.sort_order
  LOOP
    v_dates := NULL;
    v_value := 0;

    IF v_badge.key = 'rhr' THEN
      -- Lowest reading per date, readings > 25 only; a tier needs 3 dates
      -- under its threshold. Date of the tier = the 3rd such date.
      v_tier := -1;
      v_dates := '[]'::jsonb;
      FOR v_tier_row IN
        SELECT t.tier_index, t.threshold FROM public.badge_tiers AS t
         WHERE t.badge_key = 'rhr' ORDER BY t.tier_index
      LOOP
        WITH readings AS (
          SELECT left(d ->> 'summary_date', 10) AS day,
                 min((d ->> 'resting_hr')::numeric) AS rhr
            FROM jsonb_array_elements(v_days) AS d
           WHERE coalesce((d ->> 'resting_hr')::numeric, 0) > 25
             AND length(coalesce(d ->> 'summary_date', '')) >= 10
           GROUP BY 1),
        under AS (SELECT r.day FROM readings AS r WHERE r.rhr < v_tier_row.threshold)
        SELECT count(*) INTO v_count FROM under;
        IF v_count >= 3 THEN
          v_tier := v_tier_row.tier_index;
          v_dates := v_dates || to_jsonb((
            WITH readings AS (
              SELECT left(d ->> 'summary_date', 10) AS day,
                     min((d ->> 'resting_hr')::numeric) AS rhr
                FROM jsonb_array_elements(v_days) AS d
               WHERE coalesce((d ->> 'resting_hr')::numeric, 0) > 25
                 AND length(coalesce(d ->> 'summary_date', '')) >= 10
               GROUP BY 1)
            SELECT r.day FROM readings AS r WHERE r.rhr < v_tier_row.threshold
             ORDER BY r.day OFFSET 2 LIMIT 1));
        ELSE
          v_dates := v_dates || 'null'::jsonb;
        END IF;
      END LOOP;
      -- Progress toward the next tier: days under its threshold / 3.
      SELECT t.threshold INTO v_next FROM public.badge_tiers AS t
       WHERE t.badge_key = 'rhr' AND t.tier_index = v_tier + 1;
      IF v_next IS NULL THEN
        v_value := 3;
        progress := 1;
      ELSE
        SELECT count(*) INTO v_count FROM (
          SELECT left(d ->> 'summary_date', 10) AS day,
                 min((d ->> 'resting_hr')::numeric) AS rhr
            FROM jsonb_array_elements(v_days) AS d
           WHERE coalesce((d ->> 'resting_hr')::numeric, 0) > 25
             AND length(coalesce(d ->> 'summary_date', '')) >= 10
           GROUP BY 1) AS r
         WHERE r.rhr < v_next;
        v_value := least(v_count, 3);
        progress := round(least(v_count, 3)::numeric / 3, 4);
      END IF;
      badge_key := v_badge.key;
      tier_index := v_tier;
      value := v_value;
      tier_dates := v_dates;
      RETURN NEXT;
      CONTINUE;
    END IF;

    v_value := CASE v_badge.key
      WHEN 'run_5k' THEN coalesce((v_records #>> '{cardio_records,running,best_distance_m}')::numeric, 0)
      WHEN 'run_10k' THEN coalesce((v_records #>> '{cardio_records,running,best_distance_m}')::numeric, 0)
      WHEN 'run_half' THEN coalesce((v_records #>> '{cardio_records,running,best_distance_m}')::numeric, 0)
      WHEN 'run_marathon' THEN coalesce((v_records #>> '{cardio_records,running,best_distance_m}')::numeric, 0)
      WHEN 'run_ultra' THEN coalesce((v_records #>> '{cardio_records,running,best_distance_m}')::numeric, 0)
      WHEN 'ride_metric_century' THEN v_ride
      WHEN 'ride_century' THEN v_ride
      WHEN 'run_year' THEN coalesce((v_records #>> '{cardio_records,running,total_distance_year_m}')::numeric, 0)
      WHEN 'bench' THEN v_bench
      WHEN 'squat' THEN v_squat
      WHEN 'deadlift' THEN v_dead
      WHEN 'strength_club' THEN v_squat + v_bench + v_dead
      WHEN 'sets' THEN coalesce((
        SELECT sum(coalesce((e.value ->> 'set_count')::numeric, 0))
          FROM jsonb_each(coalesce(v_records -> 'exercise_records', '{}'::jsonb)) AS e
         WHERE jsonb_typeof(e.value) = 'object'), 0)
      WHEN 'sleep_streak' THEN coalesce((
        WITH days AS (
          SELECT DISTINCT ON (left(d ->> 'summary_date', 10))
                 left(d ->> 'summary_date', 10)::date AS day,
                 coalesce((d ->> 'sleep_seconds')::numeric, 0) >= 25200 AS ok
            FROM jsonb_array_elements(v_days) AS d
           WHERE length(coalesce(d ->> 'summary_date', '')) >= 10
           ORDER BY left(d ->> 'summary_date', 10)),
        islands AS (
          SELECT day - (row_number() OVER (ORDER BY day))::integer AS island
            FROM days WHERE ok)
        SELECT max(c) FROM (SELECT count(*) AS c FROM islands GROUP BY island) AS x), 0)
      WHEN 'steps_day' THEN coalesce((
        SELECT max(coalesce((d ->> 'steps')::numeric, 0)) FROM jsonb_array_elements(v_days) AS d), 0)
      WHEN 'races' THEN coalesce((p_inputs ->> 'passport_entry_count')::numeric, 0)
      ELSE 0
    END;

    -- Highest tier reached (same epsilon as BadgeEvaluator._byValue).
    SELECT coalesce(max(t.tier_index) FILTER (
             WHERE v_value + 0.000001 >= t.threshold - 0.05), -1)
      INTO v_tier
      FROM public.badge_tiers AS t WHERE t.badge_key = v_badge.key;
    SELECT t.threshold INTO v_next FROM public.badge_tiers AS t
     WHERE t.badge_key = v_badge.key AND t.tier_index = v_tier + 1;

    IF v_badge.key = 'sleep_streak' THEN
      SELECT jsonb_agg(first_day ORDER BY tier_idx) INTO v_dates FROM (
        SELECT t.tier_index AS tier_idx, (
          WITH days AS (
            SELECT DISTINCT ON (left(d ->> 'summary_date', 10))
                   left(d ->> 'summary_date', 10)::date AS day,
                   coalesce((d ->> 'sleep_seconds')::numeric, 0) >= 25200 AS ok
              FROM jsonb_array_elements(v_days) AS d
             WHERE length(coalesce(d ->> 'summary_date', '')) >= 10
             ORDER BY left(d ->> 'summary_date', 10)),
          islands AS (
            SELECT day, day - (row_number() OVER (ORDER BY day))::integer AS island
              FROM days WHERE ok),
          runs AS (
            SELECT day, row_number() OVER (PARTITION BY island ORDER BY day) AS run
              FROM islands)
          SELECT to_char(min(r.day), 'YYYY-MM-DD') FROM runs AS r WHERE r.run >= t.threshold
        ) AS first_day
          FROM public.badge_tiers AS t WHERE t.badge_key = 'sleep_streak') AS x;
    ELSIF v_badge.key = 'steps_day' THEN
      SELECT jsonb_agg(first_day ORDER BY tier_idx) INTO v_dates FROM (
        SELECT t.tier_index AS tier_idx, (
          SELECT min(left(d ->> 'summary_date', 10))
            FROM jsonb_array_elements(v_days) AS d
           WHERE coalesce((d ->> 'steps')::numeric, 0) >= t.threshold) AS first_day
          FROM public.badge_tiers AS t WHERE t.badge_key = 'steps_day') AS x;
    END IF;

    badge_key := v_badge.key;
    tier_index := v_tier;
    value := v_value;
    progress := CASE WHEN v_next IS NULL THEN 1
                     ELSE round(greatest(0, least(1, v_value / v_next)), 4) END;
    tier_dates := v_dates;
    RETURN NEXT;
  END LOOP;
END;
$function$;

COMMENT ON FUNCTION private.badge_evaluate(jsonb) IS
  'Pure badge evaluation over BadgeInputs-shaped JSON. Mirror of '
  'BadgeEvaluator (lib/models/badges.dart, criteria version 2); parity is '
  'enforced by shared golden fixtures. tier_index -1 = none.';

CREATE FUNCTION private.progression_sync_badges(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_inserted integer;
BEGIN
  INSERT INTO public.user_badges (user_id, badge_id, tier_index, achieved_on,
                                  criteria_version, evidence)
  SELECT p_user_id, ev.badge_key, t.tier_index,
         CASE WHEN jsonb_typeof(ev.tier_dates -> t.tier_index) = 'string'
              THEN (ev.tier_dates ->> t.tier_index)::date END,
         d.criteria_version,
         jsonb_build_object('value', ev.value)
    FROM private.badge_evaluate(private.badge_inputs_for(p_user_id)) AS ev
    JOIN public.badge_definitions AS d ON d.key = ev.badge_key
    JOIN public.badge_tiers AS t
      ON t.badge_key = ev.badge_key AND t.tier_index <= ev.tier_index
  ON CONFLICT (user_id, badge_id, tier_index) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$function$;

CREATE OR REPLACE FUNCTION private.progression_prepare_milestones(
  p_user_id uuid,
  p_config jsonb,
  p_timezone text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.progression_sync_badges(p_user_id);
END;
$function$;

-- ---------------------------------------------------------------------------
-- Milestone XP
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_milestone_rows(
  p_user_id uuid,
  p_config jsonb,
  p_timezone text
)
RETURNS TABLE (
  source_kind text,
  source_ref text,
  track text,
  xp integer,
  ranked boolean,
  evidence_class text,
  occurred_at timestamptz,
  local_day date,
  details jsonb,
  flag text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
WITH m AS (SELECT p_config -> 'milestones' AS c),
today AS (SELECT (now() AT TIME ZONE p_timezone)::date AS d),
activity AS (
  SELECT e.source_ref, e.track, e.xp, e.ranked, e.evidence_class, e.local_day, e.occurred_at,
         e.details ->> 'overlapped_by' AS overlapped_by,
         e.details ->> 'sport' AS sport,
         CASE WHEN jsonb_typeof(e.details -> 'distance_m') = 'number'
              THEN (e.details ->> 'distance_m')::numeric END AS distance_m,
         e.details ->> 'flag' AS flag
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.source_kind = 'activity' AND e.revoked_at IS NULL
),
-- When an activity lost to a duplicate recording (overlap), the winner
-- stands in for it.
activity_resolved AS (
  SELECT a.source_ref,
         coalesce(w.track, a.track) AS track,
         coalesce(w.xp, a.xp) AS xp,
         coalesce(w.ranked, a.ranked) AS ranked,
         coalesce(w.evidence_class, a.evidence_class) AS evidence_class
    FROM activity AS a
    LEFT JOIN activity AS w ON a.xp = 0 AND w.source_ref = a.overlapped_by
),
-- Distance milestone badges (run_5k ... ride_century) are earned from any
-- data, but their tier XP needs a qualifying activity with verified, device
-- or Saker-recorded evidence: same sport, at least the tier distance, not
-- flagged implausible. Re-derived on every recompute, so a qualifying
-- activity logged later grants the XP and deleting it returns the row to 0.
badge_evidence AS (
  SELECT ub.badge_id, ub.tier_index,
         (m.c #>> ARRAY['badge_tier_evidence', 'badges', ub.badge_id]) AS sport,
         (SELECT a.source_ref
            FROM activity AS a
           WHERE a.sport = (m.c #>> ARRAY['badge_tier_evidence', 'badges', ub.badge_id])
             AND a.flag IS NULL
             AND a.distance_m + 0.000001 >= t.threshold - 0.05
             AND (m.c #> '{badge_tier_evidence,evidence}') ? a.evidence_class
           ORDER BY a.occurred_at, a.source_ref
           LIMIT 1) AS evidence_ref
    FROM public.user_badges AS ub
    JOIN public.badge_tiers AS t ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
    CROSS JOIN m
   WHERE ub.user_id = p_user_id
     AND (m.c #> '{badge_tier_evidence,badges}') ? ub.badge_id
),
-- Badge tiers: once per (badge, tier), XP by rarity, never ranked.
badges AS (
  SELECT 'badge_tier'::text AS source_kind,
         ub.badge_id || ':' || ub.tier_index AS source_ref,
         CASE d.category WHEN 'running' THEN 'run' WHEN 'cycling' THEN 'ride'
                         WHEN 'strength' THEN 'strength' ELSE 'general' END AS track,
         CASE WHEN be.badge_id IS NOT NULL AND be.evidence_ref IS NULL THEN 0
              ELSE (m.c #>> ARRAY['badge_tier_xp', t.rarity])::integer END AS xp,
         false AS ranked,
         NULL::text AS evidence_class,
         CASE WHEN ub.achieved_on IS NOT NULL
              THEN least((ub.achieved_on + time '12:00') AT TIME ZONE p_timezone, ub.earned_at)
              ELSE ub.earned_at END AS occurred_at,
         coalesce(ub.achieved_on, (ub.earned_at AT TIME ZONE p_timezone)::date) AS local_day,
         jsonb_strip_nulls(jsonb_build_object(
           'title', t.title, 'badge_key', ub.badge_id,
           'tier_index', ub.tier_index, 'rarity', t.rarity,
           'badge_name', d.name,
           'evidence_required', CASE WHEN be.badge_id IS NOT NULL THEN true END,
           'evidence_ref', be.evidence_ref,
           'zero_reason', CASE WHEN be.badge_id IS NOT NULL AND be.evidence_ref IS NULL
                               THEN 'unverified_evidence' END)) AS details
    FROM public.user_badges AS ub
    JOIN public.badge_tiers AS t ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
    JOIN public.badge_definitions AS d ON d.key = ub.badge_id
    LEFT JOIN badge_evidence AS be
      ON be.badge_id = ub.badge_id AND be.tier_index = ub.tier_index
    CROSS JOIN m
   WHERE ub.user_id = p_user_id
),
-- Event Passport: live entries whose event date has passed.
-- The activity-matched bonus (and its ranked flag) needs a catalog event
-- (official_event_id set) under rule v1 passport_matched.official_events_only:
-- a custom event is created by the athlete with any date and distance, so it
-- could otherwise double any run. A matched custom entry earns like a
-- self-claimed one. "matched" below means "earns the matched bonus".
passport_src AS (
  SELECT p.id, p.linked_activity_id, p.created_at, ei.date AS event_date,
         ei.name AS event_name,
         ei.official_event_id IS NULL AS custom_event,
         x.activity_matched,
         x.activity_matched
           AND (ei.official_event_id IS NOT NULL
                OR NOT coalesce((m.c #>> '{passport_matched,official_events_only}')::boolean, false))
           AS matched
    FROM public.user_event_participations AS p
    JOIN public.event_instances AS ei ON ei.id = p.event_instance_id
    CROSS JOIN today
    CROSS JOIN m
    CROSS JOIN LATERAL (
      SELECT CASE WHEN p.linked_activity_id IS NULL THEN false
                  ELSE coalesce((private.passport_activity_match(
                         p.user_id, p.id, p.event_instance_id,
                         p.linked_activity_id, p.metrics_payload) ->> 'matched')::boolean, false)
             END AS activity_matched
    ) AS x
   WHERE p.user_id = p_user_id
     AND p.deleted_at IS NULL
     AND p.verification_status <> 'rejected'
     AND ei.date <= today.d
),
passport_ranked AS (
  SELECT s.*, a.xp AS activity_xp, a.ranked AS activity_ranked, a.track AS activity_track,
         a.evidence_class AS activity_evidence,
         row_number() OVER (PARTITION BY s.matched, s.event_date
                            ORDER BY s.event_date, s.created_at, s.id) AS day_rank,
         row_number() OVER (PARTITION BY s.matched, date_trunc('month', s.event_date)
                            ORDER BY s.event_date, s.created_at, s.id) AS month_rank
    FROM passport_src AS s
    LEFT JOIN activity_resolved AS a
      ON s.matched AND a.source_ref = 'health_activity:' || s.linked_activity_id
),
passport AS (
  SELECT 'passport_event'::text,
         r.id::text,
         CASE WHEN r.matched THEN coalesce(r.activity_track, 'general') ELSE 'general' END,
         CASE
           WHEN r.matched AND r.day_rank <= (m.c #>> '{passport_matched,per_day}')::integer
                AND r.month_rank <= (m.c #>> '{passport_matched,per_month}')::integer
             THEN greatest(coalesce(r.activity_xp, 0), (m.c #>> '{passport_matched,floor_xp}')::integer)
           WHEN NOT r.matched AND r.month_rank <= (m.c #>> '{passport_claimed,per_month}')::integer
             THEN (m.c #>> '{passport_claimed,xp}')::integer
           ELSE 0
         END,
         r.matched AND coalesce(r.activity_ranked, false)
           AND r.day_rank <= (m.c #>> '{passport_matched,per_day}')::integer
           AND r.month_rank <= (m.c #>> '{passport_matched,per_month}')::integer,
         CASE WHEN r.matched THEN r.activity_evidence END,
         r.event_date::timestamp AT TIME ZONE p_timezone,
         r.event_date,
         jsonb_strip_nulls(jsonb_build_object(
           'title', r.event_name,
           'verification', CASE WHEN r.activity_matched THEN 'activity_matched' ELSE 'self_claimed' END,
           'custom_event', CASE WHEN r.custom_event THEN true END,
           'linked_activity_id', r.linked_activity_id,
           'activity_xp', r.activity_xp,
           'zero_reason', CASE
             WHEN r.matched AND r.day_rank > (m.c #>> '{passport_matched,per_day}')::integer THEN 'daily_cap'
             WHEN r.matched AND r.month_rank > (m.c #>> '{passport_matched,per_month}')::integer THEN 'monthly_cap'
             WHEN NOT r.matched AND r.month_rank > (m.c #>> '{passport_claimed,per_month}')::integer THEN 'monthly_cap'
           END))
    FROM passport_ranked AS r CROSS JOIN m
),
-- All-time PRs from the Performance Engine, device/recorded evidence only.
-- A PR stays awarded after it is beaten; it is revoked only when its source
-- activity leaves the canonical stream.
pr_current AS (
  SELECT ar.record_key || ':' || ar.source_type || ':' || ar.source_id AS source_ref,
         ar.discipline, ar.label, ar.display_value, ar.unit, ar.achieved_at,
         ar.evidence_class, ar.source_type, ar.source_id
    FROM public.athlete_records AS ar CROSS JOIN m
   WHERE ar.user_id = p_user_id
     AND ar.scope = 'all_time'
     AND (m.c #> '{personal_record,evidence}') ? ar.evidence_class
),
pr_previous AS (
  SELECT e.source_ref, e.details ->> 'discipline' AS discipline,
         e.details ->> 'title' AS label, e.details ->> 'display_value' AS display_value,
         e.details ->> 'unit' AS unit, e.occurred_at AS achieved_at,
         e.evidence_class, e.details ->> 'source_type' AS source_type,
         e.details ->> 'source_id' AS source_id
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.source_kind = 'personal_record'
     AND e.revoked_at IS NULL
),
pr_all AS (
  SELECT DISTINCT ON (u.source_ref) u.*
    FROM (SELECT * FROM pr_current UNION ALL SELECT * FROM pr_previous) AS u
   ORDER BY u.source_ref
),
pr_live AS (
  SELECT p.*, a.ranked AS activity_ranked,
         CASE p.discipline WHEN 'running' THEN 'run' WHEN 'strength' THEN 'strength'
                           ELSE 'move' END AS track_key,
         (p.achieved_at AT TIME ZONE p_timezone)::date AS day_local
    FROM pr_all AS p
    LEFT JOIN activity AS a ON a.source_ref = p.source_type || ':' || p.source_id
   WHERE EXISTS (SELECT 1 FROM private.performance_activity_canonical AS c
                  WHERE c.user_id = p_user_id AND c.source_type = p.source_type
                    AND c.source_id = p.source_id)
),
pr_capped AS (
  SELECT p.*, row_number() OVER (
           PARTITION BY p.track_key, date_trunc('week', p.day_local)
           ORDER BY p.achieved_at, p.source_ref) AS week_rank
    FROM pr_live AS p
),
prs AS (
  SELECT 'personal_record'::text,
         p.source_ref,
         p.track_key,
         CASE WHEN p.week_rank <= (m.c #>> '{personal_record,per_track_per_week}')::integer
              THEN (m.c #>> '{personal_record,xp}')::integer ELSE 0 END,
         coalesce(p.activity_ranked, false)
           AND p.week_rank <= (m.c #>> '{personal_record,per_track_per_week}')::integer,
         p.evidence_class,
         p.achieved_at,
         p.day_local,
         jsonb_strip_nulls(jsonb_build_object(
           'title', p.label, 'discipline', p.discipline,
           'display_value', p.display_value, 'unit', p.unit,
           'source_type', p.source_type, 'source_id', p.source_id,
           'zero_reason', CASE WHEN p.week_rank > (m.c #>> '{personal_record,per_track_per_week}')::integer
                               THEN 'weekly_cap' END))
    FROM pr_capped AS p CROSS JOIN m
),
-- Weekly consistency: >= 3 active days (activity XP > 0) in an ISO week.
active_days AS (
  SELECT a.local_day, min(a.occurred_at) AS first_at
    FROM activity AS a WHERE a.xp > 0 GROUP BY a.local_day
),
weeks AS (
  SELECT date_trunc('week', d.local_day)::date AS week_start,
         d.local_day, d.first_at,
         row_number() OVER (PARTITION BY date_trunc('week', d.local_day) ORDER BY d.local_day) AS nth
    FROM active_days AS d
),
consistency AS (
  SELECT 'weekly_consistency'::text,
         'week:' || to_char(w.week_start, 'YYYY-MM-DD'),
         'general'::text,
         (m.c #>> '{weekly_consistency,xp}')::integer,
         false,
         NULL::text,
         w.first_at,
         w.local_day,
         jsonb_build_object('title', 'Weekly consistency',
                            'week_start', w.week_start,
                            'min_active_days', (m.c #>> '{weekly_consistency,min_active_days}')::integer)
    FROM weeks AS w CROSS JOIN m
   WHERE w.nth = (m.c #>> '{weekly_consistency,min_active_days}')::integer
),
-- Completed planned workouts that link to a real logged session.
plans_src AS (
  SELECT pw.id, pw.name, pw.scheduled_date,
         row_number() OVER (PARTITION BY pw.scheduled_date ORDER BY pw.id) AS day_rank
    FROM public.planned_workouts AS pw CROSS JOIN today
   WHERE pw.user_id = p_user_id
     AND pw.scheduled_date IS NOT NULL
     AND pw.scheduled_date <= today.d
     AND NOT coalesce(pw.is_skipped, false)
     AND coalesce(pw.is_current, true)
     AND (
       (pw.completed_workout_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.workouts AS w
           WHERE w.id = pw.completed_workout_id AND w.user_id = p_user_id))
       OR (pw.completed_health_activity_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.health_activities AS h
           WHERE h.id = pw.completed_health_activity_id AND h.user_id = p_user_id)))
),
plans AS (
  SELECT 'planned_workout'::text,
         p.id::text,
         'general'::text,
         CASE WHEN p.day_rank <= (m.c #>> '{planned_workout,per_day}')::integer
              THEN (m.c #>> '{planned_workout,xp}')::integer ELSE 0 END,
         false,
         NULL::text,
         p.scheduled_date::timestamp AT TIME ZONE p_timezone,
         p.scheduled_date,
         jsonb_strip_nulls(jsonb_build_object(
           'title', coalesce(nullif(p.name, ''), 'Planned workout'),
           'zero_reason', CASE WHEN p.day_rank > (m.c #>> '{planned_workout,per_day}')::integer
                               THEN 'daily_cap' END))
    FROM plans_src AS p CROSS JOIN m
)
SELECT b.*, NULL::text FROM badges AS b
UNION ALL SELECT p.*, NULL::text FROM passport AS p
UNION ALL SELECT r.*, NULL::text FROM prs AS r
UNION ALL SELECT c.*, NULL::text FROM consistency AS c
UNION ALL SELECT l.*, NULL::text FROM plans AS l;
$function$;

-- ---------------------------------------------------------------------------
-- Summary extras: consistency streak, badge counts, next badge tiers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_summary_extras(
  p_user_id uuid,
  p_config jsonb,
  p_timezone text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_min integer := (p_config #>> '{milestones,weekly_consistency,min_active_days}')::integer;
  v_pass_weeks integer := (p_config #>> '{milestones,weekly_consistency,rest_pass_every_weeks}')::integer;
  v_week date := date_trunc('week', (now() AT TIME ZONE p_timezone)::date)::date;
  v_current_met boolean;
  v_streak integer := 0;
  v_last_pass date;
  v_pending date;
  v_passes integer := 0;
  v_met boolean;
  v_i integer := 0;
  v_next jsonb;
  v_earned integer;
  v_total integer;
BEGIN
  SELECT count(DISTINCT e.local_day) >= v_min INTO v_current_met
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.source_kind = 'activity'
     AND e.revoked_at IS NULL AND e.xp > 0
     AND e.local_day >= v_week AND e.local_day < v_week + 7;

  -- The current week never breaks the streak while it is in progress.
  IF NOT v_current_met THEN
    v_week := v_week - 7;
  END IF;
  WHILE v_i < 520 LOOP
    v_i := v_i + 1;
    SELECT count(DISTINCT e.local_day) >= v_min INTO v_met
      FROM public.xp_events AS e
     WHERE e.user_id = p_user_id AND e.source_kind = 'activity'
       AND e.revoked_at IS NULL AND e.xp > 0
       AND e.local_day >= v_week AND e.local_day < v_week + 7;
    IF v_met THEN
      v_streak := v_streak + 1;
      IF v_pending IS NOT NULL THEN
        -- The skipped week sits inside the streak: the pass is used.
        v_last_pass := v_pending;
        v_passes := v_passes + 1;
        v_pending := NULL;
      END IF;
    ELSIF v_streak > 0 AND v_pending IS NULL
          AND (v_last_pass IS NULL OR v_last_pass - v_week >= 7 * v_pass_weeks) THEN
      -- One automatic rest-week pass per rest_pass_every_weeks weeks.
      v_pending := v_week;
    ELSE
      EXIT;
    END IF;
    v_week := v_week - 7;
  END LOOP;

  SELECT count(*) INTO v_earned FROM public.user_badges AS ub WHERE ub.user_id = p_user_id;
  SELECT count(*) INTO v_total FROM public.badge_tiers AS t
    JOIN public.badge_definitions AS d ON d.key = t.badge_key AND d.is_active;

  SELECT coalesce(jsonb_agg(x.j ORDER BY x.progress DESC, x.sort_order), '[]'::jsonb)
    INTO v_next
    FROM (
      SELECT jsonb_build_object(
               'badge_key', ev.badge_key,
               'badge_name', d.name,
               'tier_index', t.tier_index,
               'title', t.title,
               'rarity', t.rarity,
               'threshold', t.threshold,
               'unit', d.unit,
               'value', ev.value,
               'progress', ev.progress,
               'xp', (p_config #>> ARRAY['milestones', 'badge_tier_xp', t.rarity])::integer) AS j,
             ev.progress, d.sort_order
        FROM private.badge_evaluate(private.badge_inputs_for(p_user_id)) AS ev
        JOIN public.badge_definitions AS d ON d.key = ev.badge_key
        JOIN public.badge_tiers AS t
          ON t.badge_key = ev.badge_key AND t.tier_index = ev.tier_index + 1
       WHERE ev.progress < 1
       ORDER BY ev.progress DESC, d.sort_order
       LIMIT 3) AS x;

  RETURN jsonb_build_object(
    'consistency', jsonb_build_object(
      'current_week_met', v_current_met,
      'streak_weeks', v_streak,
      'rest_passes_used', v_passes,
      'min_active_days', v_min),
    'badges', jsonb_build_object('earned_tiers', v_earned, 'total_tiers', v_total),
    'next_badges', v_next);
END;
$function$;

-- ---------------------------------------------------------------------------
-- Owner badge read
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.get_my_badges()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  v_rule := private.progression_active_rule();
  RETURN jsonb_build_object(
    'schema_version', 1,
    'criteria_version', (SELECT max(d.criteria_version) FROM public.badge_definitions AS d),
    'badges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'key', d.key, 'name', d.name, 'description', d.description,
               'category', d.category, 'unit', d.unit, 'icon_name', d.icon_name,
               'tier_index', coalesce((SELECT max(ub.tier_index) FROM public.user_badges AS ub
                                        WHERE ub.user_id = v_caller AND ub.badge_id = d.key), -1),
               'tiers', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'tier_index', t.tier_index, 'title', t.title, 'label', t.label,
                          'rarity', t.rarity, 'threshold', t.threshold,
                          'xp', (v_rule.config #>> ARRAY['milestones', 'badge_tier_xp', t.rarity])::integer,
                          -- Earned, but the tier XP is withheld until a
                          -- device-recorded activity qualifies (distance
                          -- badges); xp above stays the nominal amount.
                          'xp_pending_evidence', ub.id IS NOT NULL AND EXISTS (
                            SELECT 1 FROM public.xp_events AS e
                             WHERE e.user_id = v_caller
                               AND e.source_kind = 'badge_tier'
                               AND e.source_ref = t.badge_key || ':' || t.tier_index
                               AND e.revoked_at IS NULL
                               AND e.xp = 0
                               AND e.details ->> 'zero_reason' = 'unverified_evidence'),
                          'earned', ub.id IS NOT NULL,
                          'earned_at', ub.earned_at,
                          'achieved_on', ub.achieved_on) ORDER BY t.tier_index)
                   FROM public.badge_tiers AS t
                   LEFT JOIN public.user_badges AS ub
                     ON ub.user_id = v_caller AND ub.badge_id = t.badge_key
                    AND ub.tier_index = t.tier_index
                  WHERE t.badge_key = d.key))
             ORDER BY d.sort_order)
        FROM public.badge_definitions AS d WHERE d.is_active), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_badges() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_badges() TO authenticated, service_role;
COMMENT ON FUNCTION public.get_my_badges() IS
  'Caller''s server-recorded badges with every tier, its XP and earned dates.';

-- ---------------------------------------------------------------------------
-- Account deletion: user_badges joins the progression purge
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.progression_purge_user(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_events integer;
  v_totals integer;
  v_badges integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 7392));
  DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
  DELETE FROM public.xp_events WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM public.user_progression WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_totals = ROW_COUNT;
  DELETE FROM public.user_badges WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_badges = ROW_COUNT;
  DELETE FROM private.progression_flags WHERE user_id = p_user_id;
  DELETE FROM private.progression_source_seen WHERE user_id = p_user_id;
  DELETE FROM private.progression_legacy_workouts WHERE user_id = p_user_id;
  DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
  -- Queue rows were removed in this transaction; a later source delete in it
  -- must be able to enqueue again (progression_source_change_trigger).
  PERFORM pg_catalog.set_config('saker.progression_enqueued', '', true);
  RETURN jsonb_build_object('xp_events', v_events, 'user_progression', v_totals,
                            'user_badges', v_badges);
END;
$function$;

DO $acl$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'private'
       AND p.proname IN (
         'badge_inputs_for', 'badge_lift_matches', 'badge_is_ride_type',
         'badge_evaluate',
         'progression_sync_badges', 'progression_prepare_milestones',
         'progression_milestone_rows', 'progression_summary_extras',
         'progression_purge_user')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$acl$;

NOTIFY pgrst, 'reload schema';

COMMIT;
