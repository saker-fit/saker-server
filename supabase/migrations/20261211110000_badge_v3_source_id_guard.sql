-- Forward only: guard the health activity id cast in private.badge_v3_values.
--
-- 20261211100000 joined xp_events to health_activities with
--   AND (e.details ->> 'source_id') ~ '^[0-9]{1,18}$'
--   AND h.id = (e.details ->> 'source_id')::bigint
-- PostgreSQL may evaluate the cast before the pattern check, so an activity
-- event whose source_id is not a number (a uuid) failed the athlete's whole
-- recompute with 22P02. The cast now sits inside a CASE, which only runs it
-- for a numeric id. Nothing else in the function changes: the body is
-- patched in place and the patch must match exactly once.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $patch$
DECLARE
  v_def text;
  v_old constant text := 'AND h.id = (e.details ->> ''source_id'')::bigint';
  v_new constant text := 'AND h.id = CASE WHEN (e.details ->> ''source_id'') ~ ''^[0-9]{1,18}$'' '
                         || 'THEN (e.details ->> ''source_id'')::bigint END';
BEGIN
  v_def := pg_catalog.pg_get_functiondef('private.badge_v3_values(uuid,text)'::pg_catalog.regprocedure);
  IF (pg_catalog.length(v_def) - pg_catalog.length(pg_catalog.replace(v_def, v_old, '')))
       / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'badge_v3_values: expected exactly one source_id cast to patch';
  END IF;
  EXECUTE pg_catalog.replace(v_def, v_old, v_new);
END
$patch$;

COMMIT;
