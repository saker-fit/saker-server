-- Forward only: email the operator when someone files a content report.
--
-- An AFTER INSERT trigger on content_reports queues one asynchronous HTTP
-- POST (pg_net) to the edge function `notify-content-report`
-- (supabase/functions/notify-content-report/index.ts), which sends the email
-- through Resend. The body carries only the report id, target type, target
-- id, reason, reporter id and created time; the reporter's note and the
-- target snapshot stay in the database.
--
-- PRODUCTION NOTE: applying this migration ENABLES the pg_net extension on
-- the hosted project (available there but not enabled as of 2026-11-13).
-- Ask the owner before applying it.
--
-- Guarantees for the report insert:
--   * pg_net only queues the request (net.http_request_queue); the HTTP call
--     runs later in pg_net's background worker, after commit, so the insert
--     never waits on the network.
--   * The whole trigger body runs inside an exception block: any error
--     (pg_net missing, Vault unreadable, bad URL, ...) is logged with
--     RAISE WARNING and swallowed, so a report insert never fails because of
--     the email.
--   * Unconfigured = no-op: unless both Vault secrets below exist and are
--     non-empty, the trigger does nothing.
--
-- Configuration (operator, per environment; nothing secret is in the repo):
--   Vault secret `content_report_notify_url`
--       https://<project-ref>.supabase.co/functions/v1/notify-content-report
--   Vault secret `content_report_notify_secret`
--       a long random string; the same value is set as the function secret
--       REPORT_NOTIFY_SHARED_SECRET. The function rejects calls without it.
--   e.g. select vault.create_secret('<value>', 'content_report_notify_secret');
-- The function itself needs RESEND_API_KEY, REPORT_NOTIFY_TO and
-- REPORT_NOTIFY_FROM, and must be deployed with --no-verify-jwt (pg_net sends
-- no user JWT; the shared secret is the authentication).
BEGIN;

-- pg_net is available on the hosted project but not yet enabled; applying
-- this migration enables it there. Supabase installs its functions in the
-- `net` schema whichever schema is named here. Where the extension cannot
-- be created the migration still applies: the trigger below is created
-- anyway and stays a no-op (its http_post call fails inside the swallowed
-- block).
DO $pg_net$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_net not available (% %); content report emails stay off',
      SQLSTATE, SQLERRM;
END
$pg_net$;

CREATE OR REPLACE FUNCTION private.notify_content_report()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _url text;
  _secret text;
BEGIN
  BEGIN
    SELECT ds.decrypted_secret
      INTO _url
      FROM vault.decrypted_secrets AS ds
     WHERE ds.name = 'content_report_notify_url'
     LIMIT 1;

    SELECT ds.decrypted_secret
      INTO _secret
      FROM vault.decrypted_secrets AS ds
     WHERE ds.name = 'content_report_notify_secret'
     LIMIT 1;

    IF NULLIF(btrim(COALESCE(_url, '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(_secret, '')), '') IS NULL THEN
      RETURN NULL;
    END IF;

    PERFORM net.http_post(
      url := btrim(_url),
      body := jsonb_build_object(
        'report_id', NEW.id,
        'target_type', NEW.target_type,
        'target_id', NEW.target_id,
        'reason', NEW.reason,
        'reporter_user_id', NEW.reporter_user_id,
        'created_at', NEW.created_at
      ),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-report-notify-secret', btrim(_secret)
      ),
      timeout_milliseconds := 10000
    );
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'content report % email not queued: % (%)',
        NEW.id, SQLERRM, SQLSTATE;
  END;

  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.notify_content_report() IS
  'AFTER INSERT on content_reports: queues the notify-content-report email via pg_net when the Vault secrets are set; never raises.';

REVOKE ALL ON FUNCTION private.notify_content_report()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_content_reports_notify_email
  ON public.content_reports;

CREATE TRIGGER trg_content_reports_notify_email
  AFTER INSERT ON public.content_reports
  FOR EACH ROW
  EXECUTE FUNCTION private.notify_content_report();

COMMIT;
