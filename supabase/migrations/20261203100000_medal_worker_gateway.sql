-- Forward only: the medal worker RPCs are no longer executable with the public key.
--
-- 20261123110000_medal_queue.sql granted the five SECURITY DEFINER worker RPCs to anon, so the
-- owner's PC could call them with the public key plus the worker token. That breaks the DB-02
-- release rule "anon has no SECURITY DEFINER execute" (scripts/release/
-- supabase_db02_blocker_probe.sql). They are now executable only by service_role, and the
-- worker reaches them through the Edge Function supabase/functions/medal-worker, which runs
-- inside Supabase with the service key, allows only these five functions and their exact
-- parameters, and forwards the worker token. The database still verifies the token against its
-- stored sha256 (28000), so a leaked public key reaches nothing, and the service key never
-- leaves Supabase. A worker account was considered and rejected: CAPTCHA is on for every
-- password sign-in, so an unattended worker cannot sign in.
--
-- Deploy order: the Edge Function first (it answers 42501 until this migration), then the
-- worker switch to the gateway, then this migration. No table, policy or data changes; the
-- token table, the request path (request_medal, medal_manifest) and the art host are unchanged.
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON FUNCTION public.claim_medal_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_medal_brief(text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.medal_queue_summary(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_medal_jobs(text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_medal_brief(text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.medal_queue_summary(text) TO service_role;

COMMENT ON FUNCTION public.claim_medal_jobs(text, integer, integer) IS
  'Medal worker: requeue expired leases (3 attempts -> failed), then claim up to p_limit (1..10) queued jobs with SKIP LOCKED in priority order under a lease (1..7200 s). Returns jobs with facts (never a race name), the stored brief and sibling briefs. service_role EXECUTE (Edge Function medal-worker) + worker token only.';
COMMENT ON FUNCTION public.save_medal_brief(text, text, jsonb) IS
  'Medal worker: store the race-year brief if none exists (first writer wins) and return the stored brief. service_role EXECUTE (Edge Function medal-worker) + worker token only.';
COMMENT ON FUNCTION public.complete_medal_job(text, bigint, uuid, text, text, jsonb) IS
  'Medal worker: mark a claimed job ready with its art_key (medals/<medal_key>/<16 hex>.webp). Needs the claim token and an unexpired lease (PT409). service_role EXECUTE (Edge Function medal-worker) + worker token only.';
COMMENT ON FUNCTION public.fail_medal_job(text, bigint, uuid, text) IS
  'Medal worker: report a failed attempt; requeued, or failed after 3 attempts. Needs the claim token (PT409). service_role EXECUTE (Edge Function medal-worker) + worker token only.';
COMMENT ON FUNCTION public.medal_queue_summary(text) IS
  'Medal worker: queue counts per status and the oldest queued request time (backlog). service_role EXECUTE (Edge Function medal-worker) + worker token only.';

NOTIFY pgrst, 'reload schema';
COMMIT;
