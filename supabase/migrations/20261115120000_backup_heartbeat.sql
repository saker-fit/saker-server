-- Forward only (small database window, item 2; audit P1-B1): a heartbeat the
-- encrypted backup job writes after its upload succeeded, so the age of the
-- newest good backup can be read from the database (admin_system_health,
-- 20261115120100) instead of from GitHub.
--
--   * private.backup_heartbeats: one row per successful backup. It holds the
--     completion time, the trigger kind (schedule or workflow_dispatch), the
--     GitHub run id and the encrypted archive's size. No object name, bucket,
--     endpoint, key or connection detail is stored.
--   * private.record_backup_heartbeat(kind, artifact_bytes, run_id):
--     SECURITY DEFINER, empty search_path, EXECUTE for service_role only (the
--     postgres owner can always call it; the backup workflow connects as
--     postgres with its existing SUPABASE_BACKUP_DB_URL secret). It refuses
--     a request that carries an end-user identity, records the row with the
--     server's clock and prunes rows older than 400 days (about 1,600 rows
--     at four backups a day).
--
-- The table is not readable by anon, authenticated or service_role; only the
-- two functions read or write it.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.backup_heartbeats (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  completed_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  kind text NOT NULL CHECK (kind IN ('schedule', 'workflow_dispatch', 'manual')),
  github_run_id bigint CHECK (github_run_id IS NULL OR github_run_id > 0),
  artifact_bytes bigint NOT NULL CHECK (artifact_bytes > 0)
);
CREATE INDEX backup_heartbeats_completed_idx
  ON private.backup_heartbeats (completed_at DESC);
ALTER TABLE private.backup_heartbeats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.backup_heartbeats FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
COMMENT ON TABLE private.backup_heartbeats IS
  'One row per encrypted backup whose upload succeeded (supabase-backup.yml). '
  'Times, trigger kind, GitHub run id and archive size only; no names, keys or locations.';

CREATE FUNCTION private.record_backup_heartbeat(
  p_kind text,
  p_artifact_bytes bigint,
  p_github_run_id bigint DEFAULT NULL
)
RETURNS timestamptz
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_completed_at timestamptz;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('schedule', 'workflow_dispatch', 'manual')
     OR p_artifact_bytes IS NULL OR p_artifact_bytes <= 0
     OR (p_github_run_id IS NOT NULL AND p_github_run_id <= 0) THEN
    RAISE EXCEPTION 'Invalid backup heartbeat.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.backup_heartbeats (kind, github_run_id, artifact_bytes)
  VALUES (p_kind, p_github_run_id, p_artifact_bytes)
  RETURNING completed_at INTO v_completed_at;

  DELETE FROM private.backup_heartbeats
   WHERE completed_at < pg_catalog.now() - interval '400 days';

  RETURN v_completed_at;
END;
$function$;

REVOKE ALL ON FUNCTION private.record_backup_heartbeat(text, bigint, bigint)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION private.record_backup_heartbeat(text, bigint, bigint) TO service_role;
COMMENT ON FUNCTION private.record_backup_heartbeat(text, bigint, bigint) IS
  'Called by the backup workflow after the encrypted upload succeeded. Service role or owner only.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'private.record_backup_heartbeat(text,bigint,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.record_backup_heartbeat(text,bigint,bigint)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'private.record_backup_heartbeat(text,bigint,bigint)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'private.backup_heartbeats', 'SELECT')
     OR has_table_privilege('service_role', 'private.backup_heartbeats', 'SELECT') THEN
    RAISE EXCEPTION 'backup heartbeat grants are wrong';
  END IF;
END
$postcheck$;

COMMIT;
