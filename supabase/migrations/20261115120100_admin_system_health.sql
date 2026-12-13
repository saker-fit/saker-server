-- Forward only (small database window, item 1): one read for the website's
-- /ops health panel, in the shape agreed with the website on November 15,
-- 2026. Names, counts and timestamps only.
--
-- public.admin_system_health() RETURNS jsonb
--   SECURITY DEFINER, empty search_path, EXECUTE for service_role only; it
--   refuses a request that carries an end-user identity (42501).
--
--   {"checked_at": timestamptz,
--    "jobs": [{"name": text, "schedule": text, "active": bool,
--              "last_run_at": timestamptz|null,
--              "last_status": "succeeded"|"failed"|null,
--              "failures_24h": int}],                    (by name)
--    "queues": [{"name": text, "depth": int, "oldest_at": timestamptz|null}],
--    "backup": {"last_success_at": timestamptz|null, "stale_after_hours": 13}}
--
-- Notes:
--   * jobs: cron.job read as the function owner (postgres). pg_cron's row
--     policy shows a non-superuser only its own jobs, so a job scheduled by
--     another role does not appear; every Saker job is scheduled by postgres.
--     last_run_at / last_status come from the newest FINISHED run in
--     cron.job_run_details (status 'succeeded' or 'failed'; a run still
--     'starting', 'running', 'sending' or 'connecting' is not counted):
--     last_run_at is its start_time. Both are null when no finished run is
--     left inside the 7-day run-history retention window
--     (saker-cron-history-retention). failures_24h counts runs with status
--     'failed' that started in the last 24 hours. The job's command and run
--     messages are never returned.
--   * queues (by name): performance_recompute
--     (private.performance_recompute_queue, filled by
--     private.performance_source_change_trigger), progression_recompute
--     (private.progression_recompute_queue, private.progression_source_change_trigger)
--     and progression_enqueue_misses (private.progression_enqueue_misses,
--     accounts whose enqueue failed and that the nightly job re-queues). A
--     drained row is deleted, so depth is the row count and oldest_at the
--     oldest requested_at (first_missed_at for the misses); oldest_at is null
--     when the queue is empty. All three tables always exist, so the list is
--     never empty on a migrated database.
--   * backup.last_success_at: completed_at of the newest heartbeat
--     (20261115120000), null until the backup job writes one. The website
--     computes staleness; stale_after_hours is the agreed threshold (two
--     missed 6-hourly runs plus slack).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.admin_system_health()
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
    'backup', jsonb_build_object('last_success_at', v_last_backup, 'stale_after_hours', 13)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_system_health()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.admin_system_health() TO service_role;
COMMENT ON FUNCTION public.admin_system_health() IS
  'Server Ops only: {checked_at, jobs[{name, schedule, active, last_run_at, last_status, failures_24h}], '
  'queues[{name, depth, oldest_at}], backup{last_success_at, stale_after_hours}}. Names, counts and timestamps only.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.admin_system_health()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_system_health()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_system_health()', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_system_health grants are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
