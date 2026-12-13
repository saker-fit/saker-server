-- Forward only (backup cadence, pull request 143): raise the backup staleness
-- threshold that public.admin_system_health() reports from 13 to 26 hours.
--
-- The encrypted backup now runs once a day by default (00:23 UTC; every 6 hours
-- when the repository variable SAKER_BACKUP_CADENCE is '6h'). With 13 hours,
-- the website's /ops backup tile showed "stale" for about 11 hours every day
-- even when every backup succeeded. 26 hours is one daily run plus two hours
-- of slack for a late GitHub schedule, so a single missed daily run is
-- reported the next morning. On the 6-hourly cadence it still flags a gap of
-- four missed runs.
--
-- Only the literal changes. The body is otherwise identical to
-- 20261115120100_admin_system_health.sql. CREATE OR REPLACE keeps the
-- signature, owner, EXECUTE grants (service_role only), comment, SECURITY
-- DEFINER and the empty search_path; the postcheck proves it. The return
-- shape is unchanged: {"backup": {"last_success_at", "stale_after_hours"}}.
-- The website reads stale_after_hours and accepts any value up to 336.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.admin_system_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_jobs jsonb;
  v_queues jsonb;
  v_last_backup timestamptz;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'name', j.jobname,
           'schedule', j.schedule,
           'active', j.active,
           'last_run_at', last_run.start_time,
           'last_status', last_run.status,
           'failures_24h', coalesce(failures.n, 0)
         ) ORDER BY j.jobname, j.jobid), '[]'::jsonb)
    INTO v_jobs
    FROM cron.job AS j
    LEFT JOIN LATERAL (
      SELECT d.start_time, d.status
        FROM cron.job_run_details AS d
       WHERE d.jobid = j.jobid AND d.status IN ('succeeded', 'failed')
       ORDER BY d.runid DESC
       LIMIT 1
    ) AS last_run ON true
    LEFT JOIN LATERAL (
      SELECT count(*)::integer AS n
        FROM cron.job_run_details AS d
       WHERE d.jobid = j.jobid AND d.status = 'failed'
         AND d.start_time >= v_now - interval '24 hours'
    ) AS failures ON true;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'name', q.name, 'depth', q.depth, 'oldest_at', q.oldest_at) ORDER BY q.name), '[]'::jsonb)
    INTO v_queues
    FROM (
      SELECT 'performance_recompute' AS name, count(*)::integer AS depth, min(p.requested_at) AS oldest_at
        FROM private.performance_recompute_queue AS p
      UNION ALL
      SELECT 'progression_recompute', count(*)::integer, min(p.requested_at)
        FROM private.progression_recompute_queue AS p
      UNION ALL
      SELECT 'progression_enqueue_misses', count(*)::integer, min(m.first_missed_at)
        FROM private.progression_enqueue_misses AS m
    ) AS q;

  SELECT max(b.completed_at) INTO v_last_backup FROM private.backup_heartbeats AS b;

  RETURN jsonb_build_object(
    'checked_at', v_now,
    'jobs', v_jobs,
    'queues', v_queues,
    'backup', jsonb_build_object('last_success_at', v_last_backup, 'stale_after_hours', 26)
  );
END;
$function$;

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.admin_system_health()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_system_health()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_system_health()', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_system_health grants are wrong';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'public.admin_system_health()'::regprocedure
       AND p.prosecdef
       AND cardinality(p.proconfig) = 1
       AND p.proconfig[1] IN ('search_path=', 'search_path=""')
  ) THEN
    RAISE EXCEPTION 'admin_system_health must stay SECURITY DEFINER with an empty search_path';
  END IF;
  IF (public.admin_system_health()->'backup'->>'stale_after_hours')::integer IS DISTINCT FROM 26 THEN
    RAISE EXCEPTION 'admin_system_health must report stale_after_hours 26';
  END IF;
END
$postcheck$;

COMMIT;
