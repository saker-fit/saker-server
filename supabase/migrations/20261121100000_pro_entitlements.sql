-- Forward only: Saker Pro entitlements (ADR-0009 decision 7, cost plan package 1-A).
--
-- Entitlements are decided by the server. The RevenueCat webhook on the Saker API
-- (POST /v1/billing/revenuecat/webhook) re-reads the subscriber from the RevenueCat REST
-- API and writes the result here. No client can write, and no client can read another
-- account's row.
--
--   private.entitlements             one row per account: the Pro state the server last saw
--   private.billing_webhook_events   processed (event id, account) pairs, kept 90 days
--
-- Access:
--   * Both tables are in schema private (not exposed through the Data API), have RLS on, no
--     policies, and no grant to any client role. RLS therefore denies every client path.
--   * The Saker API connects as its restricted saker_semantic role (SAKER_SEMANTIC_DATABASE_URL,
--     the same login Connect AI and the food catalog use). That role has no USAGE on public or
--     private by design (connect-store.ts restrictedSemanticRoleQuery refuses to start
--     otherwise), so, like the food catalog, the API gets SECURITY DEFINER functions in schema
--     saker_semantic, EXECUTE granted to saker_semantic only:
--       saker_semantic.billing_apply_entitlement(...)   the only write path
--       saker_semantic.billing_event_processed(text, uuid)
--       saker_semantic.billing_has_pro(uuid)
--     Each also validates its caller (the SET ROLE value, else the login role, must be
--     saker_semantic) and raises 42501 otherwise, so a widened grant alone lets no client in.
--   * public.get_my_pro_status() is the one client read: the caller's own status, from
--     auth.uid(); anon has no EXECUTE and a call without a user raises 42501.
--   * private.saker_has_pro(uuid) is the shared check for later server code (the hosted AI
--     route, the Pro badge RPC); no client role may execute it.
--
-- Out-of-order delivery: every write carries source_event_at (the RevenueCat snapshot time).
-- A write whose source_event_at is not newer than the stored row changes nothing ("stale").
-- A repeated (event id, account) pair changes nothing ("duplicate").
--
-- Account data:
--   * Erase: both tables reference auth.users ON DELETE CASCADE, and delete-account removes
--     the auth user after delete_account_owned_data, so erasure removes them (as for
--     public.user_legal_acceptances). A webhook for a deleted account writes nothing
--     ("unknown_user").
--   * Export: the owner reads their own status with public.get_my_pro_status(). The hosted app
--     has no server export; the self-host export carries sync domains only.
--   * Import: entitlements are not a sync domain and have no client write path, so no import
--     can create or change one.
--
-- Additive: older app builds never call get_my_pro_status, and nothing existing changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- Tables ------------------------------------------------------------------------------------

CREATE TABLE private.entitlements (
  user_id                  uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  entitlement              text NOT NULL DEFAULT 'pro' CHECK (entitlement = 'pro'),
  active                   boolean NOT NULL,
  expires_at               timestamptz,
  grace_until              timestamptz,
  period_type              text CHECK (period_type IS NULL OR period_type IN ('trial', 'normal')),
  store                    text CHECK (store IS NULL OR store ~ '^[a-z_]{1,32}$'),
  product_id               text CHECK (product_id IS NULL OR product_id ~ '^[A-Za-z0-9._:-]{1,100}$'),
  original_transaction_ref text CHECK (original_transaction_ref IS NULL
                                 OR original_transaction_ref ~ '^sha256:[0-9a-f]{64}$'),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  source_event_at          timestamptz NOT NULL,
  CONSTRAINT entitlements_active_needs_expiry CHECK (NOT active OR expires_at IS NOT NULL),
  CONSTRAINT entitlements_grace_after_expiry CHECK (
    grace_until IS NULL OR expires_at IS NULL OR grace_until >= expires_at)
);

CREATE TABLE private.billing_webhook_events (
  event_id        text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  user_id         uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  event_type      text NOT NULL CHECK (event_type ~ '^[A-Z_]{1,64}$'),
  source_event_at timestamptz NOT NULL,
  outcome         text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'applied', 'stale')),
  processed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);

CREATE INDEX billing_webhook_events_user_id_idx ON private.billing_webhook_events (user_id);
CREATE INDEX billing_webhook_events_processed_at_idx ON private.billing_webhook_events (processed_at);

ALTER TABLE private.entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.billing_webhook_events ENABLE ROW LEVEL SECURITY;
-- No policies: RLS denies every client role. No grants either.
REVOKE ALL ON TABLE private.entitlements, private.billing_webhook_events
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Shared helpers (private) ------------------------------------------------------------------

CREATE FUNCTION private.saker_has_pro(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT COALESCE((
    SELECT e.active
           AND COALESCE(e.grace_until, e.expires_at) IS NOT NULL
           AND pg_catalog.now() < COALESCE(e.grace_until, e.expires_at)
      FROM private.entitlements AS e
     WHERE e.user_id = p_user_id
       AND e.entitlement = 'pro'), false);
$function$;

-- Same rule as private.saker_food_catalog_require_api_role: inside a definer function
-- current_user is the owner, but the role GUC keeps the invoker's SET ROLE.
CREATE FUNCTION private.saker_billing_require_api_role()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_role text := pg_catalog.current_setting('role', true);
  v_caller text := CASE WHEN v_role IS NULL OR v_role IN ('', 'none')
                        THEN session_user::text ELSE v_role END;
BEGIN
  IF v_caller IS DISTINCT FROM 'saker_semantic' THEN
    RAISE EXCEPTION 'Billing functions are reserved for the Saker API role.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_has_pro(uuid)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_billing_require_api_role()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Client read: the caller's own status ------------------------------------------------------

CREATE FUNCTION public.get_my_pro_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
           'entitlement', 'pro',
           'is_pro', private.saker_has_pro(v_user),
           'active', e.active,
           'expires_at', e.expires_at,
           'grace_until', e.grace_until,
           'period_type', e.period_type,
           'store', e.store,
           'product_id', e.product_id,
           'updated_at', e.updated_at)
    INTO v_result
    FROM private.entitlements AS e
   WHERE e.user_id = v_user;
  RETURN COALESCE(v_result, pg_catalog.jsonb_build_object(
    'entitlement', 'pro', 'is_pro', false, 'active', false, 'expires_at', NULL,
    'grace_until', NULL, 'period_type', NULL, 'store', NULL, 'product_id', NULL,
    'updated_at', NULL));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_pro_status()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_my_pro_status() TO authenticated;

-- Saker API surface (role saker_semantic only) ----------------------------------------------

CREATE FUNCTION saker_semantic.billing_event_processed(p_event_id text, p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_billing_require_api_role();
  RETURN EXISTS (
    SELECT 1 FROM private.billing_webhook_events AS w
     WHERE w.event_id = p_event_id AND w.user_id = p_user_id AND w.outcome <> 'pending');
END;
$function$;

CREATE FUNCTION saker_semantic.billing_has_pro(p_user_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'An account is required.' USING ERRCODE = '22023';
  END IF;
  RETURN private.saker_has_pro(p_user_id);
END;
$function$;

-- Records the (event, account) pair and upserts the account's state in one transaction.
-- Returns {"status": "applied" | "stale" | "duplicate" | "unknown_user", "is_pro": bool}.
CREATE FUNCTION saker_semantic.billing_apply_entitlement(
  p_user_id uuid,
  p_event_id text,
  p_event_type text,
  p_source_event_at timestamptz,
  p_active boolean,
  p_expires_at timestamptz,
  p_grace_until timestamptz,
  p_period_type text,
  p_store text,
  p_product_id text,
  p_original_transaction_ref text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_rows integer;
  v_status text;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL
     OR p_event_id IS NULL OR p_event_id !~ '^[A-Za-z0-9._:-]{1,128}$'
     OR p_event_type IS NULL OR p_event_type !~ '^[A-Z_]{1,64}$'
     OR p_source_event_at IS NULL
     OR p_source_event_at > pg_catalog.now() + interval '1 day'
     OR p_active IS NULL THEN
    RAISE EXCEPTION 'Invalid entitlement event.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'is_pro', false);
  END IF;

  BEGIN
    INSERT INTO private.billing_webhook_events (event_id, user_id, event_type, source_event_at)
    VALUES (p_event_id, p_user_id, p_event_type, p_source_event_at)
    ON CONFLICT (event_id, user_id) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
  EXCEPTION WHEN foreign_key_violation THEN
    -- The account was deleted after the check above.
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'is_pro', false);
  END;
  IF v_rows = 0 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'duplicate',
      'is_pro', private.saker_has_pro(p_user_id));
  END IF;

  -- Column CHECKs reject malformed values (23514) and roll the event row back with them.
  INSERT INTO private.entitlements AS e (
    user_id, entitlement, active, expires_at, grace_until, period_type, store, product_id,
    original_transaction_ref, updated_at, source_event_at)
  VALUES (
    p_user_id, 'pro', p_active, p_expires_at, p_grace_until, p_period_type, p_store,
    p_product_id, p_original_transaction_ref, pg_catalog.now(), p_source_event_at)
  ON CONFLICT (user_id) DO UPDATE
     SET active = EXCLUDED.active,
         expires_at = EXCLUDED.expires_at,
         grace_until = EXCLUDED.grace_until,
         period_type = EXCLUDED.period_type,
         store = EXCLUDED.store,
         product_id = EXCLUDED.product_id,
         -- Events without a transaction id (TRANSFER, other accounts) keep the last one.
         original_transaction_ref = COALESCE(EXCLUDED.original_transaction_ref,
                                             e.original_transaction_ref),
         updated_at = EXCLUDED.updated_at,
         source_event_at = EXCLUDED.source_event_at
   WHERE e.source_event_at < EXCLUDED.source_event_at;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_status := CASE WHEN v_rows = 1 THEN 'applied' ELSE 'stale' END;

  UPDATE private.billing_webhook_events AS w
     SET outcome = v_status
   WHERE w.event_id = p_event_id AND w.user_id = p_user_id;

  RETURN pg_catalog.jsonb_build_object('status', v_status,
    'is_pro', private.saker_has_pro(p_user_id));
END;
$function$;

REVOKE ALL ON FUNCTION saker_semantic.billing_event_processed(text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_has_pro(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_apply_entitlement(
  uuid, text, text, timestamptz, boolean, timestamptz, timestamptz, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_event_processed(text, uuid) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_has_pro(uuid) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_apply_entitlement(
  uuid, text, text, timestamptz, boolean, timestamptz, timestamptz, text, text, text, text)
  TO saker_semantic;

-- Retention: processed event ids are kept 90 days (RevenueCat retries for about a day).
-- Daily at 05:07 UTC, clear of the 03:17, 03:37, Sunday 04:23, 04:41 and 04:53 jobs.
DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-billing-webhook-event-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;

SELECT cron.schedule('saker-billing-webhook-event-retention', '7 5 * * *',
  $job$DELETE FROM private.billing_webhook_events WHERE processed_at < now() - interval '90 days'$job$);

-- Comments ----------------------------------------------------------------------------------

COMMENT ON TABLE private.entitlements IS
  'ADR-0009: Saker Pro state per account, written only by the Saker API through saker_semantic.billing_apply_entitlement from the RevenueCat REST snapshot. No client access; owner reads via public.get_my_pro_status(). Erased with the account (ON DELETE CASCADE).';
COMMENT ON COLUMN private.entitlements.active IS
  'RevenueCat reported the pro entitlement as current at source_event_at. Use private.saker_has_pro, which also checks expiry and grace.';
COMMENT ON COLUMN private.entitlements.grace_until IS
  'Store billing grace period end (BILLING_ISSUE); access continues until then.';
COMMENT ON COLUMN private.entitlements.original_transaction_ref IS
  'Opaque: sha256 of the store original transaction id. No receipt, token or personal data.';
COMMENT ON COLUMN private.entitlements.source_event_at IS
  'RevenueCat snapshot time of the state stored here; a write that is not newer is ignored.';
COMMENT ON TABLE private.billing_webhook_events IS
  'ADR-0009: processed RevenueCat webhook (event id, account) pairs for idempotency; event ids only, no payload. Kept 90 days (saker-billing-webhook-event-retention).';
COMMENT ON FUNCTION private.saker_has_pro(uuid) IS
  'ADR-0009: true when the account''s pro entitlement is active and now() is before coalesce(grace_until, expires_at). Server-side only.';
COMMENT ON FUNCTION private.saker_billing_require_api_role() IS
  'ADR-0009: raises 42501 unless the effective caller (SET ROLE, else login role) is saker_semantic.';
COMMENT ON FUNCTION public.get_my_pro_status() IS
  'ADR-0009: the caller''s own Saker Pro status as JSON (is_pro, active, expires_at, grace_until, period_type, store, product_id, updated_at); no row means not Pro. Raises 42501 without a user.';
COMMENT ON FUNCTION saker_semantic.billing_event_processed(text, uuid) IS
  'ADR-0009 Saker API: whether this RevenueCat event was already processed for this account.';
COMMENT ON FUNCTION saker_semantic.billing_has_pro(uuid) IS
  'ADR-0009 Saker API: private.saker_has_pro for the API''s isPro helper.';
COMMENT ON FUNCTION saker_semantic.billing_apply_entitlement(
  uuid, text, text, timestamptz, boolean, timestamptz, timestamptz, text, text, text, text) IS
  'ADR-0009 Saker API: the only entitlement write. Idempotent by (event id, account); a not-newer source_event_at is ignored; unknown accounts write nothing.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.get_my_pro_status()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_my_pro_status()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_pro_status()', 'EXECUTE')
     OR has_function_privilege('authenticated',
          'saker_semantic.billing_apply_entitlement(uuid,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text)',
          'EXECUTE')
     OR has_function_privilege('service_role',
          'saker_semantic.billing_apply_entitlement(uuid,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text)',
          'EXECUTE')
     OR NOT has_function_privilege('saker_semantic',
          'saker_semantic.billing_apply_entitlement(uuid,text,text,timestamptz,boolean,timestamptz,timestamptz,text,text,text,text)',
          'EXECUTE')
     OR has_table_privilege('authenticated', 'private.entitlements', 'SELECT')
     OR has_table_privilege('saker_semantic', 'private.entitlements', 'SELECT')
     OR (SELECT count(*) FROM cron.job WHERE jobname = 'saker-billing-webhook-event-retention'
           AND schedule = '7 5 * * *' AND active) <> 1 THEN
    RAISE EXCEPTION 'pro entitlements grants, functions or retention job are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
