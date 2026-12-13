-- Forward only (wave 2 package B, item 2; audit P2-B3): bounded pg_cron run
-- history and a slower Connect AI preview purge.
--
-- cron.job_run_details had no retention (92,395 rows, 16 MB on production on
-- 2026-11-14, about 3,600 new rows a day). This adds:
--
--   * saker-cron-history-retention, daily at 04:41 UTC (clear of the 03:17,
--     03:37 and Sunday 04:23 jobs): deletes run history older than 7 days.
--   * a one-off delete of the existing backlog, capped at 250,000 rows per run
--     and safe to re-run (it deletes only rows already past the 7-day window).
--   * connect-ai-expired-preview-retention moves from every minute to every 15
--     minutes. Nothing depends on minute-level purging: every reader checks
--     expires_at itself (apply refuses with PA410, status answers 'expired'),
--     and each new preview first deletes that account's expired rows before it
--     counts the 16-preview quota. The only visible difference: for up to 15
--     minutes (not 1) after a preview expires, a status check answers
--     'expired' instead of 'Preview unavailable', and a retry that reuses the
--     same request_id gets the stored expired preview back instead of a new
--     one, as it already could for up to a minute.
--
-- saker-performance-recompute (*/2) and saker-progression-recompute (1-59/2)
-- are deliberately unchanged: how soon XP and performance appear after a
-- workout is a product decision. saker-performance-recompute is scheduled on
-- production by a website migration and does not exist on a replay of this
-- repository; nothing here references it.
--
-- Independent of wave 2 package A.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- Backlog: rows past the window, oldest first, at most 250,000 per run.
DO $backlog$
DECLARE
  v_deleted bigint;
BEGIN
  WITH old AS (
    SELECT d.runid
      FROM cron.job_run_details AS d
     WHERE coalesce(d.end_time, d.start_time) < pg_catalog.now() - interval '7 days'
     ORDER BY d.runid
     LIMIT 250000
  )
  DELETE FROM cron.job_run_details AS d
   USING old
   WHERE d.runid = old.runid;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RAISE NOTICE 'cron history retention: deleted % run rows older than 7 days', v_deleted;
END
$backlog$;

-- Daily retention job (re-created if it already exists).
DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'saker-cron-history-retention'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;
END
$schedule$;

SELECT cron.schedule('saker-cron-history-retention', '41 4 * * *',
  $job$DELETE FROM cron.job_run_details WHERE coalesce(end_time, start_time) < now() - interval '7 days'$job$);

-- Preview purge every 15 minutes; a database without the job is left alone.
DO $preview$
DECLARE
  v_job record;
BEGIN
  FOR v_job IN
    SELECT jobid, schedule FROM cron.job WHERE jobname = 'connect-ai-expired-preview-retention'
  LOOP
    IF v_job.schedule IS DISTINCT FROM '*/15 * * * *' THEN
      PERFORM cron.alter_job(v_job.jobid, schedule := '*/15 * * * *');
      RAISE NOTICE 'cron history retention: connect-ai-expired-preview-retention % -> */15 * * * *', v_job.schedule;
    END IF;
  END LOOP;
END
$preview$;

DO $postcheck$
BEGIN
  IF (SELECT count(*) FROM cron.job WHERE jobname = 'saker-cron-history-retention'
        AND schedule = '41 4 * * *' AND active
        AND command LIKE 'DELETE FROM cron.job_run_details%7 days%') <> 1 THEN
    RAISE EXCEPTION 'cron history retention job is missing or wrong';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'connect-ai-expired-preview-retention'
               AND schedule <> '*/15 * * * *') THEN
    RAISE EXCEPTION 'connect-ai-expired-preview-retention was not slowed';
  END IF;
END
$postcheck$;

COMMIT;
