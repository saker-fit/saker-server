-- Forward only: a 5-minute uptime check for Saker's public endpoints.
--
-- pg_cron runs private.run_uptime_check() every 5 minutes. It queues one
-- pg_net POST to the Edge Function `uptime-check`
-- (supabase/functions/uptime-check/index.ts), which requests each public
-- endpoint (website, app, Arena, API /healthz), records the result through
-- public.uptime_record() and emails the operator through Resend only when an
-- endpoint goes down or comes back.
--
-- Authentication: the cron job sends the Vault secret `uptime_check_secret`
-- in the `x-uptime-check-secret` header. The function never holds its own
-- copy: it passes the header to public.uptime_check_authorized() /
-- public.uptime_record(), which compare it with Vault inside the database.
-- Both RPCs are executable only by service_role (the function's injected
-- key). A caller without the secret gets 401 before any endpoint is fetched.
--
-- Unconfigured = no-op: unless the Vault secrets `uptime_check_url` and
-- `uptime_check_secret` both exist, the cron job does nothing.
--
-- Configuration (operator, per environment; nothing secret is in the repo):
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/uptime-check',
--     'uptime_check_url');
--   select vault.create_secret(
--     encode(extensions.gen_random_bytes(32), 'hex'), 'uptime_check_secret');
-- The function reuses RESEND_API_KEY, and sends to UPTIME_ALERT_TO (falls
-- back to REPORT_NOTIFY_TO) from UPTIME_ALERT_FROM (falls back to
-- "Saker Uptime <alerts@saker.fit>"). Deploy with --no-verify-jwt.
--
-- Limit: this check runs inside Supabase, so it cannot report an outage of
-- Supabase itself.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS private.uptime_status (
  target text PRIMARY KEY CHECK (char_length(target) BETWEEN 1 AND 64),
  is_up boolean NOT NULL,
  since timestamptz NOT NULL DEFAULT now(),
  last_checked_at timestamptz NOT NULL DEFAULT now(),
  last_http_status integer,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 300)
);

COMMENT ON TABLE private.uptime_status IS
  'Latest state of each public endpoint checked by the uptime-check Edge Function (migration 20261211193138).';

ALTER TABLE private.uptime_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.uptime_status FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.uptime_secret_matches(p_token text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _secret text;
BEGIN
  SELECT ds.decrypted_secret INTO _secret
    FROM vault.decrypted_secrets AS ds
   WHERE ds.name = 'uptime_check_secret'
   LIMIT 1;
  RETURN NULLIF(btrim(COALESCE(_secret, '')), '') IS NOT NULL
     AND p_token IS NOT NULL
     AND extensions.digest(btrim(_secret), 'sha256')
         = extensions.digest(btrim(p_token), 'sha256');
END;
$function$;

REVOKE ALL ON FUNCTION private.uptime_secret_matches(text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.uptime_check_authorized(p_token text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.uptime_secret_matches(p_token);
$function$;

COMMENT ON FUNCTION public.uptime_check_authorized(text) IS
  'Uptime check: true when p_token matches the Vault secret uptime_check_secret. service_role EXECUTE (Edge Function uptime-check) only.';

-- p_results: [{"target": text, "up": bool, "http_status": int|null,
--              "error": text|null}, ...] (at most 20).
-- Returns the targets whose state changed (or that are down on their first
-- check): [{"target", "up", "previous_since", "http_status", "error"}].
CREATE OR REPLACE FUNCTION public.uptime_record(p_token text, p_results jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _item jsonb;
  _target text;
  _up boolean;
  _status integer;
  _error text;
  _old private.uptime_status%ROWTYPE;
  _changes jsonb := '[]'::jsonb;
BEGIN
  IF NOT private.uptime_secret_matches(p_token) THEN
    RAISE EXCEPTION 'uptime check not authorized' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_results) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_results) > 20 THEN
    RAISE EXCEPTION 'p_results must be an array of at most 20 items'
      USING ERRCODE = '22023';
  END IF;

  FOR _item IN SELECT value FROM jsonb_array_elements(p_results) LOOP
    _target := left(btrim(_item->>'target'), 64);
    IF _target IS NULL OR _target = ''
       OR jsonb_typeof(_item->'up') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'invalid uptime result' USING ERRCODE = '22023';
    END IF;
    _up := (_item->>'up')::boolean;
    _status := CASE WHEN jsonb_typeof(_item->'http_status') = 'number'
                    THEN (_item->>'http_status')::integer END;
    _error := left(_item->>'error', 300);

    SELECT * INTO _old FROM private.uptime_status WHERE target = _target;

    IF NOT FOUND THEN
      INSERT INTO private.uptime_status
        (target, is_up, since, last_checked_at, last_http_status, last_error)
      VALUES (_target, _up, now(), now(), _status, _error);
      IF NOT _up THEN
        _changes := _changes || jsonb_build_array(jsonb_build_object(
          'target', _target, 'up', _up, 'previous_since', NULL,
          'http_status', _status, 'error', _error));
      END IF;
    ELSIF _old.is_up IS DISTINCT FROM _up THEN
      UPDATE private.uptime_status
         SET is_up = _up, since = now(), last_checked_at = now(),
             last_http_status = _status, last_error = _error
       WHERE target = _target;
      _changes := _changes || jsonb_build_array(jsonb_build_object(
        'target', _target, 'up', _up, 'previous_since', _old.since,
        'http_status', _status, 'error', _error));
    ELSE
      UPDATE private.uptime_status
         SET last_checked_at = now(), last_http_status = _status,
             last_error = _error
       WHERE target = _target;
    END IF;
  END LOOP;

  RETURN _changes;
END;
$function$;

COMMENT ON FUNCTION public.uptime_record(text, jsonb) IS
  'Uptime check: store one round of endpoint results and return the targets whose up/down state changed. service_role EXECUTE (Edge Function uptime-check) only.';

REVOKE ALL ON FUNCTION public.uptime_check_authorized(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.uptime_record(text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.uptime_check_authorized(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.uptime_record(text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION private.run_uptime_check()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _url text;
  _secret text;
BEGIN
  SELECT ds.decrypted_secret INTO _url
    FROM vault.decrypted_secrets AS ds
   WHERE ds.name = 'uptime_check_url' LIMIT 1;
  SELECT ds.decrypted_secret INTO _secret
    FROM vault.decrypted_secrets AS ds
   WHERE ds.name = 'uptime_check_secret' LIMIT 1;
  IF NULLIF(btrim(COALESCE(_url, '')), '') IS NULL
     OR NULLIF(btrim(COALESCE(_secret, '')), '') IS NULL THEN
    RETURN;
  END IF;
  PERFORM net.http_post(
    url := btrim(_url),
    body := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-uptime-check-secret', btrim(_secret)
    ),
    timeout_milliseconds := 60000
  );
END;
$function$;

COMMENT ON FUNCTION private.run_uptime_check() IS
  'pg_cron saker-uptime-check: queues the uptime-check Edge Function call when the Vault secrets are set.';

REVOKE ALL ON FUNCTION private.run_uptime_check()
  FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('saker-uptime-check', '*/5 * * * *',
  $job$SELECT private.run_uptime_check()$job$);

NOTIFY pgrst, 'reload schema';
COMMIT;
