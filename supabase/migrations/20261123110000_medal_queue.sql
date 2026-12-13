-- Forward only: Event Passport medal queue, Phase 2.
-- Plan: audits/EVENT_PASSPORT_MEDAL_QUEUE_PLAN_2026-11-22.md (Phase 2, items 7 and 8).
-- Builds on 20261123100000_race_catalog.sql (race_catalog, race_catalog_distances, race_places,
-- event_instances.place_id / approval_status).
--
-- Medal key (the per-distance id, never the label string):
--   catalog distance    race_catalog_distances.id            ^(rsu|cur)-[a-z0-9-]{1,120}$
--   approved user race  uei-<event_instances.id>-<round(m)>  ^uei-[0-9a-f-]{36}-[0-9]{1,6}$
-- Race-year id (one brief per race-year): race_catalog_distances.race_id, or uei-<uuid>.
-- art_key: R2 object key medals/<medal_key>/<sha256-16hex>.webp. The app builds the URL from
-- one fixed host and never loads a stored URL.
--
-- Tables
--   public.race_medal_briefs  one design brief per race-year (first writer wins).
--   public.race_medals        one row per medal key: queue state, priority, lease, art_key.
--   private.medal_requests    who asked for what (user, key, reason). Never readable by app
--                             roles; rows go with the account (FK auth.users ON DELETE CASCADE).
--                             race_medals and race_medal_briefs are shared and stay.
--   private.medal_worker_tokens  sha256 of each worker token, revocable.
--   App roles have no table access to any of them: RPC only.
--
-- App RPCs (authenticated only)
--   request_medal(p_medal_key, p_reason 'log'|'bookmark') -> {medal_key, status, art_key}
--     Unknown key 22023; unapproved / pending / rejected / duplicate user race PT403
--     'race_not_approved'. Idempotent per (user, key): only the first request from a user
--     inserts the ledger row, inserts or increments requested_count and takes a token from the
--     PT429 'medal_request' limit (20 per day). Priority: race date >= today (race timezone)
--     -> 0 with needed_by = race date; else 'log' -> 1; else 2. A request may improve
--     (lower) the priority, never raise it. failed / pulled keys are not requeued.
--   medal_manifest(p_keys text[]) -> setof (medal_key, status, art_key); at most 200 keys;
--     art_key only when ready; unknown keys omitted; nothing about requesters.
--
-- Worker RPCs (anon EXECUTE only; first argument p_worker_token, checked against the stored
-- sha256; a missing, unknown or revoked token raises 28000). The PC needs only the anon key and
-- the worker token, never the service-role key.
--   claim_medal_jobs(token, limit 1..10 = 3, lease 1..7200 s = 1800)
--     1. requeues expired leases (attempts >= 3 -> failed, failure_reason 'lease_expired'),
--        rows locked with SKIP LOCKED so concurrent claimers never touch the same row;
--     2. claims queued rows FOR UPDATE SKIP LOCKED ordered by priority, needed_by nulls last,
--        requested_count desc, created_at; sets claimed, attempts + 1, a new claim_token and
--        the lease. A claimed key whose race left the catalog or lost approval is marked
--        failed ('source_missing') instead of being returned.
--     Returns one jsonb per job: {job_id, medal_key, claim_token, attempts, facts{race_year_id,
--     town, state, date, year, distance_label, distance_m, sport_key, tier, theme}, brief,
--     sibling_briefs}. Facts never include a race name; for user races town and state come from
--     race_places, never from the user-typed name.
--   save_medal_brief(token, race_year_id, brief) -> the stored brief (first writer wins).
--   complete_medal_job(token, job_id, claim_token, art_key, label_in_art, provenance)
--     claimed + matching token + unexpired lease, else PT409; art_key must match the regex and
--     sit under medals/<medal_key>/, else 22023.
--   fail_medal_job(token, job_id, claim_token, reason): claimed + matching token, else PT409;
--     attempts >= 3 -> failed, else queued.
--   medal_queue_summary(token) -> {queued, claimed, ready, failed, pulled, oldest_queued_at}.
--
-- Owner-only (no grants; run as postgres in the SQL editor):
--   SELECT private.create_medal_worker_token('owner-pc');   -- returns the token once
--   UPDATE private.medal_worker_tokens SET revoked_at = now() WHERE label = 'owner-pc';
--   SELECT private.pull_medal('<medal_key>');         -- pulled; art_key kept for audit, hidden
--   SELECT private.regenerate_medal('<medal_key>');   -- queued, attempts 0, art_key NULL
--
-- Backup: race_medals, race_medal_briefs, medal_requests and medal_worker_tokens stay in the
-- R2 data backup (they are not re-importable).
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pgcrypto$
BEGIN
  IF to_regprocedure('extensions.digest(bytea,text)') IS NULL
     OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION 'medal queue requires pgcrypto in schema extensions';
  END IF;
END
$pgcrypto$;

-- 1. Tables -----------------------------------------------------------------------------------

CREATE TABLE public.race_medal_briefs (
  race_year_id text PRIMARY KEY
    CHECK (race_year_id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}$'),
  town         text NOT NULL CHECK (char_length(btrim(town)) BETWEEN 1 AND 120),
  state        text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  year         integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  palette      text NOT NULL CHECK (char_length(btrim(palette)) BETWEEN 1 AND 300),
  silhouette   text NOT NULL CHECK (char_length(btrim(silhouette)) BETWEEN 1 AND 300),
  main_motif   text NOT NULL CHECK (char_length(btrim(main_motif)) BETWEEN 1 AND 300),
  motifs       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(motifs) = 'array'),
  brief        jsonb NOT NULL
    CHECK (jsonb_typeof(brief) = 'object' AND octet_length(brief::text) <= 16384),
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- Sibling lookup: other race-years in the same town and year.
CREATE INDEX race_medal_briefs_town_year_idx
  ON public.race_medal_briefs (state, lower(town), year);

CREATE TABLE public.race_medals (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  medal_key        text NOT NULL UNIQUE
    CHECK (medal_key ~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}-[0-9]{1,6}$'),
  race_year_id     text NOT NULL
    CHECK (race_year_id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}$'),
  status           text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'ready', 'failed', 'pulled')),
  priority         smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 2),
  needed_by        date,
  claimed_at       timestamptz,
  lease_expires_at timestamptz,
  claim_token      uuid,
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  failure_reason   text CHECK (failure_reason IS NULL OR char_length(failure_reason) <= 300),
  requested_count  integer NOT NULL DEFAULT 1 CHECK (requested_count >= 0),
  art_key          text
    CHECK (art_key IS NULL OR art_key ~ '^medals/[a-z0-9-]{1,140}/[0-9a-f]{16}\.webp$'),
  label_in_art     text CHECK (label_in_art IS NULL OR char_length(label_in_art) <= 60),
  provenance       jsonb CHECK (provenance IS NULL OR (jsonb_typeof(provenance) = 'object'
                                                      AND octet_length(provenance::text) <= 32768)),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT race_medals_claim_state CHECK (
    (status = 'claimed') = (claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CONSTRAINT race_medals_ready_has_art CHECK (status <> 'ready' OR art_key IS NOT NULL)
);
-- The claim order, over queued rows only.
CREATE INDEX race_medals_queue_idx ON public.race_medals
  (priority, needed_by, requested_count DESC, created_at, id) WHERE status = 'queued';
-- Expired-lease sweep.
CREATE INDEX race_medals_lease_idx ON public.race_medals (lease_expires_at)
  WHERE status = 'claimed';

CREATE TRIGGER race_medals_touch BEFORE UPDATE ON public.race_medals
  FOR EACH ROW EXECUTE FUNCTION private.saker_race_catalog_touch();

CREATE TABLE private.medal_requests (
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  medal_key  text NOT NULL
    CHECK (medal_key ~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}-[0-9]{1,6}$'),
  reason     text NOT NULL CHECK (reason IN ('log', 'bookmark')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, medal_key)
);
-- Demand per key for the owner.
CREATE INDEX medal_requests_medal_key_idx ON private.medal_requests (medal_key);

CREATE TABLE private.medal_worker_tokens (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_sha256 bytea NOT NULL UNIQUE CHECK (octet_length(token_sha256) = 32),
  label        text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);

ALTER TABLE public.race_medal_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_medals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.medal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.medal_worker_tokens ENABLE ROW LEVEL SECURITY;

-- No policies and no app-role grants: RPC only. service_role may read the queue and briefs
-- (future owner page); it never reads requests or token hashes.
REVOKE ALL ON TABLE public.race_medal_briefs, public.race_medals
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE private.medal_requests, private.medal_worker_tokens
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.race_medal_briefs, public.race_medals TO service_role;

-- 2. Rate limit 'medal_request': 20 first-time requests per user per day ---------------------

ALTER TABLE private.social_rate_limits DROP CONSTRAINT IF EXISTS social_rate_limits_action_check;
ALTER TABLE private.social_rate_limits ADD CONSTRAINT social_rate_limits_action_check
  CHECK (action IN ('comment', 'follow', 'like', 'post', 'race_add', 'medal_request'));
ALTER TABLE private.social_rate_events DROP CONSTRAINT IF EXISTS social_rate_events_action_check;
ALTER TABLE private.social_rate_events ADD CONSTRAINT social_rate_events_action_check
  CHECK (action IN ('comment', 'follow', 'like', 'post', 'follow_notification',
                    'food_cache_update', 'race_add', 'medal_request'));
INSERT INTO private.social_rate_limits (action, window_length, max_events)
VALUES ('medal_request', interval '1 day', 20)
ON CONFLICT (action, window_length) DO NOTHING;

-- 3. Helpers ----------------------------------------------------------------------------------

-- Same rule as CatalogRace.medalLabelForMeters (lib/models/event_catalog.dart).
CREATE FUNCTION private.saker_medal_label_for_meters(p_meters numeric, p_sport_key text)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $function$
DECLARE
  v_key text := pg_catalog.lower(COALESCE(p_sport_key, ''));
  v_miles numeric;
  v_tenths numeric;
BEGIN
  IF p_meters IS NULL OR p_meters <= 0 THEN
    RETURN CASE
      WHEN v_key = 'run_5k' THEN '5K'
      WHEN v_key = 'run_10k' THEN '10K'
      WHEN v_key = 'run_half' THEN '13.1'
      WHEN v_key = 'run_marathon' THEN '26.2'
      WHEN v_key = 'run_ultra' THEN 'ULTRA'
      WHEN v_key = 'cycle_century' THEN '100 MI'
      WHEN v_key LIKE 'tri%' THEN 'TRI'
      ELSE 'RACE' END;
  END IF;
  IF abs(p_meters - 5000) <= 120 THEN RETURN '5K'; END IF;
  IF abs(p_meters - 10000) <= 200 THEN RETURN '10K'; END IF;
  IF abs(p_meters - 8000) <= 150 THEN RETURN '8K'; END IF;
  IF abs(p_meters - 15000) <= 250 THEN RETURN '15K'; END IF;
  IF abs(p_meters - 21097) <= 250 THEN RETURN '13.1'; END IF;
  IF abs(p_meters - 42195) <= 400 THEN RETURN '26.2'; END IF;
  IF abs(p_meters - 50000) <= 600 THEN RETURN '50K'; END IF;
  IF p_meters < 1000 THEN RETURN round(p_meters)::text || 'M'; END IF;
  v_miles := p_meters / 1609.344;
  IF v_miles >= 10 THEN RETURN round(v_miles)::text || ' MI'; END IF;
  v_tenths := round(v_miles * 10);
  IF v_tenths % 10 = 0 THEN RETURN (v_tenths / 10)::integer::text || ' MI'; END IF;
  RETURN round(v_tenths / 10, 1)::text || ' MI';
END;
$function$;

-- Today in the race's timezone (UTC when the name is unknown).
CREATE FUNCTION private.saker_medal_local_today(p_tz text)
RETURNS date LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  RETURN (pg_catalog.now() AT TIME ZONE COALESCE(p_tz, 'UTC'))::date;
EXCEPTION WHEN OTHERS THEN
  RETURN (pg_catalog.now() AT TIME ZONE 'UTC')::date;
END;
$function$;

-- The facts behind one medal key. No row for an unknown key, an unpublished catalog race or a
-- uei key whose metres do not match the race. approved = false for a user race that is not
-- approved, or is linked as a duplicate. Never returns a race name.
CREATE FUNCTION private.saker_medal_source(p_medal_key text)
RETURNS TABLE (
  race_year_id text, town text, state text, race_date date, race_year integer,
  distance_label text, distance_m integer, sport_key text, tier text, theme text,
  tz text, approved boolean)
LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
#variable_conflict use_column
DECLARE
  v_match text[];
BEGIN
  IF p_medal_key ~ '^(rsu|cur)-[a-z0-9-]{1,120}$' THEN
    RETURN QUERY
      SELECT d.race_id, r.city, r.state, d.date, EXTRACT(year FROM r.date)::integer,
             d.medal_label, d.distance_m, d.sport_key, d.tier, d.theme, r.timezone, true
        FROM public.race_catalog_distances d
        JOIN public.race_catalog r ON r.id = d.race_id
       WHERE d.id = p_medal_key AND r.is_published;
    RETURN;
  END IF;
  v_match := pg_catalog.regexp_match(p_medal_key,
    '^uei-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-([0-9]{1,6})$');
  IF v_match IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT 'uei-' || ei.id::text, pl.city, pl.state, ei.date, EXTRACT(year FROM ei.date)::integer,
           private.saker_medal_label_for_meters(ei.canonical_distance_meters, ei.sport_key),
           round(ei.canonical_distance_meters)::integer, ei.sport_key, NULL::text, NULL::text,
           COALESCE(ei.timezone_name, pl.timezone),
           (ei.approval_status = 'approved' AND ei.duplicate_of_event_instance_id IS NULL)
      FROM public.event_instances ei
      JOIN public.race_places pl ON pl.id = ei.place_id
     WHERE ei.id = v_match[1]::uuid
       AND ei.place_id IS NOT NULL
       AND ei.canonical_distance_meters IS NOT NULL
       AND round(ei.canonical_distance_meters)::text = v_match[2];
END;
$function$;

-- Town, state and year of one race-year id (approved / published only).
CREATE FUNCTION private.saker_medal_race_year(p_race_year_id text)
RETURNS TABLE (town text, state text, race_year integer)
LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
#variable_conflict use_column
DECLARE
  v_match text[];
BEGIN
  IF p_race_year_id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$' THEN
    RETURN QUERY
      SELECT r.city, r.state, EXTRACT(year FROM r.date)::integer
        FROM public.race_catalog r
       WHERE r.id = p_race_year_id AND r.is_published AND r.city IS NOT NULL;
    RETURN;
  END IF;
  v_match := pg_catalog.regexp_match(p_race_year_id,
    '^uei-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$');
  IF v_match IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT pl.city, pl.state, EXTRACT(year FROM ei.date)::integer
      FROM public.event_instances ei
      JOIN public.race_places pl ON pl.id = ei.place_id
     WHERE ei.id = v_match[1]::uuid
       AND ei.approval_status = 'approved'
       AND ei.duplicate_of_event_instance_id IS NULL;
END;
$function$;

-- Raises 28000 unless p_token hashes to an unrevoked worker token.
CREATE FUNCTION private.saker_medal_worker_check(p_token text)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  IF p_token IS NULL OR char_length(p_token) NOT BETWEEN 32 AND 200 OR NOT EXISTS (
       SELECT 1 FROM private.medal_worker_tokens t
        WHERE t.token_sha256 = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
          AND t.revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Invalid worker token.' USING ERRCODE = '28000';
  END IF;
END;
$function$;

-- One claimed job in the worker contract shape.
CREATE FUNCTION private.saker_medal_job_json(p_job_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_job public.race_medals%ROWTYPE;
  v_src record;
BEGIN
  SELECT * INTO v_job FROM public.race_medals m WHERE m.id = p_job_id;
  SELECT * INTO v_src FROM private.saker_medal_source(v_job.medal_key) s LIMIT 1;
  RETURN jsonb_build_object(
    'job_id', v_job.id,
    'medal_key', v_job.medal_key,
    'claim_token', v_job.claim_token,
    'attempts', v_job.attempts,
    'facts', jsonb_build_object(
      'race_year_id', v_src.race_year_id,
      'town', v_src.town,
      'state', v_src.state,
      'date', to_char(v_src.race_date, 'YYYY-MM-DD'),
      'year', v_src.race_year,
      'distance_label', v_src.distance_label,
      'distance_m', v_src.distance_m,
      'sport_key', v_src.sport_key,
      'tier', v_src.tier,
      'theme', v_src.theme),
    'brief', (SELECT b.brief FROM public.race_medal_briefs b
               WHERE b.race_year_id = v_src.race_year_id),
    'sibling_briefs', COALESCE((
      SELECT jsonb_agg(b.brief ORDER BY b.created_at, b.race_year_id)
        FROM public.race_medal_briefs b
       WHERE b.state = v_src.state
         AND lower(b.town) = lower(v_src.town)
         AND b.year = v_src.race_year
         AND b.race_year_id <> v_src.race_year_id), '[]'::jsonb));
END;
$function$;

-- 4. App RPCs ---------------------------------------------------------------------------------

CREATE FUNCTION public.request_medal(p_medal_key text, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_src record;
  v_priority smallint;
  v_needed date;
  v_first boolean;
  v_row public.race_medals%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to request a medal.' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('log', 'bookmark') THEN
    RAISE EXCEPTION 'Reason must be log or bookmark.' USING ERRCODE = '22023';
  END IF;
  IF p_medal_key IS NULL
     OR p_medal_key !~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}-[0-9]{1,6}$' THEN
    RAISE EXCEPTION 'Unknown medal.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_src FROM private.saker_medal_source(p_medal_key) s LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown medal.' USING ERRCODE = '22023';
  END IF;
  IF NOT v_src.approved THEN
    RAISE EXCEPTION 'race_not_approved' USING ERRCODE = 'PT403';
  END IF;

  IF v_src.race_date >= private.saker_medal_local_today(v_src.tz) THEN
    v_priority := 0;
    v_needed := v_src.race_date;
  ELSIF p_reason = 'log' THEN
    v_priority := 1;
  ELSE
    v_priority := 2;
  END IF;

  INSERT INTO private.medal_requests (user_id, medal_key, reason)
  VALUES (v_uid, p_medal_key, p_reason)
  ON CONFLICT (user_id, medal_key) DO NOTHING;
  v_first := FOUND;

  IF v_first THEN
    -- 20 per day (PT429 rolls the whole call back, ledger row included).
    PERFORM private.saker_take_social_rate_token(v_uid, 'medal_request');
    INSERT INTO public.race_medals AS m (medal_key, race_year_id, priority, needed_by)
    VALUES (p_medal_key, v_src.race_year_id, v_priority, v_needed)
    ON CONFLICT (medal_key) DO UPDATE
      SET requested_count = m.requested_count + 1,
          priority = LEAST(m.priority, EXCLUDED.priority),
          needed_by = CASE WHEN EXCLUDED.priority < m.priority THEN EXCLUDED.needed_by
                           ELSE m.needed_by END,
          updated_at = now()
    RETURNING * INTO v_row;
  ELSE
    -- A repeat never counts; it may still improve the priority (bookmark, then log).
    UPDATE public.race_medals m
       SET priority = v_priority, needed_by = v_needed, updated_at = now()
     WHERE m.medal_key = p_medal_key AND v_priority < m.priority;
    SELECT * INTO v_row FROM public.race_medals m WHERE m.medal_key = p_medal_key;
    IF NOT FOUND THEN
      INSERT INTO public.race_medals AS m (medal_key, race_year_id, priority, needed_by)
      VALUES (p_medal_key, v_src.race_year_id, v_priority, v_needed)
      ON CONFLICT (medal_key) DO UPDATE SET updated_at = m.updated_at
      RETURNING * INTO v_row;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'medal_key', v_row.medal_key,
    'status', v_row.status,
    'art_key', CASE WHEN v_row.status = 'ready' THEN v_row.art_key END);
END;
$function$;

CREATE FUNCTION public.medal_manifest(p_keys text[])
RETURNS TABLE (medal_key text, status text, art_key text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to load medals.' USING ERRCODE = '42501';
  END IF;
  IF p_keys IS NULL OR cardinality(p_keys) = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_keys) > 200 THEN
    RAISE EXCEPTION 'At most 200 medal keys per call.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT m.medal_key, m.status, CASE WHEN m.status = 'ready' THEN m.art_key END
      FROM public.race_medals m
     WHERE m.medal_key = ANY (p_keys)
     ORDER BY m.medal_key;
END;
$function$;

-- 5. Worker RPCs ------------------------------------------------------------------------------

CREATE FUNCTION public.claim_medal_jobs(
  p_worker_token text,
  p_limit integer DEFAULT 3,
  p_lease_seconds integer DEFAULT 1800
)
RETURNS SETOF jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 3), 1), 10);
  v_lease interval := make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 1800), 1), 7200));
  v_ids bigint[];
BEGIN
  PERFORM private.saker_medal_worker_check(p_worker_token);

  -- 1. Expired leases go back to the queue (or to failed after 3 attempts). SKIP LOCKED: a row
  --    another claimer is sweeping or working is left to it; the status re-check makes a
  --    repeated sweep a no-op.
  UPDATE public.race_medals m
     SET status = CASE WHEN m.attempts >= 3 THEN 'failed' ELSE 'queued' END,
         failure_reason = 'lease_expired',
         claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE m.id IN (
           SELECT e.id FROM public.race_medals e
            WHERE e.status = 'claimed' AND e.lease_expires_at <= now()
            ORDER BY e.lease_expires_at
            LIMIT 200
            FOR UPDATE SKIP LOCKED)
     AND m.status = 'claimed' AND m.lease_expires_at <= now();

  -- 2. Claim.
  WITH picked AS (
    SELECT q.id FROM public.race_medals q
     WHERE q.status = 'queued'
     ORDER BY q.priority, q.needed_by NULLS LAST, q.requested_count DESC, q.created_at, q.id
     LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.race_medals m
       SET status = 'claimed', attempts = m.attempts + 1,
           claim_token = pg_catalog.gen_random_uuid(), claimed_at = now(),
           lease_expires_at = now() + v_lease, updated_at = now()
      FROM picked
     WHERE m.id = picked.id AND m.status = 'queued'
    RETURNING m.id
  )
  SELECT COALESCE(array_agg(claimed.id), ARRAY[]::bigint[]) INTO v_ids FROM claimed;

  -- A race that left the catalog or lost approval since the request: not handed out.
  UPDATE public.race_medals m
     SET status = 'failed', failure_reason = 'source_missing',
         claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE m.id = ANY (v_ids)
     AND NOT EXISTS (SELECT 1 FROM private.saker_medal_source(m.medal_key) s
                      WHERE s.approved AND s.town IS NOT NULL);

  RETURN QUERY
    SELECT private.saker_medal_job_json(m.id)
      FROM public.race_medals m
     WHERE m.id = ANY (v_ids) AND m.status = 'claimed'
     ORDER BY m.priority, m.needed_by NULLS LAST, m.requested_count DESC, m.created_at, m.id;
END;
$function$;

CREATE FUNCTION public.save_medal_brief(p_worker_token text, p_race_year_id text, p_brief jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_ry record;
  v_motifs jsonb;
  v_stored jsonb;
BEGIN
  PERFORM private.saker_medal_worker_check(p_worker_token);
  IF p_race_year_id IS NULL
     OR p_race_year_id !~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}$' THEN
    RAISE EXCEPTION 'Unknown race.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_ry FROM private.saker_medal_race_year(p_race_year_id) r LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown race.' USING ERRCODE = '22023';
  END IF;
  IF p_brief IS NULL OR jsonb_typeof(p_brief) <> 'object' OR octet_length(p_brief::text) > 16384
     OR jsonb_typeof(p_brief -> 'silhouette') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_brief -> 'palette') IS DISTINCT FROM 'string'
     OR jsonb_typeof(p_brief -> 'main_motif') IS DISTINCT FROM 'string'
     OR char_length(btrim(p_brief ->> 'silhouette')) NOT BETWEEN 1 AND 300
     OR char_length(btrim(p_brief ->> 'palette')) NOT BETWEEN 1 AND 300
     OR char_length(btrim(p_brief ->> 'main_motif')) NOT BETWEEN 1 AND 300
     OR (p_brief ? 'motifs' AND jsonb_typeof(p_brief -> 'motifs') NOT IN ('array', 'null')) THEN
    RAISE EXCEPTION 'Brief needs silhouette, palette and main_motif (1..300 characters).'
      USING ERRCODE = '22023';
  END IF;
  v_motifs := CASE WHEN jsonb_typeof(p_brief -> 'motifs') = 'array' THEN p_brief -> 'motifs'
                   ELSE '[]'::jsonb END;

  -- First writer wins: a concurrent second writer gets the stored brief back.
  INSERT INTO public.race_medal_briefs
    (race_year_id, town, state, year, palette, silhouette, main_motif, motifs, brief)
  VALUES (p_race_year_id, v_ry.town, v_ry.state, v_ry.race_year, p_brief ->> 'palette',
          p_brief ->> 'silhouette', p_brief ->> 'main_motif', v_motifs, p_brief)
  ON CONFLICT (race_year_id) DO NOTHING;

  SELECT b.brief INTO v_stored FROM public.race_medal_briefs b WHERE b.race_year_id = p_race_year_id;
  RETURN v_stored;
END;
$function$;

CREATE FUNCTION public.complete_medal_job(
  p_worker_token text,
  p_job_id bigint,
  p_claim_token uuid,
  p_art_key text,
  p_label_in_art text,
  p_provenance jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_job public.race_medals%ROWTYPE;
BEGIN
  PERFORM private.saker_medal_worker_check(p_worker_token);
  SELECT * INTO v_job FROM public.race_medals m WHERE m.id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.status <> 'claimed' OR p_claim_token IS NULL
     OR v_job.claim_token IS DISTINCT FROM p_claim_token OR v_job.lease_expires_at <= now() THEN
    RAISE EXCEPTION 'claim_not_held' USING ERRCODE = 'PT409';
  END IF;
  IF p_art_key IS NULL OR p_art_key !~ '^medals/[a-z0-9-]{1,140}/[0-9a-f]{16}\.webp$'
     OR left(p_art_key, char_length(v_job.medal_key) + 8) <> 'medals/' || v_job.medal_key || '/' THEN
    RAISE EXCEPTION 'art_key must be medals/<medal_key>/<16 hex>.webp' USING ERRCODE = '22023';
  END IF;
  IF p_label_in_art IS NOT NULL AND char_length(p_label_in_art) > 60 THEN
    RAISE EXCEPTION 'label_in_art must be at most 60 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_provenance IS NOT NULL AND (jsonb_typeof(p_provenance) <> 'object'
                                   OR octet_length(p_provenance::text) > 32768) THEN
    RAISE EXCEPTION 'provenance must be a JSON object up to 32 KB.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.race_medals m
     SET status = 'ready', art_key = p_art_key, label_in_art = p_label_in_art,
         provenance = p_provenance, failure_reason = NULL,
         claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE m.id = p_job_id;
  RETURN jsonb_build_object('job_id', v_job.id, 'medal_key', v_job.medal_key, 'status', 'ready');
END;
$function$;

CREATE FUNCTION public.fail_medal_job(
  p_worker_token text,
  p_job_id bigint,
  p_claim_token uuid,
  p_reason text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_job public.race_medals%ROWTYPE;
  v_status text;
BEGIN
  PERFORM private.saker_medal_worker_check(p_worker_token);
  SELECT * INTO v_job FROM public.race_medals m WHERE m.id = p_job_id FOR UPDATE;
  IF NOT FOUND OR v_job.status <> 'claimed' OR p_claim_token IS NULL
     OR v_job.claim_token IS DISTINCT FROM p_claim_token THEN
    RAISE EXCEPTION 'claim_not_held' USING ERRCODE = 'PT409';
  END IF;
  v_status := CASE WHEN v_job.attempts >= 3 THEN 'failed' ELSE 'queued' END;
  UPDATE public.race_medals m
     SET status = v_status,
         failure_reason = left(COALESCE(NULLIF(btrim(p_reason), ''), 'unspecified'), 300),
         claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL, updated_at = now()
   WHERE m.id = p_job_id;
  RETURN jsonb_build_object('job_id', v_job.id, 'medal_key', v_job.medal_key, 'status', v_status);
END;
$function$;

CREATE FUNCTION public.medal_queue_summary(p_worker_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM private.saker_medal_worker_check(p_worker_token);
  SELECT jsonb_build_object(
           'queued', count(*) FILTER (WHERE m.status = 'queued'),
           'claimed', count(*) FILTER (WHERE m.status = 'claimed'),
           'ready', count(*) FILTER (WHERE m.status = 'ready'),
           'failed', count(*) FILTER (WHERE m.status = 'failed'),
           'pulled', count(*) FILTER (WHERE m.status = 'pulled'),
           'oldest_queued_at', min(m.created_at) FILTER (WHERE m.status = 'queued'))
    INTO v_result
    FROM public.race_medals m;
  RETURN v_result;
END;
$function$;

-- 6. Owner-only -------------------------------------------------------------------------------

CREATE FUNCTION private.create_medal_worker_token(p_label text)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  v_token text;
BEGIN
  IF p_label IS NULL OR char_length(btrim(p_label)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Label must be 1 to 80 characters.' USING ERRCODE = '22023';
  END IF;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO private.medal_worker_tokens (token_sha256, label)
  VALUES (extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), btrim(p_label));
  RETURN v_token;
END;
$function$;

CREATE FUNCTION private.pull_medal(p_medal_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  v_row public.race_medals%ROWTYPE;
BEGIN
  UPDATE public.race_medals m
     SET status = 'pulled', claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL,
         updated_at = now()
   WHERE m.medal_key = p_medal_key
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No medal %.', p_medal_key USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('medal_key', v_row.medal_key, 'status', v_row.status,
                            'art_key_kept', v_row.art_key);
END;
$function$;

CREATE FUNCTION private.regenerate_medal(p_medal_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  v_row public.race_medals%ROWTYPE;
BEGIN
  UPDATE public.race_medals m
     SET status = 'queued', attempts = 0, art_key = NULL, label_in_art = NULL, provenance = NULL,
         failure_reason = NULL, claim_token = NULL, claimed_at = NULL, lease_expires_at = NULL,
         updated_at = now()
   WHERE m.medal_key = p_medal_key
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No medal %.', p_medal_key USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('medal_key', v_row.medal_key, 'status', v_row.status);
END;
$function$;

-- 7. Function ACLs ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.saker_medal_label_for_meters(numeric, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_medal_local_today(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_medal_source(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_medal_race_year(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_medal_worker_check(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_medal_job_json(bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.create_medal_worker_token(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.pull_medal(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.regenerate_medal(text) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_medal(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.medal_manifest(text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_medal(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.medal_manifest(text[]) TO authenticated;

REVOKE ALL ON FUNCTION public.claim_medal_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_medal_brief(text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.medal_queue_summary(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_medal_jobs(text, integer, integer) TO anon;
GRANT EXECUTE ON FUNCTION public.save_medal_brief(text, text, jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) TO anon;
GRANT EXECUTE ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) TO anon;
GRANT EXECUTE ON FUNCTION public.medal_queue_summary(text) TO anon;

-- 8. Comments ---------------------------------------------------------------------------------

COMMENT ON TABLE public.race_medal_briefs IS
  'Event Passport medal design brief per race-year (race_catalog.id or uei-<event_instance uuid>): town, state and year from the catalog or race_places, palette, silhouette, main motif and the full brief JSON. Written once by the medal worker (save_medal_brief, first writer wins) and reused by every later distance. No app-role access.';
COMMENT ON TABLE public.race_medals IS
  'Event Passport on-demand medal queue, one row per medal key (race_catalog_distances.id or uei-<event_instance uuid>-<metres>). Status queued|claimed|ready|failed|pulled; priority 0 upcoming race, 1 logged past race, 2 bookmark of a past race. Shared across users; no requester columns. App roles use request_medal / medal_manifest; the PC worker uses the token-gated worker RPCs.';
COMMENT ON COLUMN public.race_medals.art_key IS
  'R2 object key medals/<medal_key>/<sha256-16hex>.webp. The app builds the URL from its fixed medals host and never loads a stored URL. Kept for audit when pulled; medal_manifest shows it only when ready.';
COMMENT ON COLUMN public.race_medals.needed_by IS 'Race date of an upcoming race (priority 0), else NULL.';
COMMENT ON COLUMN public.race_medals.requested_count IS 'Distinct users who requested this key (first request per user only).';
COMMENT ON COLUMN public.race_medals.label_in_art IS 'Exact lettering the worker verified in the art (town, distance, year or rim date).';
COMMENT ON TABLE private.medal_requests IS
  'Medal request ledger: which user requested which medal key, and why (log or bookmark). Never readable by app roles. Rows go with the account (ON DELETE CASCADE); the shared race_medals rows stay.';
COMMENT ON TABLE private.medal_worker_tokens IS
  'sha256 of medal worker tokens (private.create_medal_worker_token returns the token once). Revoke with revoked_at.';
COMMENT ON FUNCTION public.request_medal(text, text) IS
  'Event Passport: request the medal for a catalog distance or an approved user race (reason log|bookmark). Idempotent per user and key; first requests count toward 20/day (PT429). Unknown key 22023, unapproved user race PT403. Returns {medal_key, status, art_key (ready only)}. authenticated only.';
COMMENT ON FUNCTION public.medal_manifest(text[]) IS
  'Event Passport: status and art_key (ready only) for up to 200 medal keys; unknown keys omitted; no requester data. authenticated only.';
COMMENT ON FUNCTION public.claim_medal_jobs(text, integer, integer) IS
  'Medal worker: requeue expired leases (3 attempts -> failed), then claim up to p_limit (1..10) queued jobs with SKIP LOCKED in priority order under a lease (1..7200 s). Returns jobs with facts (never a race name), the stored brief and sibling briefs. anon EXECUTE + worker token only.';
COMMENT ON FUNCTION public.save_medal_brief(text, text, jsonb) IS
  'Medal worker: store the race-year brief if none exists (first writer wins) and return the stored brief. anon EXECUTE + worker token only.';
COMMENT ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) IS
  'Medal worker: mark a claimed job ready with its art_key (medals/<medal_key>/<16 hex>.webp). Needs the claim token and an unexpired lease (PT409). anon EXECUTE + worker token only.';
COMMENT ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) IS
  'Medal worker: report a failed attempt; requeued, or failed after 3 attempts. Needs the claim token (PT409). anon EXECUTE + worker token only.';
COMMENT ON FUNCTION public.medal_queue_summary(text) IS
  'Medal worker: queue counts per status and the oldest queued request time (backlog). anon EXECUTE + worker token only.';
COMMENT ON FUNCTION private.create_medal_worker_token(text) IS
  'Owner only: create a medal worker token; stores its sha256 and returns the token once.';
COMMENT ON FUNCTION private.pull_medal(text) IS
  'Owner only: set a medal to pulled (the app shows the placeholder); art_key is kept for audit.';
COMMENT ON FUNCTION private.regenerate_medal(text) IS
  'Owner only: requeue a medal with attempts 0 and art_key NULL; the worker writes a new hashed file name.';
COMMENT ON FUNCTION private.saker_medal_source(text) IS
  'Facts behind a medal key (catalog distance or user race); never a race name. approved is false for an unapproved or duplicate user race.';
COMMENT ON FUNCTION private.saker_medal_race_year(text) IS 'Town, state and year of a published catalog race-year or an approved user race.';
COMMENT ON FUNCTION private.saker_medal_worker_check(text) IS 'Raises 28000 unless the token hashes to an unrevoked medal worker token.';
COMMENT ON FUNCTION private.saker_medal_job_json(bigint) IS 'One claimed medal job in the worker contract shape.';
COMMENT ON FUNCTION private.saker_medal_label_for_meters(numeric, text) IS 'Medal distance label from metres; mirrors CatalogRace.medalLabelForMeters.';
COMMENT ON FUNCTION private.saker_medal_local_today(text) IS 'Today in the given IANA timezone, UTC when unknown.';

NOTIFY pgrst, 'reload schema';
COMMIT;
