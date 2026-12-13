-- Forward only (small database window, item 6; owner decision relayed by the
-- website, November 15, 2026): admin read records in public.admin_audit_logs
-- are kept for one year. Change records are never deleted by this rule.
--
-- public.admin_audit_logs (baseline) has columns id, admin_user_id, action,
-- target_table, target_id, payload jsonb, created_at. The website records a
-- read with recordAdminRead (website lib/admin/client.ts): payload
-- {"audit_version": 1, "kind": "read", "status": "succeeded", ...} and action
-- 'search_accounts' or 'view_account'. Its change journal (runAdminMutation,
-- lib/admin/mutate.ts) writes payloads with operation_id and status
-- pending/succeeded/failed and no top-level "kind".
--
-- saker-admin-audit-read-retention, daily at 04:53 UTC (clear of the 03:17,
-- 03:37, Sunday 04:23 and 04:41 jobs), deletes rows that match ALL of:
--   created_at older than 1 year,
--   payload->>'kind' = 'read',
--   action IN ('search_accounts', 'view_account').
-- A future read action must be added here deliberately; anything else is
-- kept. The job is re-created if it already exists.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-admin-audit-read-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;

SELECT cron.schedule('saker-admin-audit-read-retention', '53 4 * * *',
  $job$DELETE FROM public.admin_audit_logs WHERE created_at < now() - interval '1 year' AND payload->>'kind' = 'read' AND action IN ('search_accounts', 'view_account')$job$);

DO $postcheck$
BEGIN
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'saker-admin-audit-read-retention'
        AND schedule = '53 4 * * *' AND active
        AND command = $cmd$DELETE FROM public.admin_audit_logs WHERE created_at < now() - interval '1 year' AND payload->>'kind' = 'read' AND action IN ('search_accounts', 'view_account')$cmd$) <> 1 THEN
    RAISE EXCEPTION 'admin audit read retention job is missing or wrong';
  END IF;
END
$postcheck$;

COMMIT;
