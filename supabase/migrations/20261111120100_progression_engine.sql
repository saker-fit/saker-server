-- Forward only: progression XP engine, dark (PROG-02).
--
-- docs/PROGRESSION_SYSTEM.md is the specification; docs/
-- PROGRESSION_CLIENT_CONTRACT.md is the client contract for the RPCs below.
--
-- Data model
--   private.progression_rule_versions  versioned rule config (rule v1 active)
--   public.xp_events                   server-derived XP ledger (owner SELECT)
--   public.user_progression            one totals row per athlete (owner SELECT)
--   private.progression_flags          plausibility flags for operator review
--   private.progression_source_seen    first time the engine saw each activity
--                                      (drives "ranked" eligibility)
--   private.progression_recompute_queue
--   private.progression_enqueue_misses  failed trigger enqueues (nightly)
--
-- XP is derived only from private.performance_activity_canonical and other
-- server-side rows. Clients never write any of these tables.
--
-- Scheduling: production drains private.performance_recompute_queue with
-- pg_cron (jobs saker-performance-recompute, */2, and
-- saker-performance-nightly-reconciliation, created by saker_website
-- migration 20260728021106 and confirmed present in production on
-- 2026-11-11). Progression follows the same pattern: its own queue, filled by
-- AFTER triggers on the same source tables (plus passport, daily summaries,
-- athlete records and profile time zone), drained by the pg_cron job
-- saker-progression-recompute every two minutes. No Render worker.
--
-- Backfill is NOT run by this migration. Operators call
-- private.enqueue_progression_backfill(500) until it returns 0.
BEGIN;
-- Fail fast instead of queueing every client read/write behind a lock wait
-- on the hot tables this migration alters or attaches triggers to.
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regclass('private.performance_activity_canonical') IS NULL
     OR to_regprocedure('private.health_activity_recording_method(text,jsonb)') IS NULL
     OR to_regprocedure('public.delete_account_owned_data(uuid)') IS NULL
     OR to_regprocedure('private.saker_sync_delete_account_owned_data_core(uuid)') IS NULL
     OR to_regprocedure('private.saker_publication_purge_reports(uuid)') IS NULL
     OR to_regprocedure('private.saker_actor_card_purge(uuid)') IS NULL
     OR to_regprocedure('private.saker_planner_lock_tables()') IS NULL
     OR to_regclass('public.user_privacy_settings') IS NULL
  THEN
    RAISE EXCEPTION 'progression engine requires the progression integrity migration and the released account-deletion graph';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Rule versions
-- ---------------------------------------------------------------------------
CREATE TABLE private.progression_rule_versions (
  version integer PRIMARY KEY CHECK (version > 0),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  config_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  activated_at timestamptz
);

CREATE UNIQUE INDEX progression_rule_versions_one_active
  ON private.progression_rule_versions (is_active) WHERE is_active;

ALTER TABLE private.progression_rule_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_rule_versions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_rule_versions TO service_role;

COMMENT ON TABLE private.progression_rule_versions IS
  'Versioned progression rules (rates, multipliers, caps, curve, titles). '
  'Config is immutable once inserted; only is_active/activated_at change. '
  'Events keep the rule_version they were computed under.';

CREATE FUNCTION private.progression_rule_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Progression rule versions cannot be deleted';
  END IF;
  IF NEW.version IS DISTINCT FROM OLD.version
     OR NEW.config IS DISTINCT FROM OLD.config
     OR NEW.config_hash IS DISTINCT FROM OLD.config_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Progression rule versions are immutable';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.progression_rule_immutable() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER progression_rule_versions_immutable
BEFORE UPDATE OR DELETE ON private.progression_rule_versions
FOR EACH ROW EXECUTE FUNCTION private.progression_rule_immutable();

-- legacy_workout.cutover_at is the time this migration runs (transaction
-- start), written into the immutable config so every recompute and every
-- client reads the same instant. In-app workouts that existed at that moment
-- were logged by app builds that never set external_source; they are
-- snapshotted below (private.progression_legacy_workouts) and earn level XP
-- at legacy_workout.multiplier, outside the manual daily cap, never ranked.
INSERT INTO private.progression_rule_versions (version, config, config_hash, is_active, notes, activated_at)
SELECT 1, cfg, pg_catalog.md5(cfg::text), true,
       'Rule version 1 (PROG-00). Proposal constants frozen 2026-11-11.', now()
FROM (SELECT jsonb_set($cfg${
  "rule_version": 1,
  "curve": {"kind": "arithmetic", "step_xp": 100},
  "titles": [
    {"min_level": 1,  "key": "eyas",     "title": "Eyas"},
    {"min_level": 10, "key": "brancher", "title": "Brancher"},
    {"min_level": 20, "key": "passager", "title": "Passager"},
    {"min_level": 35, "key": "haggard",  "title": "Haggard"},
    {"min_level": 50, "key": "gyr",      "title": "Gyr"},
    {"min_level": 75, "key": "saker",    "title": "Saker"}
  ],
  "tracks": ["run", "ride", "strength", "move"],
  "effort": {
    "run_xp_per_km": 10,
    "ride_xp_per_km": 3,
    "swim_xp_per_km": 40,
    "walk_xp_per_km": 4,
    "walk_min_seconds": 1200,
    "walk_no_distance_xp_per_min": 0.4,
    "cardio_xp_per_min": 1.3,
    "cardio_cap_seconds": 5400,
    "strength_xp_per_set": 5,
    "strength_set_cap": 24,
    "strength_seconds_per_set": 90,
    "hr_bonus_max": 0.30
  },
  "evidence_multiplier": {
    "verified": 1.0, "device": 1.0, "saker_recorded": 1.0,
    "edited": 0.5, "manual": 0.25
  },
  "legacy_workout": {
    "cutover_at": null,
    "source": "manual",
    "multiplier": 1.0,
    "ranked": false,
    "manual_cap_exempt": true
  },
  "manual_daily_cap_xp": 50,
  "daily_effort_cap_xp": 1000,
  "overlap_min_fraction": 0.5,
  "ranked": {
    "evidence": ["verified", "device", "saker_recorded"],
    "max_ingest_delay_hours": 48
  },
  "plausibility": {
    "max_duration_seconds": 86400,
    "max_future_seconds": 3600,
    "run":  {"max_speed_mps": 6.5, "max_distance_m": 250000},
    "ride": {"max_speed_mps": 22,  "max_distance_m": 1000000},
    "walk": {"max_speed_mps": 3.5, "max_distance_m": 150000},
    "swim": {"max_speed_mps": 2.5, "max_distance_m": 40000},
    "hr":   {"min_bpm": 30, "max_bpm": 230}
  },
  "milestones": {
    "badge_tier_xp": {"common": 25, "uncommon": 50, "rare": 100, "epic": 250, "legendary": 500},
    "badge_tier_evidence": {
      "evidence": ["verified", "device", "saker_recorded"],
      "badges": {
        "run_5k": "run", "run_10k": "run", "run_half": "run",
        "run_marathon": "run", "run_ultra": "run",
        "ride_metric_century": "ride", "ride_century": "ride"
      }
    },
    "passport_matched": {"floor_xp": 50, "per_day": 1, "per_month": 8,
                         "official_events_only": true},
    "passport_claimed": {"xp": 25, "per_month": 2},
    "personal_record": {"xp": 30, "per_track_per_week": 3,
                        "evidence": ["verified", "device", "saker_recorded"]},
    "weekly_consistency": {"xp": 50, "min_active_days": 3, "rest_pass_every_weeks": 8},
    "planned_workout": {"xp": 10, "per_day": 1}
  }
}$cfg$::jsonb, '{legacy_workout,cutover_at}', to_jsonb(now())) AS cfg) AS seed;

-- Legacy in-app workouts: the rows that exist at the cutover with the column
-- default source. A server-side snapshot, because workouts.created_at and
-- external_source are client-writable: a workout created (or back-dated)
-- after the cutover can never join this set.
CREATE TABLE private.progression_legacy_workouts (
  workout_id bigint PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  snapshot_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX progression_legacy_workouts_user_idx
  ON private.progression_legacy_workouts (user_id);
ALTER TABLE private.progression_legacy_workouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_legacy_workouts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_legacy_workouts TO service_role;
COMMENT ON TABLE private.progression_legacy_workouts IS
  'In-app workouts that existed at rule v1 legacy_workout.cutover_at with the '
  'legacy default external_source (manual). They earn level XP at '
  'legacy_workout.multiplier, outside the manual daily cap, never ranked. '
  'Written once by migration 20261111120100; never by clients.';

INSERT INTO private.progression_legacy_workouts (workout_id, user_id, created_at)
SELECT w.id, w.user_id, w.created_at
  FROM public.workouts AS w
  JOIN auth.users AS u ON u.id = w.user_id
 WHERE pg_catalog.lower(pg_catalog.btrim(coalesce(w.external_source, 'manual'))) = 'manual'
   AND w.created_at < ((SELECT r.config #>> '{legacy_workout,cutover_at}'
                          FROM private.progression_rule_versions AS r
                         WHERE r.version = 1))::timestamptz
ON CONFLICT (workout_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- Ledger, totals, flags
-- ---------------------------------------------------------------------------
CREATE TABLE public.xp_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  source_kind text NOT NULL CHECK (source_kind IN (
    'activity', 'badge_tier', 'passport_event', 'personal_record',
    'weekly_consistency', 'planned_workout')),
  source_ref text NOT NULL CHECK (char_length(source_ref) BETWEEN 1 AND 200),
  track text NOT NULL CHECK (track IN ('run', 'ride', 'strength', 'move', 'general')),
  xp integer NOT NULL CHECK (xp >= 0),
  ranked boolean NOT NULL DEFAULT false,
  evidence_class text CHECK (evidence_class IS NULL OR evidence_class IN (
    'verified', 'device', 'saker_recorded', 'edited', 'manual')),
  occurred_at timestamptz NOT NULL,
  local_day date NOT NULL,
  rule_version integer NOT NULL REFERENCES private.progression_rule_versions (version),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_reason text,
  CONSTRAINT xp_events_source_unique UNIQUE (user_id, source_kind, source_ref),
  CONSTRAINT xp_events_ranked_needs_xp CHECK (NOT ranked OR xp > 0)
);

CREATE INDEX xp_events_user_occurred_idx
  ON public.xp_events (user_id, occurred_at DESC, id DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX xp_events_user_day_idx
  ON public.xp_events (user_id, local_day)
  WHERE revoked_at IS NULL;

ALTER TABLE public.xp_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.xp_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.xp_events TO authenticated;
GRANT ALL ON TABLE public.xp_events TO service_role;
CREATE POLICY xp_events_select_own ON public.xp_events
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

COMMENT ON TABLE public.xp_events IS
  'Server-derived XP ledger. One row per (user, source_kind, source_ref). '
  'xp may be 0 with details.zero_reason (overlap, cap, implausible). '
  'revoked_at set when the source disappears. Written only by private '
  'progression functions; owners may SELECT their own rows.';

CREATE TABLE public.user_progression (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  total_xp bigint NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  level integer NOT NULL DEFAULT 1 CHECK (level >= 1),
  run_xp bigint NOT NULL DEFAULT 0,
  ride_xp bigint NOT NULL DEFAULT 0,
  strength_xp bigint NOT NULL DEFAULT 0,
  move_xp bigint NOT NULL DEFAULT 0,
  general_xp bigint NOT NULL DEFAULT 0,
  ranked_xp_30d bigint NOT NULL DEFAULT 0,
  ranked_xp_week bigint NOT NULL DEFAULT 0,
  week_start date,
  rule_version integer NOT NULL REFERENCES private.progression_rule_versions (version),
  first_computed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_computed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_progression ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_progression FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_progression TO authenticated;
GRANT ALL ON TABLE public.user_progression TO service_role;
CREATE POLICY user_progression_select_own ON public.user_progression
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

COMMENT ON TABLE public.user_progression IS
  'Progression totals per athlete, recomputed from public.xp_events. '
  'first_computed_at marks the history reveal. Owner SELECT only.';

CREATE TABLE private.progression_flags (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  source_kind text NOT NULL,
  source_ref text NOT NULL,
  flag text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution text,
  CONSTRAINT progression_flags_unique UNIQUE (user_id, source_kind, source_ref, flag)
);
ALTER TABLE private.progression_flags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_flags FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_flags TO service_role;
COMMENT ON TABLE private.progression_flags IS
  'Plausibility flags (activity earned 0 XP) for operator review.';

CREATE TABLE private.progression_source_seen (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  source_type text NOT NULL,
  source_id text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, source_type, source_id)
);
ALTER TABLE private.progression_source_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_source_seen FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_source_seen TO service_role;
COMMENT ON TABLE private.progression_source_seen IS
  'Server time the engine first saw a canonical activity. Clients cannot '
  'set it, so it bounds "ranked" eligibility (seen within 48 h of the '
  'activity ending). Backfilled history is seen late and never ranks.';

CREATE TABLE private.progression_recompute_queue (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reasons text[] NOT NULL DEFAULT '{}'::text[],
  attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  last_error text,
  -- Bumped by every enqueue. The drain deletes a row only if it is still at
  -- the generation it read, so a source change that lands while that user is
  -- being recomputed stays queued.
  generation bigint NOT NULL DEFAULT 1
);
CREATE INDEX progression_recompute_queue_requested_idx
  ON private.progression_recompute_queue (requested_at);
ALTER TABLE private.progression_recompute_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_recompute_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_recompute_queue TO service_role;

-- Athletes whose enqueue failed inside a source-table trigger (the client
-- write still succeeded). The nightly job re-queues them.
CREATE TABLE private.progression_enqueue_misses (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  first_missed_at timestamptz NOT NULL DEFAULT now(),
  last_missed_at timestamptz NOT NULL DEFAULT now(),
  last_error text
);
ALTER TABLE private.progression_enqueue_misses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.progression_enqueue_misses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private.progression_enqueue_misses TO service_role;
COMMENT ON TABLE private.progression_enqueue_misses IS
  'Athletes whose progression enqueue failed in a source trigger; '
  'private.enqueue_progression_nightly re-queues and clears them.';

-- Same account fence as every other app table
-- (20261107120001_secure_connect_ai_reliability.sql).
CREATE POLICY saker_live_account ON public.xp_events AS RESTRICTIVE FOR ALL
  TO authenticated USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));
CREATE POLICY saker_live_account ON public.user_progression AS RESTRICTIVE FOR ALL
  TO authenticated USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));

-- ---------------------------------------------------------------------------
-- Privacy flag
-- ---------------------------------------------------------------------------
ALTER TABLE public.user_privacy_settings
  ADD COLUMN IF NOT EXISTS share_progression boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.user_privacy_settings.share_progression IS
  'Opt-in: show Saker Level, rank title and discipline levels to people who '
  'can see the profile, and appear on friends progression leaderboards. '
  'Defaults false. XP amounts and the ledger are never shared.';

-- ---------------------------------------------------------------------------
-- Pure helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_active_rule()
RETURNS private.progression_rule_versions
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT r.* FROM private.progression_rule_versions AS r
   WHERE r.is_active ORDER BY r.version DESC LIMIT 1;
$function$;

CREATE FUNCTION private.progression_level_floor_xp(p_level integer, p_step integer)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  -- Cost of L -> L+1 is step * L, so reaching level L needs step * L(L-1)/2.
  SELECT (greatest(p_level, 1)::bigint * (greatest(p_level, 1) - 1) * p_step) / 2;
$function$;

CREATE FUNCTION private.progression_level_for_xp(p_xp bigint, p_step integer)
RETURNS integer
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $function$
DECLARE
  v_xp bigint := greatest(coalesce(p_xp, 0), 0);
  v_level integer;
BEGIN
  v_level := greatest(1, floor((1 + sqrt(1 + 8.0 * v_xp / p_step)) / 2)::integer);
  WHILE v_level > 1 AND private.progression_level_floor_xp(v_level, p_step) > v_xp LOOP
    v_level := v_level - 1;
  END LOOP;
  WHILE private.progression_level_floor_xp(v_level + 1, p_step) <= v_xp LOOP
    v_level := v_level + 1;
  END LOOP;
  RETURN v_level;
END;
$function$;

CREATE FUNCTION private.progression_title(p_level integer, p_config jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT coalesce((
    SELECT jsonb_build_object('key', t ->> 'key', 'title', t ->> 'title')
      FROM jsonb_array_elements(p_config -> 'titles') AS t
     WHERE (t ->> 'min_level')::integer <= p_level
     ORDER BY (t ->> 'min_level')::integer DESC
     LIMIT 1
  ), jsonb_build_object('key', 'eyas', 'title', 'Eyas'));
$function$;

CREATE FUNCTION private.progression_level_json(p_xp bigint, p_config jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  WITH s AS (SELECT (p_config #>> '{curve,step_xp}')::integer AS step),
  l AS (SELECT private.progression_level_for_xp(p_xp, s.step) AS level, s.step FROM s),
  f AS (
    SELECT l.level, l.step,
           private.progression_level_floor_xp(l.level, l.step) AS floor_xp,
           private.progression_level_floor_xp(l.level + 1, l.step) AS next_xp
      FROM l)
  SELECT jsonb_build_object(
    'xp', greatest(coalesce(p_xp, 0), 0),
    'level', f.level,
    'level_start_xp', f.floor_xp,
    'next_level_xp', f.next_xp,
    'xp_into_level', greatest(coalesce(p_xp, 0), 0) - f.floor_xp,
    'xp_to_next_level', f.next_xp - greatest(coalesce(p_xp, 0), 0),
    'level_progress', round((greatest(coalesce(p_xp, 0), 0) - f.floor_xp)::numeric
                            / nullif(f.next_xp - f.floor_xp, 0), 4)
  ) FROM f;
$function$;

CREATE FUNCTION private.progression_user_timezone(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT coalesce((
    SELECT profile.timezone
      FROM public.user_profiles AS profile
     WHERE profile.id = p_user_id
       AND EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z
                    WHERE z.name = profile.timezone)
  ), 'UTC');
$function$;

-- ---------------------------------------------------------------------------
-- Effort XP: one row per canonical activity
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_effort_rows(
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
WITH cfg AS (
  SELECT
    (p_config #>> '{effort,run_xp_per_km}')::numeric AS run_rate,
    (p_config #>> '{effort,ride_xp_per_km}')::numeric AS ride_rate,
    (p_config #>> '{effort,swim_xp_per_km}')::numeric AS swim_rate,
    (p_config #>> '{effort,walk_xp_per_km}')::numeric AS walk_rate,
    (p_config #>> '{effort,walk_min_seconds}')::numeric AS walk_min,
    (p_config #>> '{effort,walk_no_distance_xp_per_min}')::numeric AS walk_nodist_rate,
    (p_config #>> '{effort,cardio_xp_per_min}')::numeric AS cardio_rate,
    (p_config #>> '{effort,cardio_cap_seconds}')::numeric AS cardio_cap,
    (p_config #>> '{effort,strength_xp_per_set}')::numeric AS set_rate,
    (p_config #>> '{effort,strength_set_cap}')::numeric AS set_cap,
    (p_config #>> '{effort,strength_seconds_per_set}')::numeric AS sec_per_set,
    (p_config #>> '{effort,hr_bonus_max}')::numeric AS hr_bonus_max,
    (p_config ->> 'manual_daily_cap_xp')::integer AS manual_cap,
    (p_config ->> 'daily_effort_cap_xp')::integer AS daily_cap,
    (p_config ->> 'overlap_min_fraction')::numeric AS overlap_frac,
    (p_config #>> '{ranked,max_ingest_delay_hours}')::numeric AS ranked_hours,
    p_config #> '{ranked,evidence}' AS ranked_evidence,
    p_config -> 'evidence_multiplier' AS multipliers,
    p_config -> 'plausibility' AS bands,
    (p_config #>> '{legacy_workout,cutover_at}')::timestamptz AS legacy_cutover,
    coalesce((p_config #>> '{legacy_workout,multiplier}')::numeric, 0) AS legacy_multiplier,
    pg_catalog.lower(coalesce(p_config #>> '{legacy_workout,source}', 'manual')) AS legacy_source
),
src AS (
  SELECT
    c.source_type,
    c.source_id,
    c.occurred_at,
    c.modality,
    greatest(coalesce(c.duration_seconds, 0), 0)::numeric AS dur,
    greatest(coalesce(c.distance_meters, 0), 0)::numeric AS dist,
    c.avg_hr::numeric AS avg_hr,
    coalesce(c.completed_sets, 0) AS completed_sets,
    c.evidence_class,
    c.source_rank,
    pg_catalog.lower(coalesce(h.activity_type, h.name, ws.session_type_key, c.modality, '')) AS kind_text,
    h.hr_zone_data,
    seen.first_seen_at,
    working.working_sets,
    -- Legacy in-app log: snapshotted at the cutover, still carrying the
    -- legacy default source and a creation time before the cutover.
    (c.source_type = 'logged_workout'
     AND c.evidence_class = 'manual'
     AND lw.workout_id IS NOT NULL
     AND w.created_at < cfg.legacy_cutover
     AND pg_catalog.lower(pg_catalog.btrim(coalesce(w.external_source, 'manual'))) = cfg.legacy_source
    ) IS TRUE AS legacy_log
  FROM private.performance_activity_canonical AS c
  CROSS JOIN cfg
  LEFT JOIN public.workouts AS w
    ON w.id = CASE WHEN c.source_type = 'logged_workout'
                    AND c.source_id ~ '^[0-9]{1,18}$'
                   THEN c.source_id::bigint END
   AND w.user_id = c.user_id
  LEFT JOIN private.progression_legacy_workouts AS lw
    ON lw.workout_id = w.id AND lw.user_id = w.user_id
  LEFT JOIN public.health_activities AS h
    ON h.id = CASE WHEN c.source_type = 'health_activity'
                    AND c.source_id ~ '^[0-9]{1,18}$'
                   THEN c.source_id::bigint END
  LEFT JOIN public.workout_sessions AS ws
    ON ws.id = CASE WHEN c.source_type = 'saker_workout'
                     AND c.source_id ~ '^[0-9]{1,18}$'
                    THEN c.source_id::bigint END
  LEFT JOIN private.progression_source_seen AS seen
    ON seen.user_id = c.user_id
   AND seen.source_type = c.source_type
   AND seen.source_id = c.source_id
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (
             WHERE es.is_completed
               AND pg_catalog.upper(pg_catalog.btrim(coalesce(es.set_type, ''))) <> 'W'
               AND pg_catalog.lower(pg_catalog.btrim(coalesce(es.set_type, '')))
                   NOT IN ('warmup', 'warm-up')
           )::integer AS working_sets
      FROM public.workout_exercises AS we
      JOIN public.exercise_sets AS es ON es.workout_exercise_id = we.id
     WHERE we.workout_id = CASE WHEN c.source_type = 'logged_workout'
                                  AND c.source_id ~ '^[0-9]{1,18}$'
                                 THEN c.source_id::bigint END
  ) AS working ON c.source_type = 'logged_workout'
  WHERE c.user_id = p_user_id
),
classified AS (
  SELECT s.*,
    CASE
      WHEN s.modality = 'run' OR s.kind_text LIKE '%run%' THEN 'run'
      WHEN s.modality = 'bike' OR s.kind_text ~ '(bik|cycl|ride|spin)' THEN 'ride'
      WHEN s.kind_text LIKE '%swim%' THEN 'swim'
      WHEN s.modality = 'walk' OR s.kind_text ~ '(walk|hik)' THEN 'walk'
      WHEN s.modality = 'strength' OR s.kind_text ~ '(strength|weight)' THEN 'strength'
      ELSE 'cardio'
    END AS sport,
    CASE WHEN s.source_type = 'health_activity' THEN s.occurred_at
         ELSE s.occurred_at - make_interval(secs => s.dur::double precision)
    END AS started_at,
    CASE WHEN s.source_type = 'logged_workout'
         THEN coalesce(s.working_sets, s.completed_sets)
         ELSE s.completed_sets END AS sets
  FROM src AS s
),
checked AS (
  SELECT k.*,
    CASE k.sport WHEN 'run' THEN 'run' WHEN 'ride' THEN 'ride'
                 WHEN 'strength' THEN 'strength' ELSE 'move' END AS track_key,
    CASE
      WHEN k.occurred_at > now() + make_interval(secs => (cfg.bands ->> 'max_future_seconds')::double precision)
        THEN 'future_activity'
      WHEN k.dur > (cfg.bands ->> 'max_duration_seconds')::numeric
        THEN 'duration_out_of_band'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0 AND k.dur <= 0
        THEN 'missing_duration'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0
           AND k.dist > (cfg.bands -> k.sport ->> 'max_distance_m')::numeric
        THEN 'distance_out_of_band'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0
           AND k.dist / k.dur > (cfg.bands -> k.sport ->> 'max_speed_mps')::numeric
        THEN 'speed_out_of_band'
      ELSE NULL
    END AS flag,
    CASE
      WHEN k.sport = 'strength' AND k.sets > 0
        THEN least(k.sets::numeric, cfg.set_cap, floor(k.dur / cfg.sec_per_set))
      ELSE NULL
    END AS sets_counted,
    (k.avg_hr IS NULL OR k.avg_hr BETWEEN (cfg.bands #>> '{hr,min_bpm}')::numeric
                                      AND (cfg.bands #>> '{hr,max_bpm}')::numeric) AS hr_ok
  FROM classified AS k CROSS JOIN cfg
),
based AS (
  SELECT c.*,
    CASE
      WHEN c.flag IS NOT NULL THEN 0::numeric
      WHEN c.sport = 'run' AND c.dist > 0 THEN c.dist / 1000 * cfg.run_rate
      WHEN c.sport = 'ride' AND c.dist > 0 THEN c.dist / 1000 * cfg.ride_rate
      WHEN c.sport = 'swim' AND c.dist > 0 THEN c.dist / 1000 * cfg.swim_rate
      WHEN c.sport = 'walk' THEN
        CASE WHEN c.dur < cfg.walk_min THEN 0::numeric
             WHEN c.dist > 0 THEN c.dist / 1000 * cfg.walk_rate
             ELSE least(c.dur, cfg.cardio_cap) / 60 * cfg.walk_nodist_rate END
      WHEN c.sport = 'strength' AND c.sets_counted IS NOT NULL
        THEN c.sets_counted * cfg.set_rate
      -- A Saker-logged workout earns by completed working sets only.
      WHEN c.source_type = 'logged_workout' THEN 0::numeric
      ELSE least(c.dur, cfg.cardio_cap) / 60 * cfg.cardio_rate
    END AS base_xp,
    CASE WHEN c.legacy_log THEN cfg.legacy_multiplier
         ELSE coalesce((cfg.multipliers ->> c.evidence_class)::numeric, 0)
    END AS multiplier,
    CASE
      WHEN c.hr_ok AND cfg.ranked_evidence ? c.evidence_class
           AND jsonb_typeof(c.hr_zone_data -> 'zone_seconds') = 'array'
      THEN (
        SELECT CASE WHEN sum(z.v) > 0
                    THEN cfg.hr_bonus_max * sum(z.v) FILTER (WHERE z.i >= 3) / sum(z.v)
                    ELSE 0 END
          FROM (
            SELECT ordinality AS i,
                   greatest(CASE WHEN jsonb_typeof(e) = 'number' THEN e::text::numeric ELSE 0 END, 0) AS v
              FROM jsonb_array_elements(c.hr_zone_data -> 'zone_seconds') WITH ORDINALITY AS t(e, ordinality)
             WHERE ordinality <= 5
          ) AS z)
      ELSE 0::numeric
    END AS hr_bonus,
    cfg.overlap_frac, cfg.manual_cap, cfg.daily_cap, cfg.ranked_hours, cfg.ranked_evidence
  FROM checked AS c CROSS JOIN cfg
),
scored AS (
  SELECT b.*,
    round(b.base_xp * (1 + b.hr_bonus) * b.multiplier)::integer AS xp_pre,
    b.started_at + make_interval(secs => b.dur::double precision) AS ended_at,
    (b.occurred_at AT TIME ZONE p_timezone)::date AS day_local
  FROM based AS b
),
overlapped AS (
  SELECT a.source_type, a.source_id,
         min(b.source_type || ':' || b.source_id) AS overlapped_by
    FROM scored AS a
    JOIN scored AS b
      ON (b.source_type, b.source_id) <> (a.source_type, a.source_id)
     AND a.dur > 0 AND b.dur > 0 AND a.xp_pre > 0 AND b.xp_pre > 0
     AND b.started_at < a.ended_at AND a.started_at < b.ended_at
     AND extract(epoch FROM least(a.ended_at, b.ended_at) - greatest(a.started_at, b.started_at))
         >= a.overlap_frac * least(a.dur, b.dur)
     AND (b.xp_pre, b.source_rank, b.source_type, b.source_id)
         > (a.xp_pre, a.source_rank, a.source_type, a.source_id)
   GROUP BY a.source_type, a.source_id
),
after_overlap AS (
  SELECT s.*, o.overlapped_by,
         CASE WHEN o.overlapped_by IS NULL THEN s.xp_pre ELSE 0 END AS xp_o
    FROM scored AS s
    LEFT JOIN overlapped AS o
      ON o.source_type = s.source_type AND o.source_id = s.source_id
),
manual_capped AS (
  -- Legacy in-app logs are manual evidence but neither use nor count toward
  -- the manual daily cap.
  SELECT a.*,
    CASE WHEN a.evidence_class = 'manual' AND NOT a.legacy_log THEN
      greatest(0, least(a.xp_o, a.manual_cap - coalesce(sum(CASE WHEN a.evidence_class = 'manual' AND NOT a.legacy_log THEN a.xp_o ELSE 0 END)
        OVER (PARTITION BY a.day_local ORDER BY a.occurred_at, a.source_type, a.source_id
              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))
    ELSE a.xp_o END AS xp_m
  FROM after_overlap AS a
),
day_capped AS (
  SELECT m.*,
    greatest(0, least(m.xp_m, m.daily_cap - coalesce(sum(m.xp_m)
      OVER (PARTITION BY m.day_local ORDER BY m.occurred_at, m.source_type, m.source_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))::integer AS xp_final
  FROM manual_capped AS m
)
SELECT
  'activity'::text,
  d.source_type || ':' || d.source_id,
  d.track_key,
  d.xp_final,
  (d.xp_final > 0
   AND NOT d.legacy_log
   AND d.ranked_evidence ? d.evidence_class
   AND d.first_seen_at IS NOT NULL
   AND d.first_seen_at <= d.ended_at + make_interval(hours => d.ranked_hours::integer)),
  d.evidence_class,
  d.occurred_at,
  d.day_local,
  jsonb_strip_nulls(jsonb_build_object(
    'title', CASE d.sport WHEN 'run' THEN 'Run' WHEN 'ride' THEN 'Ride'
                          WHEN 'swim' THEN 'Swim' WHEN 'walk' THEN 'Walk'
                          WHEN 'strength' THEN 'Strength' ELSE 'Cardio' END,
    'sport', d.sport,
    'source_type', d.source_type,
    'source_id', d.source_id,
    'distance_m', CASE WHEN d.dist > 0 THEN round(d.dist, 1) END,
    'duration_s', d.dur::integer,
    'sets_counted', d.sets_counted::integer,
    'base_xp', round(d.base_xp, 2),
    'hr_bonus', CASE WHEN d.hr_bonus > 0 THEN round(d.hr_bonus, 3) END,
    'multiplier', d.multiplier,
    'legacy_log', CASE WHEN d.legacy_log THEN true END,
    'flag', d.flag,
    'overlapped_by', d.overlapped_by,
    'zero_reason', CASE
      WHEN d.xp_final > 0 THEN NULL
      WHEN d.flag IS NOT NULL THEN 'implausible'
      WHEN d.overlapped_by IS NOT NULL THEN 'overlap'
      WHEN d.xp_pre <= 0 THEN 'below_minimum'
      WHEN d.xp_m <= 0 AND d.evidence_class = 'manual' AND NOT d.legacy_log THEN 'manual_daily_cap'
      ELSE 'daily_cap' END,
    'capped_by', CASE
      WHEN d.xp_final > 0 AND d.xp_final < d.xp_m THEN 'daily_cap'
      WHEN d.xp_final > 0 AND d.xp_m < d.xp_o THEN 'manual_daily_cap' END,
    'input_hash', pg_catalog.md5(concat_ws('|', d.source_type, d.source_id, d.occurred_at,
                  d.dur, d.dist, d.sets, d.evidence_class, d.avg_hr, d.sport,
                  d.hr_zone_data::text, CASE WHEN d.legacy_log THEN 'legacy' END))
  )),
  d.flag
FROM day_capped AS d;
$function$;

-- ---------------------------------------------------------------------------
-- Milestone XP: empty until the badges/milestones migration replaces it
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_milestone_rows(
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
  SELECT NULL::text, NULL::text, NULL::text, NULL::integer, NULL::boolean,
         NULL::text, NULL::timestamptz, NULL::date, NULL::jsonb, NULL::text
   WHERE false;
$function$;

-- Extension points replaced by the badges/milestones migration.
CREATE FUNCTION private.progression_prepare_milestones(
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
  RETURN;
END;
$function$;

CREATE FUNCTION private.progression_summary_extras(p_user_id uuid, p_config jsonb, p_timezone text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT '{}'::jsonb;
$function$;

-- ---------------------------------------------------------------------------
-- Apply a desired set of events for some source kinds (idempotent)
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_apply_events(
  p_user_id uuid,
  p_kinds text[],
  p_rows jsonb,
  p_rule_version integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.xp_events AS e (
    user_id, source_kind, source_ref, track, xp, ranked, evidence_class,
    occurred_at, local_day, rule_version, details
  )
  SELECT p_user_id, d.source_kind, d.source_ref, d.track, d.xp,
         coalesce(d.ranked, false), d.evidence_class, d.occurred_at,
         d.local_day, p_rule_version, coalesce(d.details, '{}'::jsonb)
    FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) AS d(
      source_kind text, source_ref text, track text, xp integer,
      ranked boolean, evidence_class text, occurred_at timestamptz,
      local_day date, details jsonb)
   WHERE d.source_kind = ANY (p_kinds)
  ON CONFLICT (user_id, source_kind, source_ref) DO UPDATE
     SET track = excluded.track,
         xp = excluded.xp,
         ranked = excluded.ranked,
         evidence_class = excluded.evidence_class,
         occurred_at = excluded.occurred_at,
         local_day = excluded.local_day,
         rule_version = excluded.rule_version,
         details = excluded.details,
         revoked_at = NULL,
         revoked_reason = NULL,
         updated_at = now()
   WHERE (e.revoked_at IS NOT NULL
          OR (e.track, e.xp, e.ranked, e.evidence_class, e.occurred_at,
              e.local_day, e.details)
             IS DISTINCT FROM
             (excluded.track, excluded.xp, excluded.ranked,
              excluded.evidence_class, excluded.occurred_at,
              excluded.local_day, excluded.details))
     -- Rule changes apply forward only: an unchanged input keeps the XP it
     -- earned under its original rule version.
     AND NOT (e.revoked_at IS NULL
              AND e.rule_version < excluded.rule_version
              AND e.details ->> 'input_hash' IS NOT NULL
              AND e.details ->> 'input_hash' = excluded.details ->> 'input_hash');

  UPDATE public.xp_events AS e
     SET revoked_at = now(),
         revoked_reason = 'source_removed',
         ranked = false,
         updated_at = now()
   WHERE e.user_id = p_user_id
     AND e.source_kind = ANY (p_kinds)
     AND e.revoked_at IS NULL
     AND NOT EXISTS (
       SELECT 1
         FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
              AS d(source_kind text, source_ref text)
        WHERE d.source_kind = e.source_kind
          AND d.source_ref = e.source_ref);
END;
$function$;

-- ---------------------------------------------------------------------------
-- Recompute one athlete
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_recompute_user(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_rule private.progression_rule_versions;
  v_tz text;
  v_rows jsonb;
  v_step integer;
  v_today date;
  v_week_start date;
  v_totals record;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('status', 'skipped');
  END IF;

  PERFORM 1 FROM auth.users AS u WHERE u.id = p_user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'skipped');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 7392));

  v_rule := private.progression_active_rule();
  IF v_rule.version IS NULL THEN
    RETURN jsonb_build_object('status', 'no_active_rule');
  END IF;
  v_step := (v_rule.config #>> '{curve,step_xp}')::integer;
  v_tz := private.progression_user_timezone(p_user_id);
  v_today := (now() AT TIME ZONE v_tz)::date;
  v_week_start := date_trunc('week', v_today)::date;

  INSERT INTO private.progression_source_seen (user_id, source_type, source_id)
  SELECT c.user_id, c.source_type, c.source_id
    FROM private.performance_activity_canonical AS c
   WHERE c.user_id = p_user_id
  ON CONFLICT DO NOTHING;

  -- Stage 1: effort XP.
  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_rows
    FROM private.progression_effort_rows(p_user_id, v_rule.config, v_tz) AS r;
  PERFORM private.progression_apply_events(p_user_id, ARRAY['activity'], v_rows, v_rule.version);
  INSERT INTO private.progression_flags (user_id, source_kind, source_ref, flag, details)
  SELECT p_user_id, r ->> 'source_kind', r ->> 'source_ref', r ->> 'flag', r -> 'details'
    FROM jsonb_array_elements(v_rows) AS r
   WHERE r ->> 'flag' IS NOT NULL
  ON CONFLICT DO NOTHING;

  -- Stage 2: milestones (read stage-1 events).
  PERFORM private.progression_prepare_milestones(p_user_id, v_rule.config, v_tz);
  SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb)
    INTO v_rows
    FROM private.progression_milestone_rows(p_user_id, v_rule.config, v_tz) AS r;
  PERFORM private.progression_apply_events(
    p_user_id,
    ARRAY['badge_tier', 'passport_event', 'personal_record',
          'weekly_consistency', 'planned_workout'],
    v_rows, v_rule.version);

  -- Totals.
  SELECT
    coalesce(sum(e.xp), 0) AS total_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.track = 'run'), 0) AS run_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.track = 'ride'), 0) AS ride_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.track = 'strength'), 0) AS strength_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.track = 'move'), 0) AS move_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.track = 'general'), 0) AS general_xp,
    coalesce(sum(e.xp) FILTER (WHERE e.ranked AND e.local_day > v_today - 30), 0) AS ranked_30d,
    coalesce(sum(e.xp) FILTER (WHERE e.ranked AND e.local_day >= v_week_start), 0) AS ranked_week
    INTO v_totals
    FROM public.xp_events AS e
   WHERE e.user_id = p_user_id AND e.revoked_at IS NULL;

  INSERT INTO public.user_progression AS p (
    user_id, total_xp, level, run_xp, ride_xp, strength_xp, move_xp,
    general_xp, ranked_xp_30d, ranked_xp_week, week_start, rule_version
  )
  VALUES (
    p_user_id, v_totals.total_xp,
    private.progression_level_for_xp(v_totals.total_xp, v_step),
    v_totals.run_xp, v_totals.ride_xp, v_totals.strength_xp, v_totals.move_xp,
    v_totals.general_xp, v_totals.ranked_30d, v_totals.ranked_week,
    v_week_start, v_rule.version
  )
  ON CONFLICT (user_id) DO UPDATE
     SET total_xp = excluded.total_xp,
         level = excluded.level,
         run_xp = excluded.run_xp,
         ride_xp = excluded.ride_xp,
         strength_xp = excluded.strength_xp,
         move_xp = excluded.move_xp,
         general_xp = excluded.general_xp,
         ranked_xp_30d = excluded.ranked_xp_30d,
         ranked_xp_week = excluded.ranked_xp_week,
         week_start = excluded.week_start,
         rule_version = excluded.rule_version,
         updated_at = now()
   WHERE (p.total_xp, p.level, p.run_xp, p.ride_xp, p.strength_xp, p.move_xp,
          p.general_xp, p.ranked_xp_30d, p.ranked_xp_week, p.week_start,
          p.rule_version)
         IS DISTINCT FROM
         (excluded.total_xp, excluded.level, excluded.run_xp, excluded.ride_xp,
          excluded.strength_xp, excluded.move_xp, excluded.general_xp,
          excluded.ranked_xp_30d, excluded.ranked_xp_week, excluded.week_start,
          excluded.rule_version);

  UPDATE public.user_progression SET last_computed_at = now()
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object(
    'status', 'computed',
    'total_xp', v_totals.total_xp,
    'level', private.progression_level_for_xp(v_totals.total_xp, v_step),
    'rule_version', v_rule.version);
END;
$function$;

COMMENT ON FUNCTION private.progression_recompute_user(uuid) IS
  'Re-derives one athlete''s XP ledger (effort then milestones) and totals. '
  'Idempotent: a second run changes no row except last_computed_at.';

-- ---------------------------------------------------------------------------
-- Queue, triggers, cron
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.enqueue_progression_recompute(
  p_user_id uuid,
  p_reason text DEFAULT 'source_changed'
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH eligible_user AS MATERIALIZED (
    SELECT auth_user.id AS user_id
      FROM auth.users AS auth_user
     WHERE auth_user.id = p_user_id
       FOR KEY SHARE OF auth_user
  )
  INSERT INTO private.progression_recompute_queue (
    user_id, requested_at, reasons, attempts, last_attempt_at, last_error
  )
  SELECT eligible_user.user_id, pg_catalog.now(),
         ARRAY[pg_catalog.left(coalesce(nullif(p_reason, ''), 'source_changed'), 80)],
         0, NULL, NULL
    FROM eligible_user
  ON CONFLICT (user_id) DO UPDATE
     SET requested_at = least(private.progression_recompute_queue.requested_at,
                              excluded.requested_at),
         reasons = (
           SELECT pg_catalog.array_agg(DISTINCT reason)
             FROM pg_catalog.unnest(
               (private.progression_recompute_queue.reasons || excluded.reasons)[1:20]
             ) AS reason),
         last_error = NULL,
         generation = private.progression_recompute_queue.generation + 1;
$function$;

-- Attached AFTER each row write on the core source tables. Progression must
-- never fail the athlete's write: an unexpected error is downgraded to a
-- WARNING and recorded in progression_enqueue_misses (best effort) for the
-- nightly job. WHEN OTHERS does not catch query_canceled, so a statement
-- timeout or cancel still aborts the statement as before.
--
-- One enqueue per athlete per transaction: the first row's upsert bumps the
-- generation and holds the queue row until commit (the drain skips locked
-- rows), so the rest of a 30-set or 500-activity write adds nothing. This
-- also keeps the per-row exception block (a subtransaction) to one per
-- transaction instead of one per row. Anything that deletes queue rows in a
-- transaction (drain, purge) clears the marker.
CREATE FUNCTION private.progression_source_change_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user_id uuid;
  v_marker text;
  v_error text;
BEGIN
  IF TG_TABLE_NAME = 'user_profiles' THEN
    v_user_id := coalesce(NEW.id, OLD.id);
  ELSIF TG_TABLE_NAME <> 'exercise_sets' THEN
    v_user_id := coalesce(NEW.user_id, OLD.user_id);
  END IF;

  BEGIN
    IF TG_TABLE_NAME = 'exercise_sets' THEN
      SELECT we.user_id INTO v_user_id
        FROM public.workout_exercises AS we
       WHERE we.id = coalesce(NEW.workout_exercise_id, OLD.workout_exercise_id);
    END IF;
    IF v_user_id IS NULL THEN
      RETURN coalesce(NEW, OLD);
    END IF;

    v_marker := pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text;
    IF pg_catalog.current_setting('saker.progression_enqueued', true) = v_marker THEN
      RETURN coalesce(NEW, OLD);
    END IF;

    PERFORM private.enqueue_progression_recompute(
      v_user_id, TG_TABLE_NAME || ':' || pg_catalog.lower(TG_OP));
  EXCEPTION WHEN OTHERS THEN
    v_error := pg_catalog.left(SQLSTATE || ' ' || SQLERRM, 1000);
    RAISE WARNING 'progression enqueue failed on %.% (%): %',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP, v_error;
    IF v_user_id IS NOT NULL THEN
      BEGIN
        INSERT INTO private.progression_enqueue_misses AS m (user_id, last_error)
        SELECT u.id, v_error FROM auth.users AS u WHERE u.id = v_user_id
        ON CONFLICT (user_id) DO UPDATE
           SET last_missed_at = pg_catalog.now(), last_error = excluded.last_error;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'progression enqueue miss not recorded: % %', SQLSTATE, SQLERRM;
      END;
    END IF;
  END;

  -- Set outside the exception block (an aborted block reverts it). A failed
  -- enqueue also sets it, so a broken enqueue costs one attempt per
  -- transaction, not one per row.
  IF v_user_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('saker.progression_enqueued',
      pg_catalog.pg_current_xact_id()::text || ':' || v_user_id::text, true);
  END IF;
  RETURN coalesce(NEW, OLD);
END;
$function$;

DO $triggers$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'health_activities', 'workouts', 'workout_exercises', 'exercise_sets',
    'workout_sessions', 'arena_session_summaries', 'arena_event_results',
    'activity_performance_exclusions', 'planned_workouts',
    'user_event_participations', 'health_daily_summaries', 'athlete_records'
  ] LOOP
    IF to_regclass('public.' || v_table) IS NULL THEN
      RAISE EXCEPTION 'progression trigger target missing: %', v_table;
    END IF;
    EXECUTE format(
      'CREATE TRIGGER progression_enqueue_%1$s AFTER INSERT OR UPDATE OR DELETE '
      'ON public.%1$I FOR EACH ROW EXECUTE FUNCTION '
      'private.progression_source_change_trigger()', v_table);
  END LOOP;
END
$triggers$;

CREATE TRIGGER progression_enqueue_user_profiles_timezone
AFTER UPDATE OF timezone ON public.user_profiles
FOR EACH ROW
WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
EXECUTE FUNCTION private.progression_source_change_trigger();

-- The whole drain is one transaction (one pg_cron run). It must not hold
-- queue row locks while it recomputes: every client write to a source table
-- upserts its owner's queue row from a trigger, and that upsert would wait
-- for the end of the batch (PostgREST statement timeout), and an account
-- deletion waiting on that row while holding its auth.users lock would
-- deadlock with the recompute's FOR KEY SHARE on the same user. So jobs are
-- read without locks, recomputed, and settled in two short statements at
-- the end, matched on the generation read at the start, skipping rows that
-- a client transaction holds (the drain never waits on a client).
CREATE FUNCTION private.process_progression_recompute_queue(p_limit integer DEFAULT 50)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_job record;
  v_processed integer := 0;
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_done_users uuid[] := ARRAY[]::uuid[];
  v_done_generations bigint[] := ARRAY[]::bigint[];
  v_failed_users uuid[] := ARRAY[]::uuid[];
  v_failed_generations bigint[] := ARRAY[]::bigint[];
  v_failed_errors text[] := ARRAY[]::text[];
BEGIN
  -- One drain at a time (a manual call during a cron run returns 0).
  IF NOT pg_try_advisory_xact_lock(hashtextextended('saker-progression-recompute-drain', 7392)) THEN
    RETURN 0;
  END IF;

  FOR v_job IN
    SELECT q.user_id, q.generation
      FROM private.progression_recompute_queue AS q
     WHERE q.requested_at <= now()
     ORDER BY q.requested_at, q.user_id
     LIMIT greatest(1, least(coalesce(p_limit, 50), 250))
  LOOP
    -- Time budget: the rest waits for the next run (every two minutes).
    EXIT WHEN pg_catalog.clock_timestamp() - v_started > interval '30 seconds';
    BEGIN
      PERFORM private.progression_recompute_user(v_job.user_id);
      v_done_users := v_done_users || v_job.user_id;
      v_done_generations := v_done_generations || v_job.generation;
      v_processed := v_processed + 1;
    EXCEPTION WHEN OTHERS THEN
      v_failed_users := v_failed_users || v_job.user_id;
      v_failed_generations := v_failed_generations || v_job.generation;
      v_failed_errors := v_failed_errors || left(sqlerrm, 1000);
    END;
  END LOOP;

  -- Settlement never waits: a queue row locked by another transaction is
  -- being re-enqueued (its generation is changing), so it stays queued
  -- anyway. Waiting for it would keep this drain's FOR KEY SHARE on the
  -- athletes' auth.users rows and their per-athlete advisory locks behind a
  -- client transaction, which deadlocks once that transaction asks for the
  -- auth.users row exclusively (an account deletion in the same transaction).
  WITH settled AS (
    SELECT l.user_id
      FROM private.progression_recompute_queue AS l
      JOIN unnest(v_done_users, v_done_generations) AS d(user_id, generation)
        ON d.user_id = l.user_id AND d.generation = l.generation
       FOR UPDATE OF l SKIP LOCKED
  )
  DELETE FROM private.progression_recompute_queue AS q
   USING settled AS s
   WHERE q.user_id = s.user_id;

  WITH failed AS (
    SELECT l.user_id, f.error
      FROM private.progression_recompute_queue AS l
      JOIN unnest(v_failed_users, v_failed_generations, v_failed_errors)
           AS f(user_id, generation, error)
        ON f.user_id = l.user_id AND f.generation = l.generation
       FOR UPDATE OF l SKIP LOCKED
  )
  UPDATE private.progression_recompute_queue AS q
     SET attempts = q.attempts + 1,
         last_attempt_at = now(),
         last_error = failed.error,
         requested_at = now() + interval '5 minutes'
    FROM failed
   WHERE q.user_id = failed.user_id;

  -- This transaction removed queue rows; let a later write in it enqueue
  -- again (see progression_source_change_trigger).
  PERFORM pg_catalog.set_config('saker.progression_enqueued', '', true);

  RETURN v_processed;
END;
$function$;

CREATE FUNCTION private.enqueue_progression_nightly()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  -- 1. Rolling windows (ranked XP 30 d, this week) move with the calendar,
  --    so athletes with recent XP are recomputed nightly even without new
  --    data.
  -- 2. Athletes whose trigger enqueue failed (progression_enqueue_misses):
  --    their write succeeded without a queue row. The rows are consumed here.
  -- 3. A bounded sweep of the stalest totals (not recomputed for 14 days,
  --    oldest first, 500 a night) as the last safety net for any other
  --    missed change, e.g. a miss that could not be recorded. It reads only
  --    user_progression (one row per athlete), never the source tables.
  WITH missed AS (
    DELETE FROM private.progression_enqueue_misses AS m
    RETURNING m.user_id
  ),
  candidates AS (
    SELECT DISTINCT e.user_id, 'nightly_reconciliation' AS reason
      FROM public.xp_events AS e
     WHERE e.revoked_at IS NULL
       AND e.occurred_at >= now() - interval '35 days'
    UNION ALL
    SELECT missed.user_id, 'enqueue_missed' FROM missed
    UNION ALL
    SELECT stale.user_id, 'stale_sweep'
      FROM (SELECT p.user_id FROM public.user_progression AS p
             WHERE p.last_computed_at < now() - interval '14 days'
             ORDER BY p.last_computed_at, p.user_id
             LIMIT 500) AS stale
  )
  INSERT INTO private.progression_recompute_queue (user_id, requested_at, reasons)
  SELECT c.user_id, now(), array_agg(DISTINCT c.reason ORDER BY c.reason)
    FROM candidates AS c
    JOIN auth.users AS u ON u.id = c.user_id
   GROUP BY c.user_id
  ON CONFLICT (user_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

CREATE FUNCTION private.enqueue_progression_backfill(p_limit integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO private.progression_recompute_queue (user_id, requested_at, reasons)
  SELECT candidates.user_id, now(), ARRAY['backfill']
    FROM (
      SELECT h.user_id FROM public.health_activities AS h
      UNION SELECT w.user_id FROM public.workouts AS w
      UNION SELECT s.user_id FROM public.workout_sessions AS s
      UNION SELECT a.user_id FROM public.arena_session_summaries AS a WHERE a.user_id IS NOT NULL
      UNION SELECT r.user_id FROM public.arena_event_results AS r WHERE r.user_id IS NOT NULL
      UNION SELECT p.user_id FROM public.user_event_participations AS p
      UNION SELECT d.user_id FROM public.health_daily_summaries AS d
    ) AS candidates
    JOIN auth.users AS u ON u.id = candidates.user_id
   WHERE NOT EXISTS (SELECT 1 FROM public.user_progression AS up
                      WHERE up.user_id = candidates.user_id)
     AND NOT EXISTS (SELECT 1 FROM private.progression_recompute_queue AS q
                      WHERE q.user_id = candidates.user_id)
   ORDER BY candidates.user_id
   LIMIT greatest(1, least(coalesce(p_limit, 500), 5000))
  ON CONFLICT (user_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

COMMENT ON FUNCTION private.enqueue_progression_backfill(integer) IS
  'Operator backfill: enqueue up to p_limit athletes with source data and no '
  'progression row. Call repeatedly until it returns 0; the cron drains it.';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $cron$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job
     WHERE jobname IN ('saker-progression-recompute', 'saker-progression-nightly')
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$cron$;

-- Odd minutes, so it interleaves with saker-performance-recompute (even).
SELECT cron.schedule('saker-progression-recompute', '1-59/2 * * * *',
  'select private.process_progression_recompute_queue(50);');
SELECT cron.schedule('saker-progression-nightly', '37 3 * * *',
  'select private.enqueue_progression_nightly();');

-- ---------------------------------------------------------------------------
-- Read RPCs
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_event_json(e public.xp_events)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'id', e.id,
    'source_kind', e.source_kind,
    'source_ref', e.source_ref,
    'track', e.track,
    'xp', e.xp,
    'ranked', e.ranked,
    'evidence_class', e.evidence_class,
    'occurred_at', e.occurred_at,
    'local_day', e.local_day,
    'rule_version', e.rule_version,
    'title', coalesce(e.details ->> 'title', e.source_kind),
    'details', e.details - 'input_hash'
  );
$function$;

CREATE FUNCTION public.get_progression_rules()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_rule private.progression_rule_versions;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  v_rule := private.progression_active_rule();
  RETURN jsonb_build_object(
    'schema_version', 1,
    'rule_version', v_rule.version,
    'activated_at', v_rule.activated_at,
    'config', v_rule.config
  );
END;
$function$;

CREATE FUNCTION public.get_my_progression(p_recent_limit integer DEFAULT 20)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
  v_row public.user_progression;
  v_tz text;
  v_today date;
  v_week_start date;
  v_title jsonb;
  v_limit integer := greatest(0, least(coalesce(p_recent_limit, 20), 100));
  v_queued boolean;
  v_week jsonb;
  v_recent jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;

  v_rule := private.progression_active_rule();
  SELECT * INTO v_row FROM public.user_progression AS p WHERE p.user_id = v_caller;
  v_queued := EXISTS (SELECT 1 FROM private.progression_recompute_queue AS q
                       WHERE q.user_id = v_caller);
  v_tz := private.progression_user_timezone(v_caller);
  v_today := (now() AT TIME ZONE v_tz)::date;
  v_week_start := date_trunc('week', v_today)::date;

  IF v_row.user_id IS NULL THEN
    RETURN jsonb_build_object(
      'schema_version', 1,
      'status', 'pending',
      'queued', v_queued,
      'rule_version', v_rule.version);
  END IF;

  v_title := private.progression_title(v_row.level, v_rule.config);

  SELECT jsonb_build_object(
      'week_start', v_week_start,
      'xp', coalesce(sum(e.xp), 0),
      'ranked_xp', coalesce(sum(e.xp) FILTER (WHERE e.ranked), 0),
      'active_days', count(DISTINCT e.local_day) FILTER (WHERE e.source_kind = 'activity' AND e.xp > 0),
      'by_track', jsonb_build_object(
        'run', coalesce(sum(e.xp) FILTER (WHERE e.track = 'run'), 0),
        'ride', coalesce(sum(e.xp) FILTER (WHERE e.track = 'ride'), 0),
        'strength', coalesce(sum(e.xp) FILTER (WHERE e.track = 'strength'), 0),
        'move', coalesce(sum(e.xp) FILTER (WHERE e.track = 'move'), 0),
        'general', coalesce(sum(e.xp) FILTER (WHERE e.track = 'general'), 0)),
      'by_source', jsonb_build_object(
        'activity', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'activity'), 0),
        'badge_tier', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'badge_tier'), 0),
        'passport_event', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'passport_event'), 0),
        'personal_record', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'personal_record'), 0),
        'weekly_consistency', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'weekly_consistency'), 0),
        'planned_workout', coalesce(sum(e.xp) FILTER (WHERE e.source_kind = 'planned_workout'), 0)))
    INTO v_week
    FROM public.xp_events AS e
   WHERE e.user_id = v_caller AND e.revoked_at IS NULL
     AND e.local_day >= v_week_start;

  SELECT coalesce(jsonb_agg(private.progression_event_json(r.ev) ORDER BY r.occurred_at DESC, r.id DESC), '[]'::jsonb)
    INTO v_recent
    FROM (
      SELECT e AS ev, e.occurred_at, e.id FROM public.xp_events AS e
       WHERE e.user_id = v_caller AND e.revoked_at IS NULL AND e.xp > 0
       ORDER BY e.occurred_at DESC, e.id DESC
       LIMIT v_limit
    ) AS r;

  RETURN private.progression_level_json(v_row.total_xp, v_rule.config)
    || jsonb_build_object(
      'schema_version', 1,
      'status', 'ready',
      'queued', v_queued,
      'rule_version', v_row.rule_version,
      'total_xp', v_row.total_xp,
      'title', v_title ->> 'title',
      'title_key', v_title ->> 'key',
      'tracks', jsonb_build_object(
        'run', private.progression_level_json(v_row.run_xp, v_rule.config),
        'ride', private.progression_level_json(v_row.ride_xp, v_rule.config),
        'strength', private.progression_level_json(v_row.strength_xp, v_rule.config),
        'move', private.progression_level_json(v_row.move_xp, v_rule.config)),
      'general_xp', v_row.general_xp,
      'ranked_xp_week', v_row.ranked_xp_week,
      'ranked_xp_30d', v_row.ranked_xp_30d,
      'this_week', v_week,
      'recent_events', v_recent,
      'first_computed_at', v_row.first_computed_at,
      'updated_at', v_row.updated_at,
      'last_computed_at', v_row.last_computed_at)
    || private.progression_summary_extras(v_caller, v_rule.config, v_tz);
END;
$function$;

CREATE FUNCTION public.get_my_xp_events(
  p_before_occurred_at timestamptz DEFAULT NULL,
  p_before_id bigint DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_include_zero boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_events jsonb;
  v_count integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF (p_before_occurred_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = 'p_before_occurred_at and p_before_id must be given together';
  END IF;

  WITH page AS (
    SELECT e AS ev, e.occurred_at, e.id
      FROM public.xp_events AS e
     WHERE e.user_id = v_caller
       AND e.revoked_at IS NULL
       AND (p_include_zero OR e.xp > 0)
       AND (p_before_id IS NULL
            OR (e.occurred_at, e.id) < (p_before_occurred_at, p_before_id))
     ORDER BY e.occurred_at DESC, e.id DESC
     LIMIT v_limit
  )
  SELECT coalesce(jsonb_agg(private.progression_event_json(page.ev) ORDER BY page.occurred_at DESC, page.id DESC), '[]'::jsonb),
         count(*)
    INTO v_events, v_count
    FROM page;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'events', v_events,
    'next_cursor', CASE WHEN v_count = v_limit THEN jsonb_build_object(
      'before_occurred_at', v_events -> (v_count - 1) ->> 'occurred_at',
      'before_id', (v_events -> (v_count - 1) ->> 'id')::bigint) END);
END;
$function$;

CREATE FUNCTION private.progression_shared_with(p_caller uuid, p_target uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_caller IS NOT NULL AND p_target IS NOT NULL AND (
    p_caller = p_target
    OR (
      coalesce((SELECT s.share_progression FROM public.user_privacy_settings AS s
                 WHERE s.user_id = p_target), false)
      AND NOT public._is_user_socially_suspended(p_target)
      AND NOT EXISTS (
        SELECT 1 FROM public.user_blocks AS b
         WHERE (b.blocker_id = p_caller AND b.blocked_id = p_target)
            OR (b.blocker_id = p_target AND b.blocked_id = p_caller))
      AND public._can_see_user(p_caller, p_target)
    ));
$function$;

CREATE FUNCTION public.get_user_progression(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
  v_row public.user_progression;
  v_title jsonb;
  v_step integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF NOT private.progression_shared_with(v_caller, p_user_id) THEN
    RETURN jsonb_build_object('schema_version', 1, 'visible', false);
  END IF;
  SELECT * INTO v_row FROM public.user_progression AS p WHERE p.user_id = p_user_id;
  IF v_row.user_id IS NULL THEN
    RETURN jsonb_build_object('schema_version', 1, 'visible', false);
  END IF;
  v_rule := private.progression_active_rule();
  v_step := (v_rule.config #>> '{curve,step_xp}')::integer;
  v_title := private.progression_title(v_row.level, v_rule.config);
  RETURN jsonb_build_object(
    'schema_version', 1,
    'visible', true,
    'user_id', p_user_id,
    'level', v_row.level,
    'title', v_title ->> 'title',
    'title_key', v_title ->> 'key',
    'track_levels', jsonb_build_object(
      'run', private.progression_level_for_xp(v_row.run_xp, v_step),
      'ride', private.progression_level_for_xp(v_row.ride_xp, v_step),
      'strength', private.progression_level_for_xp(v_row.strength_xp, v_step),
      'move', private.progression_level_for_xp(v_row.move_xp, v_step)));
END;
$function$;

CREATE FUNCTION public.get_progression_leaderboard(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
  v_week_start date;
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_entries jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  v_rule := private.progression_active_rule();
  v_week_start := date_trunc('week',
    (now() AT TIME ZONE private.progression_user_timezone(v_caller))::date)::date;

  -- Same audience as get_exercise_leaderboard: the caller plus accepted
  -- follows, minus blocked and socially suspended accounts; others must
  -- also have opted in with share_progression. Ranked XP only.
  WITH visible AS (
    SELECT v_caller AS user_id
    UNION
    SELECT f.following_id
      FROM public.user_follows AS f
     WHERE f.follower_id = v_caller
       AND f.status = 'accepted'
       AND private.progression_shared_with(v_caller, f.following_id)
  ),
  scores AS (
    SELECT v.user_id,
           coalesce((SELECT sum(e.xp) FROM public.xp_events AS e
                      WHERE e.user_id = v.user_id AND e.revoked_at IS NULL
                        AND e.ranked AND e.local_day >= v_week_start), 0) AS ranked_xp,
           p.level
      FROM visible AS v
      JOIN public.user_progression AS p ON p.user_id = v.user_id
  ),
  ranked AS (
    SELECT s.*, row_number() OVER (ORDER BY s.ranked_xp DESC, s.user_id) AS rank
      FROM scores AS s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'rank', r.rank,
           'user_id', r.user_id,
           'display_name', coalesce(profile.display_name, 'User'),
           'avatar_url', profile.avatar_url,
           'level', r.level,
           'title', private.progression_title(r.level, v_rule.config) ->> 'title',
           'ranked_xp_week', r.ranked_xp,
           'is_self', r.user_id = v_caller) ORDER BY r.rank), '[]'::jsonb)
    INTO v_entries
    FROM (SELECT * FROM ranked ORDER BY rank LIMIT v_limit) AS r
    LEFT JOIN public.user_profiles AS profile ON profile.id = r.user_id;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'scope', 'friends_week',
    'week_start', v_week_start,
    'entries', v_entries);
END;
$function$;

-- ---------------------------------------------------------------------------
-- Account deletion
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.progression_purge_user(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_events integer;
  v_totals integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 7392));
  DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
  DELETE FROM public.xp_events WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_events = ROW_COUNT;
  DELETE FROM public.user_progression WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_totals = ROW_COUNT;
  DELETE FROM private.progression_flags WHERE user_id = p_user_id;
  DELETE FROM private.progression_source_seen WHERE user_id = p_user_id;
  DELETE FROM private.progression_legacy_workouts WHERE user_id = p_user_id;
  DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
  -- Queue rows were removed in this transaction; a later source delete in it
  -- must be able to enqueue again (progression_source_change_trigger).
  PERFORM pg_catalog.set_config('saker.progression_enqueued', '', true);
  RETURN jsonb_build_object('xp_events', v_events, 'user_progression', v_totals);
END;
$function$;

-- Same composition as 20261030101346_self_host_federation_ecosystem.sql plus
-- the progression purge. The purge runs first so the source-table deletes in
-- the core cannot re-enqueue a recompute that outlives the account (the
-- enqueue is also cascade-safe).
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_progression jsonb;
 v_result jsonb;
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 LOCK TABLE public.weight_logs,public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_planner_lock_tables();
 LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
  public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
  public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
  public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 v_progression := private.progression_purge_user(p_user_id);
 v_result := private.saker_sync_delete_account_owned_data_core(p_user_id);
 -- Source deletes above may have re-enqueued (or recorded a failed
 -- enqueue); drop those rows again.
 DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
 DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
 IF jsonb_typeof(v_result) = 'object' THEN
  RETURN v_result || jsonb_build_object('progression', v_progression);
 END IF;
 RETURN v_result;
END $$;
ALTER FUNCTION public.delete_account_owned_data(uuid)OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid)FROM PUBLIC,anon,authenticated,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid)TO service_role;

-- ---------------------------------------------------------------------------
-- Function ACLs
-- ---------------------------------------------------------------------------
DO $acl$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname = 'private'
       AND p.proname IN (
         'progression_rule_immutable', 'progression_active_rule',
         'progression_level_floor_xp', 'progression_level_for_xp',
         'progression_title', 'progression_level_json',
         'progression_user_timezone', 'progression_effort_rows',
         'progression_milestone_rows', 'progression_apply_events',
         'progression_prepare_milestones', 'progression_summary_extras',
         'progression_recompute_user', 'enqueue_progression_recompute',
         'progression_source_change_trigger',
         'process_progression_recompute_queue', 'enqueue_progression_nightly',
         'enqueue_progression_backfill', 'progression_event_json',
         'progression_shared_with', 'progression_purge_user')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$acl$;

REVOKE ALL ON FUNCTION public.get_progression_rules() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_progression(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_xp_events(timestamptz, bigint, integer, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_user_progression(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_progression_leaderboard(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_progression_rules() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_progression(integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_xp_events(timestamptz, bigint, integer, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_progression(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_progression_leaderboard(integer) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_my_progression(integer) IS
  'Caller progression summary: level, title, tracks, week, recent events. '
  'See docs/PROGRESSION_CLIENT_CONTRACT.md.';
COMMENT ON FUNCTION public.get_my_xp_events(timestamptz, bigint, integer, boolean) IS
  'Caller XP ledger page, newest first, keyset cursor (occurred_at, id).';
COMMENT ON FUNCTION public.get_user_progression(uuid) IS
  'Another athlete''s level, title and track levels when they opted in with '
  'share_progression and the caller may see them; otherwise visible=false.';
COMMENT ON FUNCTION public.get_progression_leaderboard(integer) IS
  'Friends weekly leaderboard on ranked XP: caller plus accepted follows who '
  'opted in, excluding blocked and suspended accounts.';
COMMENT ON FUNCTION public.get_progression_rules() IS
  'Published active progression rule version and its configuration.';

NOTIFY pgrst, 'reload schema';

COMMIT;
