-- Forward only: the built-in AI allowance ledger (ADR-0009 decisions 4, 6 and 9; cost plan
-- package 1-B). Requires 20261121100000_pro_entitlements.sql (it reuses that file's
-- private.saker_billing_require_api_role and pg_cron).
--
-- The Saker API route POST /v1/ai/messages (server/saker-api/src/hosted-ai.ts) is the only
-- writer. Before it calls Anthropic it reserves the request's worst-case model fee; after the
-- reply it settles the real fee from the reply's token counts, or releases the reservation
-- when Anthropic cleanly refused the request and billed nothing.
--
-- Spend is never lost. A reservation that is not settled within 10 minutes (a crash, or a
-- settle call that kept failing) is charged at its worst case: the account's next reservation
-- charges its own expired reservations, and the daily job charges everyone else's. Until it is
-- charged, an expired reservation keeps counting against the account and the service day, so
-- nothing is ever under-counted. A late settle for a reservation that was already charged
-- records nothing more, so the worst case is never reduced.
--
--   private.ai_usage_ledger         one row per account, UTC month and model: requests, input,
--                                   output, cache-read and cache-write tokens, fee in micro-USD
--   private.ai_user_daily_spend     one row per account and UTC day: fee in micro-USD; kept 35 days
--   private.ai_reservations         open worst-case reservations, charged when they expire
--   private.ai_global_daily_spend   one row per UTC day for the whole service; no account data
--   private.ai_service_control      one row: paused = true refuses every hosted AI call at once
--
-- Allowance (ADR-0009 decision 4). The limits live only in private.ai_allowance_limits():
--   tier full        under $2.00 of model fees this UTC month: both models
--   tier haiku_only  from $2.00 to $3.00: Claude Haiku 5.5 only; Sonnet is refused with
--                    allowance_sonnet_exhausted (the API never swaps models; the app decides)
--   tier daily       from $3.00: $0.05 of Claude Haiku 5.5 per UTC day
--   tier exhausted   from $3.00 and the day's $0.05 used: allowance_exhausted
-- The $0.05 daily amount counts ALL of that UTC day's spend, including spend from before the
-- account crossed $3.00 that day. A reservation must fit entirely inside the tier, so a Haiku
-- request whose worst case is over $0.05 never fits the daily tier: with max_tokens 16,384
-- that is any prompt of more than about 95,000 counted tokens, whose margin-padded estimate
-- crosses Haiku's 100,000-token price step. Such a request is refused with
-- allowance_request_too_large (too large for what is left), not allowance_exhausted.
-- Why $3.00: ADR-0009 estimates $1.10 a month in model fees per subscriber against about
-- $3.20 of net revenue per subscriber-month, so a hard monthly ceiling of $3.00 keeps even
-- the heaviest subscriber at or under break-even before the daily amount. $0.05 a day is
-- about 25 typical Haiku coach messages and at most $1.55 a month more.
-- The global daily budget (env SAKER_AI_DAILY_BUDGET_USD, passed by the API) is checked the
-- same way and refuses everyone with service_budget_reached once reached.
--
-- Access:
--   * Every table is in schema private, has RLS on, no policies and no client grant.
--   * The API's restricted saker_semantic role (no USAGE on public or private) gets six
--     SECURITY DEFINER functions in schema saker_semantic, EXECUTE for saker_semantic only,
--     each also checking its caller with private.saker_billing_require_api_role():
--       ai_precheck, ai_reserve, ai_settle, ai_release, ai_allowance, ai_global_spend
--   * public.get_my_ai_allowance() is the app's read: the caller's own tier and percent used,
--     from auth.uid() only. public.export_my_ai_usage() is the caller's own monthly totals for
--     data export. anon has no EXECUTE and a call without a user raises 42501.
--   * Locks: writers take the account's transaction advisory lock first, then global day rows
--     in ascending day order. The daily sweep only try-locks accounts and skips locked rows.
--     Concurrent reservations for one account are serialized and nothing can deadlock.
--
-- Account data:
--   * Erase: the ledger and daily rows reference auth.users ON DELETE CASCADE; delete-account
--     removes the auth user, so erasure removes them. A reservation in flight loses its account
--     id (ON DELETE SET NULL) and is then charged to the service day only. The global day rows
--     hold no account id.
--   * Export: public.export_my_ai_usage() returns the caller's own ledger rows.
--   * No prompt, reply, image or key is stored anywhere: token counts and fees only.
--
-- Additive: older app builds never call these functions, and nothing existing changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $precheck$
BEGIN
  IF to_regprocedure('private.saker_billing_require_api_role()') IS NULL THEN
    RAISE EXCEPTION 'hosted AI ledger requires 20261121100000_pro_entitlements.sql';
  END IF;
END
$precheck$;

-- Tables ------------------------------------------------------------------------------------

CREATE TABLE private.ai_usage_ledger (
  user_id            uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  month              date NOT NULL CHECK (pg_catalog.date_part('day', month) = 1),
  model              text NOT NULL CHECK (model IN ('claude-haiku-5-5', 'claude-sonnet-5-5')),
  request_count      integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  input_tokens       bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens  bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_micro_usd     bigint NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, month, model)
);

CREATE TABLE private.ai_user_daily_spend (
  user_id        uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  day            date NOT NULL,
  cost_micro_usd bigint NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
  PRIMARY KEY (user_id, day)
);

CREATE TABLE private.ai_reservations (
  id                 uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  -- NULL once the account is erased: the reservation is then charged to the service day only.
  user_id            uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  model              text NOT NULL CHECK (model IN ('claude-haiku-5-5', 'claude-sonnet-5-5')),
  day                date NOT NULL,
  month              date NOT NULL,
  reserved_micro_usd bigint NOT NULL CHECK (reserved_micro_usd BETWEEN 1 AND 5000000),
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  CHECK (expires_at > created_at)
);

CREATE INDEX ai_reservations_user_id_idx ON private.ai_reservations (user_id);
CREATE INDEX ai_reservations_day_idx ON private.ai_reservations (day);
CREATE INDEX ai_reservations_expires_at_idx ON private.ai_reservations (expires_at);

CREATE TABLE private.ai_global_daily_spend (
  day                date PRIMARY KEY,
  request_count      integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  input_tokens       bigint NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      bigint NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cache_read_tokens  bigint NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cost_micro_usd     bigint NOT NULL DEFAULT 0 CHECK (cost_micro_usd >= 0),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE private.ai_service_control (
  id         boolean PRIMARY KEY DEFAULT true CHECK (id),
  paused     boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO private.ai_service_control (id, paused) VALUES (true, false);

ALTER TABLE private.ai_usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_user_daily_spend ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_global_daily_spend ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.ai_service_control ENABLE ROW LEVEL SECURITY;
-- No policies: RLS denies every client role. No grants either.
REVOKE ALL ON TABLE private.ai_usage_ledger, private.ai_user_daily_spend,
  private.ai_reservations, private.ai_global_daily_spend, private.ai_service_control
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Allowance rules and accounting (private) ---------------------------------------------------

-- The one place the allowance limits are defined, in micro-USD (1 USD = 1,000,000).
CREATE FUNCTION private.ai_allowance_limits(
  OUT full_month_micro bigint,
  OUT hard_month_micro bigint,
  OUT daily_micro bigint,
  OUT reservation_ttl interval)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT 2000000::bigint,             -- $2.00 a month with both models (ADR-0009 decision 4)
         3000000::bigint,             -- $3.00 hard monthly ceiling for Claude Haiku 5.5
         50000::bigint,               -- $0.05 a UTC day of Claude Haiku 5.5 after the ceiling;
                                      -- counts all of that day's spend
         interval '10 minutes';       -- unsettled reservations are charged after this
$function$;

-- The account's tier and percent of the $2.00 monthly allowance used, from charged fees only.
CREATE FUNCTION private.ai_allowance_state(p_user_id uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_limits record;
  v_month date := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC')::date;
  v_day date := (p_now AT TIME ZONE 'UTC')::date;
  v_month_cost bigint;
  v_day_cost bigint;
  v_tier text;
BEGIN
  SELECT * INTO v_limits FROM private.ai_allowance_limits();
  SELECT COALESCE(sum(l.cost_micro_usd), 0)::bigint INTO v_month_cost
    FROM private.ai_usage_ledger AS l
   WHERE l.user_id = p_user_id AND l.month = v_month;
  SELECT COALESCE(sum(d.cost_micro_usd), 0)::bigint INTO v_day_cost
    FROM private.ai_user_daily_spend AS d
   WHERE d.user_id = p_user_id AND d.day = v_day;
  v_tier := CASE
    WHEN v_month_cost < v_limits.full_month_micro THEN 'full'
    WHEN v_month_cost < v_limits.hard_month_micro THEN 'haiku_only'
    WHEN v_day_cost < v_limits.daily_micro THEN 'daily'
    ELSE 'exhausted' END;
  RETURN pg_catalog.jsonb_build_object(
    'tier', v_tier,
    'percent_used', LEAST(100, (v_month_cost * 100) / v_limits.full_month_micro)::integer);
END;
$function$;

-- Adds one request's fee to the service day and, when the account still exists, to its
-- ledger month and day. Callers hold the account's advisory lock (or have no account).
CREATE FUNCTION private.ai_record_fee(
  p_user_id uuid, p_model text, p_day date, p_month date,
  p_input bigint, p_output bigint, p_cache_read bigint, p_cache_write bigint,
  p_cost bigint, p_now timestamptz)
RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
BEGIN
  INSERT INTO private.ai_global_daily_spend AS g (day, request_count, input_tokens,
    output_tokens, cache_read_tokens, cache_write_tokens, cost_micro_usd, updated_at)
  VALUES (p_day, 1, p_input, p_output, p_cache_read, p_cache_write, p_cost, p_now)
  ON CONFLICT (day) DO UPDATE
     SET request_count = g.request_count + 1,
         input_tokens = g.input_tokens + EXCLUDED.input_tokens,
         output_tokens = g.output_tokens + EXCLUDED.output_tokens,
         cache_read_tokens = g.cache_read_tokens + EXCLUDED.cache_read_tokens,
         cache_write_tokens = g.cache_write_tokens + EXCLUDED.cache_write_tokens,
         cost_micro_usd = g.cost_micro_usd + EXCLUDED.cost_micro_usd,
         updated_at = EXCLUDED.updated_at;

  IF p_user_id IS NULL OR NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RETURN false;
  END IF;

  INSERT INTO private.ai_usage_ledger AS l (user_id, month, model, request_count,
    input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro_usd,
    updated_at)
  VALUES (p_user_id, p_month, p_model, 1, p_input, p_output, p_cache_read, p_cache_write,
          p_cost, p_now)
  ON CONFLICT (user_id, month, model) DO UPDATE
     SET request_count = l.request_count + 1,
         input_tokens = l.input_tokens + EXCLUDED.input_tokens,
         output_tokens = l.output_tokens + EXCLUDED.output_tokens,
         cache_read_tokens = l.cache_read_tokens + EXCLUDED.cache_read_tokens,
         cache_write_tokens = l.cache_write_tokens + EXCLUDED.cache_write_tokens,
         cost_micro_usd = l.cost_micro_usd + EXCLUDED.cost_micro_usd,
         updated_at = EXCLUDED.updated_at;

  INSERT INTO private.ai_user_daily_spend AS d (user_id, day, cost_micro_usd)
  VALUES (p_user_id, p_day, p_cost)
  ON CONFLICT (user_id, day) DO UPDATE
     SET cost_micro_usd = d.cost_micro_usd + EXCLUDED.cost_micro_usd;
  RETURN true;
END;
$function$;

-- Charges one account's expired reservations at their worst case, oldest day first (so
-- global day rows are locked in ascending order). The caller holds the account's lock.
CREATE FUNCTION private.ai_charge_expired(p_user_id uuid, p_now timestamptz)
RETURNS integer LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  r record;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT x.id, x.user_id, x.model, x.day, x.month, x.reserved_micro_usd
      FROM private.ai_reservations AS x
     WHERE x.user_id = p_user_id AND x.expires_at <= p_now
     ORDER BY x.day, x.id
       FOR UPDATE
  LOOP
    DELETE FROM private.ai_reservations AS x WHERE x.id = r.id;
    PERFORM private.ai_record_fee(r.user_id, r.model, r.day, r.month, 0, 0, 0, 0,
                                  r.reserved_micro_usd, p_now);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- Every expired reservation, charged at its worst case: rows of erased accounts to the service
-- day, rows of accounts whose lock is free to the account too. Rows another transaction holds,
-- and accounts that are busy, are left for the next run; they keep counting meanwhile.
CREATE FUNCTION private.ai_sweep_expired(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql VOLATILE SET search_path = '' AS $function$
DECLARE
  r record;
  v_count integer := 0;
BEGIN
  FOR r IN
    SELECT x.id, x.user_id, x.model, x.day, x.month, x.reserved_micro_usd
      FROM private.ai_reservations AS x
     WHERE x.expires_at <= p_now
     ORDER BY x.day, x.id
       FOR UPDATE SKIP LOCKED
  LOOP
    IF r.user_id IS NOT NULL AND NOT pg_catalog.pg_try_advisory_xact_lock(
         pg_catalog.hashtextextended('saker-hosted-ai:' || r.user_id::text, 0)) THEN
      CONTINUE;
    END IF;
    DELETE FROM private.ai_reservations AS x WHERE x.id = r.id;
    PERFORM private.ai_record_fee(r.user_id, r.model, r.day, r.month, 0, 0, 0, 0,
                                  r.reserved_micro_usd, p_now);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- Whether a request of p_worst_micro fits now. No locks and no writes: ai_reserve calls it
-- under the locks, ai_precheck calls it with p_worst_micro = 1 as a cheap early refusal.
-- Every reservation row counts, expired or not, until it is charged.
CREATE FUNCTION private.ai_decide(
  p_user_id uuid, p_model text, p_worst_micro bigint, p_daily_budget_micro bigint,
  p_now timestamptz)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_day date := (p_now AT TIME ZONE 'UTC')::date;
  v_month date := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC')::date;
  v_limits record;
  v_global bigint;
  v_month_committed bigint;
  v_day_committed bigint;
BEGIN
  SELECT * INTO v_limits FROM private.ai_allowance_limits();
  v_global := COALESCE((SELECT g.cost_micro_usd FROM private.ai_global_daily_spend AS g
      WHERE g.day = v_day), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.day = v_day), 0);
  IF v_global + p_worst_micro > p_daily_budget_micro THEN
    RETURN 'service_budget_reached';
  END IF;

  v_month_committed := COALESCE((SELECT sum(l.cost_micro_usd) FROM private.ai_usage_ledger AS l
      WHERE l.user_id = p_user_id AND l.month = v_month), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.user_id = p_user_id AND r.month = v_month), 0);
  v_day_committed := COALESCE((SELECT d.cost_micro_usd FROM private.ai_user_daily_spend AS d
      WHERE d.user_id = p_user_id AND d.day = v_day), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.user_id = p_user_id AND r.day = v_day), 0);

  IF p_model = 'claude-sonnet-5-5' THEN
    IF v_month_committed + p_worst_micro > v_limits.full_month_micro THEN
      RETURN CASE
        WHEN v_month_committed >= v_limits.hard_month_micro
             AND v_day_committed >= v_limits.daily_micro THEN 'allowance_exhausted'
        ELSE 'allowance_sonnet_exhausted' END;
    END IF;
  ELSIF v_month_committed + p_worst_micro > v_limits.hard_month_micro
        AND v_day_committed + p_worst_micro > v_limits.daily_micro THEN
    -- Room is left this month or today, just not enough for this request.
    RETURN CASE
      WHEN v_month_committed < v_limits.hard_month_micro
           OR v_day_committed < v_limits.daily_micro THEN 'allowance_request_too_large'
      ELSE 'allowance_exhausted' END;
  END IF;
  RETURN 'ok';
END;
$function$;

REVOKE ALL ON FUNCTION private.ai_allowance_limits()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.ai_allowance_state(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.ai_record_fee(uuid, text, date, date, bigint, bigint, bigint, bigint, bigint, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.ai_charge_expired(uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.ai_sweep_expired(timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.ai_decide(uuid, text, bigint, bigint, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Client reads: the caller's own allowance and usage ------------------------------------------

CREATE FUNCTION public.get_my_ai_allowance()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  RETURN private.ai_allowance_state(v_user, pg_catalog.now());
END;
$function$;

CREATE FUNCTION public.export_my_ai_usage()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object('months', COALESCE((
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'month', pg_catalog.to_char(l.month, 'YYYY-MM'),
             'model', l.model,
             'request_count', l.request_count,
             'input_tokens', l.input_tokens,
             'output_tokens', l.output_tokens,
             'cache_read_tokens', l.cache_read_tokens,
             'cache_write_tokens', l.cache_write_tokens,
             'cost_micro_usd', l.cost_micro_usd)
           ORDER BY l.month, l.model)
      FROM private.ai_usage_ledger AS l
     WHERE l.user_id = v_user), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_ai_allowance()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.export_my_ai_usage()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_my_ai_allowance() TO authenticated;
GRANT EXECUTE ON FUNCTION public.export_my_ai_usage() TO authenticated;

-- Saker API surface (role saker_semantic only) ----------------------------------------------

-- A cheap early refusal before the API spends a token-count call: the pause switch, the
-- global budget and the account's tier, with the smallest possible request. No locks.
-- Returns {"status": "ok" | <a refusal status of ai_reserve>, "tier", "percent_used"}.
CREATE FUNCTION saker_semantic.ai_precheck(
  p_user_id uuid,
  p_model text,
  p_daily_budget_micro bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL
     OR p_model IS NULL OR p_model NOT IN ('claude-haiku-5-5', 'claude-sonnet-5-5')
     OR p_daily_budget_micro IS NULL OR p_daily_budget_micro NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'Invalid AI precheck.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT c.paused FROM private.ai_service_control AS c WHERE c.id) IS NOT false THEN
    RETURN private.ai_allowance_state(p_user_id, v_now)
      || pg_catalog.jsonb_build_object('status', 'service_paused');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'tier', 'exhausted',
      'percent_used', 0);
  END IF;
  RETURN private.ai_allowance_state(p_user_id, v_now)
    || pg_catalog.jsonb_build_object('status',
         private.ai_decide(p_user_id, p_model, 1, p_daily_budget_micro, v_now));
END;
$function$;

-- Reserves p_worst_micro for one request, or refuses it.
-- Returns {"status": "reserved", "reservation_id": uuid, "tier", "percent_used"} or
-- {"status": "allowance_sonnet_exhausted" | "allowance_exhausted"
--  | "allowance_request_too_large" | "service_budget_reached" | "service_paused"
--  | "unknown_user", "tier", "percent_used"}.
CREATE FUNCTION saker_semantic.ai_reserve(
  p_user_id uuid,
  p_model text,
  p_worst_micro bigint,
  p_daily_budget_micro bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_day date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_month date := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_limits record;
  v_status text;
  v_id uuid;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL
     OR p_model IS NULL OR p_model NOT IN ('claude-haiku-5-5', 'claude-sonnet-5-5')
     OR p_worst_micro IS NULL OR p_worst_micro NOT BETWEEN 1 AND 5000000
     OR p_daily_budget_micro IS NULL OR p_daily_budget_micro NOT BETWEEN 0 AND 1000000000 THEN
    RAISE EXCEPTION 'Invalid AI reservation.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_limits FROM private.ai_allowance_limits();

  IF (SELECT c.paused FROM private.ai_service_control AS c WHERE c.id) IS NOT false THEN
    RETURN private.ai_allowance_state(p_user_id, v_now)
      || pg_catalog.jsonb_build_object('status', 'service_paused');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'tier', 'exhausted',
      'percent_used', 0);
  END IF;

  -- Lock order: the account, then global day rows in ascending day order (see the header).
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('saker-hosted-ai:' || p_user_id::text, 0));
  PERFORM private.ai_charge_expired(p_user_id, v_now);
  INSERT INTO private.ai_global_daily_spend (day) VALUES (v_day) ON CONFLICT (day) DO NOTHING;
  PERFORM 1 FROM private.ai_global_daily_spend AS g WHERE g.day = v_day FOR UPDATE;

  v_status := private.ai_decide(p_user_id, p_model, p_worst_micro, p_daily_budget_micro, v_now);
  IF v_status <> 'ok' THEN
    RETURN private.ai_allowance_state(p_user_id, v_now)
      || pg_catalog.jsonb_build_object('status', v_status);
  END IF;

  INSERT INTO private.ai_reservations (user_id, model, day, month, reserved_micro_usd,
                                       created_at, expires_at)
  VALUES (p_user_id, p_model, v_day, v_month, p_worst_micro, v_now,
          v_now + v_limits.reservation_ttl)
  RETURNING id INTO v_id;
  RETURN private.ai_allowance_state(p_user_id, v_now)
    || pg_catalog.jsonb_build_object('status', 'reserved', 'reservation_id', v_id);
END;
$function$;

-- Replaces the reservation with the real fee, in the day and month it was checked against.
-- Idempotent: once the reservation is gone (settled, released, or already charged at its
-- worst case after it expired) a repeat records nothing more, so the API may retry, and a
-- worst-case charge is never reduced.
-- Returns {"status": "settled" | "not_found" | "unknown_user", "tier", "percent_used"}.
CREATE FUNCTION saker_semantic.ai_settle(
  p_reservation_id uuid,
  p_user_id uuid,
  p_model text,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_cost_micro bigint)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_reserved record;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_reservation_id IS NULL OR p_user_id IS NULL
     OR p_model IS NULL OR p_model NOT IN ('claude-haiku-5-5', 'claude-sonnet-5-5')
     OR p_input_tokens IS NULL OR p_input_tokens NOT BETWEEN 0 AND 10000000
     OR p_output_tokens IS NULL OR p_output_tokens NOT BETWEEN 0 AND 10000000
     OR p_cache_read_tokens IS NULL OR p_cache_read_tokens NOT BETWEEN 0 AND 10000000
     OR p_cache_write_tokens IS NULL OR p_cache_write_tokens NOT BETWEEN 0 AND 10000000
     OR p_cost_micro IS NULL OR p_cost_micro NOT BETWEEN 0 AND 10000000 THEN
    RAISE EXCEPTION 'Invalid AI settlement.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('saker-hosted-ai:' || p_user_id::text, 0));
  -- A NULL account means the account was erased mid-request.
  DELETE FROM private.ai_reservations AS r
   WHERE r.id = p_reservation_id AND (r.user_id = p_user_id OR r.user_id IS NULL)
  RETURNING r.user_id, r.day, r.month INTO v_reserved;
  IF NOT FOUND THEN
    RETURN private.ai_allowance_state(p_user_id, v_now)
      || pg_catalog.jsonb_build_object('status', 'not_found');
  END IF;

  IF NOT private.ai_record_fee(v_reserved.user_id, p_model, v_reserved.day, v_reserved.month,
       p_input_tokens, p_output_tokens, p_cache_read_tokens, p_cache_write_tokens,
       p_cost_micro, v_now) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'tier', 'exhausted',
      'percent_used', 0);
  END IF;
  RETURN private.ai_allowance_state(p_user_id, v_now)
    || pg_catalog.jsonb_build_object('status', 'settled');
END;
$function$;

-- Drops a reservation for a request Anthropic cleanly refused (nothing billed).
-- Returns {"status": "released" | "not_found", "tier", "percent_used"}.
CREATE FUNCTION saker_semantic.ai_release(p_reservation_id uuid, p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_status text := 'not_found';
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_reservation_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'Invalid AI release.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM private.ai_reservations AS r
   WHERE r.id = p_reservation_id AND (r.user_id = p_user_id OR r.user_id IS NULL);
  IF FOUND THEN
    v_status := 'released';
  END IF;
  RETURN private.ai_allowance_state(p_user_id, pg_catalog.now())
    || pg_catalog.jsonb_build_object('status', v_status);
END;
$function$;

-- The account's tier and percent used, for GET /v1/ai/allowance.
CREATE FUNCTION saker_semantic.ai_allowance(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'An account is required.' USING ERRCODE = '22023';
  END IF;
  RETURN private.ai_allowance_state(p_user_id, pg_catalog.now());
END;
$function$;

-- Today's service-wide spend and open reservations, for operators (no account data).
CREATE FUNCTION saker_semantic.ai_global_spend()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_day date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  RETURN pg_catalog.jsonb_build_object(
    'day', v_day,
    'paused', (SELECT c.paused FROM private.ai_service_control AS c WHERE c.id),
    'request_count', COALESCE((SELECT g.request_count FROM private.ai_global_daily_spend AS g
      WHERE g.day = v_day), 0),
    'cost_micro_usd', COALESCE((SELECT g.cost_micro_usd FROM private.ai_global_daily_spend AS g
      WHERE g.day = v_day), 0),
    -- Open and expired-but-not-yet-charged reservations: both count against the budget.
    'reserved_micro_usd', COALESCE((SELECT sum(r.reserved_micro_usd)
      FROM private.ai_reservations AS r WHERE r.day = v_day), 0));
END;
$function$;

REVOKE ALL ON FUNCTION saker_semantic.ai_precheck(uuid, text, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.ai_reserve(uuid, text, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.ai_settle(uuid, uuid, text, bigint, bigint, bigint, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.ai_release(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.ai_allowance(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.ai_global_spend()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_precheck(uuid, text, bigint) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_reserve(uuid, text, bigint, bigint) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_settle(uuid, uuid, text, bigint, bigint, bigint, bigint, bigint)
  TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_release(uuid, uuid) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_allowance(uuid) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.ai_global_spend() TO saker_semantic;

-- Daily at 05:27 UTC, clear of the 03:17, 03:37, Sunday 04:23, 04:41, 04:53 and 05:07 jobs:
-- first charge every expired reservation at its worst case (never delete one uncharged), then
-- retention: per-account daily rows 35 days, ledger months 13 months, service days 400 days.
DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-hosted-ai-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;

SELECT cron.schedule('saker-hosted-ai-retention', '27 5 * * *', $job$
  SELECT private.ai_sweep_expired(now());
  DELETE FROM private.ai_user_daily_spend WHERE day < (now() AT TIME ZONE 'UTC')::date - 35;
  DELETE FROM private.ai_usage_ledger
   WHERE month < (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '13 months')::date;
  DELETE FROM private.ai_global_daily_spend WHERE day < (now() AT TIME ZONE 'UTC')::date - 400;
$job$);

-- Comments ----------------------------------------------------------------------------------

COMMENT ON TABLE private.ai_usage_ledger IS
  'ADR-0009: built-in AI model fees per account, UTC month and model (token counts and micro-USD, no content). Written only through saker_semantic.ai_settle and the charging of expired reservations. Owner reads via public.get_my_ai_allowance() and public.export_my_ai_usage(). Kept 13 months; erased with the account (ON DELETE CASCADE).';
COMMENT ON TABLE private.ai_user_daily_spend IS
  'ADR-0009: built-in AI model fees per account and UTC day (all of the day''s spend), for the daily amount after the monthly ceiling. Kept 35 days; erased with the account.';
COMMENT ON TABLE private.ai_reservations IS
  'ADR-0009: worst-case fee reservations for in-flight built-in AI requests. Settled or released by the Saker API; after private.ai_allowance_limits().reservation_ttl they are charged at the worst case (never dropped). user_id becomes NULL when the account is erased.';
COMMENT ON TABLE private.ai_global_daily_spend IS
  'ADR-0009: service-wide built-in AI fees per UTC day (no account data), checked against SAKER_AI_DAILY_BUDGET_USD. Kept 400 days.';
COMMENT ON TABLE private.ai_service_control IS
  'ADR-0009: operator switch. UPDATE private.ai_service_control SET paused = true refuses every built-in AI call at once (docs/release/HOSTED_AI_RUNBOOK.md).';
COMMENT ON FUNCTION private.ai_allowance_limits() IS
  'ADR-0009: the allowance limits in micro-USD: full_month_micro (both models), hard_month_micro (Haiku only), daily_micro (Haiku per UTC day after the ceiling, counting all of that day''s spend), reservation_ttl.';
COMMENT ON FUNCTION private.ai_allowance_state(uuid, timestamptz) IS
  'ADR-0009: {tier: full|haiku_only|daily|exhausted, percent_used: 0..100 of the monthly allowance} from charged fees.';
COMMENT ON FUNCTION private.ai_record_fee(uuid, text, date, date, bigint, bigint, bigint, bigint, bigint, timestamptz) IS
  'ADR-0009: adds one fee to the service day and, if the account exists, to its ledger month and day.';
COMMENT ON FUNCTION private.ai_charge_expired(uuid, timestamptz) IS
  'ADR-0009: charges one account''s expired reservations at their worst case; the caller holds the account lock.';
COMMENT ON FUNCTION private.ai_sweep_expired(timestamptz) IS
  'ADR-0009: charges every expired reservation it can lock at its worst case (daily job).';
COMMENT ON FUNCTION private.ai_decide(uuid, text, bigint, bigint, timestamptz) IS
  'ADR-0009: ok or the refusal status for a request of the given worst case; every reservation row counts until charged.';
COMMENT ON FUNCTION public.get_my_ai_allowance() IS
  'ADR-0009: the caller''s own built-in AI tier and percent of the monthly allowance used. Raises 42501 without a user.';
COMMENT ON FUNCTION public.export_my_ai_usage() IS
  'ADR-0009: the caller''s own monthly built-in AI usage totals (tokens and micro-USD per model) for data export. Raises 42501 without a user.';
COMMENT ON FUNCTION saker_semantic.ai_precheck(uuid, text, bigint) IS
  'ADR-0009 Saker API: cheap early refusal (pause, global budget, tier) before a token-count call.';
COMMENT ON FUNCTION saker_semantic.ai_reserve(uuid, text, bigint, bigint) IS
  'ADR-0009 Saker API: atomically reserve a request''s worst-case fee inside the account tier and the global daily budget, or refuse it.';
COMMENT ON FUNCTION saker_semantic.ai_settle(uuid, uuid, text, bigint, bigint, bigint, bigint, bigint) IS
  'ADR-0009 Saker API: replace a reservation with the real token counts and fee; idempotent, never reduces a worst-case charge.';
COMMENT ON FUNCTION saker_semantic.ai_release(uuid, uuid) IS
  'ADR-0009 Saker API: drop a reservation for a request Anthropic cleanly refused.';
COMMENT ON FUNCTION saker_semantic.ai_allowance(uuid) IS
  'ADR-0009 Saker API: an account''s tier and percent used, for GET /v1/ai/allowance.';
COMMENT ON FUNCTION saker_semantic.ai_global_spend() IS
  'ADR-0009 Saker API: today''s service-wide fee, request count, uncharged reservations and the pause switch.';

DO $postcheck$
DECLARE
  r text;
  t text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'saker_semantic'] LOOP
    FOREACH t IN ARRAY ARRAY['private.ai_usage_ledger', 'private.ai_user_daily_spend',
        'private.ai_reservations', 'private.ai_global_daily_spend',
        'private.ai_service_control'] LOOP
      IF has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
        RAISE EXCEPTION 'hosted AI ledger: % has a privilege on %', r, t;
      END IF;
    END LOOP;
  END LOOP;
  IF has_function_privilege('anon', 'public.get_my_ai_allowance()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_my_ai_allowance()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_ai_allowance()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.export_my_ai_usage()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.export_my_ai_usage()', 'EXECUTE')
     OR has_function_privilege('authenticated',
          'saker_semantic.ai_reserve(uuid,text,bigint,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated',
          'saker_semantic.ai_precheck(uuid,text,bigint)', 'EXECUTE')
     OR has_function_privilege('service_role',
          'saker_semantic.ai_settle(uuid,uuid,text,bigint,bigint,bigint,bigint,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('saker_semantic',
          'saker_semantic.ai_reserve(uuid,text,bigint,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('saker_semantic',
          'saker_semantic.ai_precheck(uuid,text,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('saker_semantic',
          'saker_semantic.ai_settle(uuid,uuid,text,bigint,bigint,bigint,bigint,bigint)', 'EXECUTE')
     OR has_function_privilege('saker_semantic', 'private.ai_allowance_limits()', 'EXECUTE')
     OR has_function_privilege('saker_semantic', 'private.ai_sweep_expired(timestamptz)', 'EXECUTE')
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'saker-hosted-ai-retention'
           AND schedule = '27 5 * * *' AND active) <> 1 THEN
    RAISE EXCEPTION 'hosted AI ledger grants, functions or retention job are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
