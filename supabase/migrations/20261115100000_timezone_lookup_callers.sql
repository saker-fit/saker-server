-- Forward only (wave 2 package B, item 1; audit P1-B2): every remaining
-- function stops scanning pg_catalog.pg_timezone_names.
--
-- 20261112120000_timezone_lookup_cache.sql moved the progression reads to a
-- primary-key lookup in private.timezone_names. Seven functions still walk the
-- whole tz database on every call (783 ms in a fresh backend, ~60 ms warm on
-- production). The worst is public.trg_auto_complete_cardio, an AFTER INSERT
-- row trigger on public.health_activities: a 200-activity Health Connect
-- import paid the scan once per running/cycling/swimming row (~2.9 s locally
-- in a fresh backend).
--
-- Each body is rewritten from its stored definition (pg_get_functiondef) by an
-- exact, counted text substitution, then re-created with CREATE OR REPLACE, so
-- owner, ACL, comment, SECURITY, volatility and SET clauses are unchanged:
--
--   * SECURITY DEFINER functions owned by postgres: the relation
--     `pg_catalog.pg_timezone_names` becomes `private.timezone_names`. Every
--     use reads only the `name` column, and the table holds exactly the names
--     the view lists (refreshed weekly, never emptied), so EXISTS(... WHERE
--     name = x) answers identically for valid, unknown, blank and NULL zones.
--   * public.get_my_performance_snapshot is SECURITY INVOKER and runs as
--     `authenticated`, which has no USAGE on schema private. Its
--     `CASE WHEN EXISTS (... pg_timezone_names ...) THEN profile.timezone ELSE
--     'UTC' END` becomes public.saker_timezone_or_utc(profile.timezone): a new
--     SECURITY DEFINER wrapper of private.timezone_or_utc (same answer: the
--     exact name when Postgres knows it, otherwise 'UTC'; NULL gives 'UTC').
--     It reveals only whether a string is a tz name.
--
-- A substitution that does not find exactly the expected number of matches
-- raises and rolls the whole migration back. The postcheck extends the
-- 20261112120000 guard: no function in public or private other than the
-- refresher may mention pg_timezone_names. A second run recognises bodies it
-- already rewrote and changes nothing.
--
-- Independent of wave 2 package A (it replaces none of these functions).
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regprocedure('private.timezone_or_utc(text)') IS NULL
     OR to_regclass('private.timezone_names') IS NULL
     OR (SELECT count(*) FROM private.timezone_names) < 300 THEN
    RAISE EXCEPTION 'timezone lookup callers need 20261112120000_timezone_lookup_cache';
  END IF;
END
$preflight$;

CREATE OR REPLACE FUNCTION public.saker_timezone_or_utc(p_name text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.timezone_or_utc(p_name);
$function$;

REVOKE ALL ON FUNCTION public.saker_timezone_or_utc(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saker_timezone_or_utc(text) TO authenticated, service_role;

COMMENT ON FUNCTION public.saker_timezone_or_utc(text) IS
  'p_name when it is exactly a name in pg_timezone_names (via '
  'private.timezone_names), otherwise UTC. For SECURITY INVOKER callers that '
  'cannot read schema private.';

DO $rewrite$
DECLARE
  v_target record;
  v_def text;
  v_new text;
  v_found integer;
  v_before record;
  v_after record;
BEGIN
  FOR v_target IN
    SELECT * FROM (VALUES
      ('private.refresh_performance_user(uuid)', 'table', 1),
      ('public.link_completed_activity_to_plan(text,bigint,bigint,boolean)', 'table', 1),
      ('public.trg_auto_complete_cardio()', 'table', 1),
      ('public.import_macrofactor_logs(uuid,jsonb)', 'table', 1),
      ('private.saker_change_nutrition(uuid,jsonb)', 'table', 2),
      ('private.publish_builder_plan_for_user(uuid,uuid,jsonb,uuid)', 'table', 1),
      ('public.get_my_performance_snapshot(text)', 'invoker_case', 1)
    ) AS t(fn, mode, expected)
  LOOP
    IF to_regprocedure(v_target.fn) IS NULL THEN
      RAISE EXCEPTION 'timezone callers: % is missing', v_target.fn;
    END IF;

    SELECT p.prosecdef, p.proowner, p.proacl, p.proconfig, p.provolatile,
           obj_description(p.oid, 'pg_proc') AS comment
      INTO v_before
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_target.fn::regprocedure;
    v_def := pg_catalog.pg_get_functiondef(v_target.fn::regprocedure);

    IF v_target.mode = 'table' THEN
      IF NOT v_before.prosecdef
         OR NOT has_table_privilege(v_before.proowner, 'private.timezone_names', 'SELECT') THEN
        RAISE EXCEPTION 'timezone callers: % must be SECURITY DEFINER with an owner that reads private.timezone_names',
          v_target.fn;
      END IF;
      v_found := (length(v_def) - length(replace(v_def, 'pg_catalog.pg_timezone_names', '')))
        / length('pg_catalog.pg_timezone_names');
      v_new := replace(v_def, 'pg_catalog.pg_timezone_names', 'private.timezone_names');
    ELSE
      IF v_before.prosecdef THEN
        RAISE EXCEPTION 'timezone callers: % was expected to be SECURITY INVOKER', v_target.fn;
      END IF;
      v_found := regexp_count(v_def,
        'case\s+when\s+exists\s*\(\s*select\s+1\s+from\s+pg_catalog\.pg_timezone_names\s+zones\s+where\s+zones\.name\s*=\s*profile\.timezone\s*\)\s*then\s+profile\.timezone\s+else\s+''UTC''\s+end',
        1, 'i');
      v_new := regexp_replace(v_def,
        'case\s+when\s+exists\s*\(\s*select\s+1\s+from\s+pg_catalog\.pg_timezone_names\s+zones\s+where\s+zones\.name\s*=\s*profile\.timezone\s*\)\s*then\s+profile\.timezone\s+else\s+''UTC''\s+end',
        'public.saker_timezone_or_utc(profile.timezone)', 'gi');
    END IF;

    -- A second run finds the body already rewritten: leave it as it is.
    IF v_found = 0 AND position('pg_timezone_names' IN v_def) = 0
       AND position(CASE v_target.mode WHEN 'table' THEN 'private.timezone_names'
                    ELSE 'public.saker_timezone_or_utc(profile.timezone)' END IN v_def) > 0 THEN
      RAISE NOTICE 'timezone callers: % already uses the cached zone list', v_target.fn;
      CONTINUE;
    END IF;

    IF v_found <> v_target.expected THEN
      RAISE EXCEPTION 'timezone callers: % has % zone scans, expected %; body differs from the reviewed definition',
        v_target.fn, v_found, v_target.expected;
    END IF;

    EXECUTE v_new;

    SELECT p.prosecdef, p.proowner, p.proacl, p.proconfig, p.provolatile,
           obj_description(p.oid, 'pg_proc') AS comment, p.prosrc
      INTO v_after
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_target.fn::regprocedure;
    IF v_after.prosecdef IS DISTINCT FROM v_before.prosecdef
       OR v_after.proowner IS DISTINCT FROM v_before.proowner
       OR v_after.proacl IS DISTINCT FROM v_before.proacl
       OR v_after.proconfig IS DISTINCT FROM v_before.proconfig
       OR v_after.provolatile IS DISTINCT FROM v_before.provolatile
       OR v_after.comment IS DISTINCT FROM v_before.comment
       OR position('pg_timezone_names' IN v_after.prosrc) > 0 THEN
      RAISE EXCEPTION 'timezone callers: rewriting % changed more than its zone lookup', v_target.fn;
    END IF;
    RAISE NOTICE 'timezone callers: % now uses the cached zone list (% lookup(s))',
      v_target.fn, v_found;
  END LOOP;
END
$rewrite$;

-- Guard (extends 20261112120000): only the refresher may read the view.
DO $postcheck$
DECLARE
  v_offenders text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_offenders
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
   WHERE n.nspname IN ('public', 'private')
     AND p.oid <> 'private.refresh_timezone_names()'::regprocedure
     AND position('pg_timezone_names' IN p.prosrc) > 0;
  IF v_offenders IS NOT NULL THEN
    RAISE EXCEPTION 'functions still scan pg_timezone_names: %', v_offenders;
  END IF;

  IF public.saker_timezone_or_utc('America/Denver') <> 'America/Denver'
     OR public.saker_timezone_or_utc('america/denver') <> 'UTC'
     OR public.saker_timezone_or_utc('') <> 'UTC'
     OR public.saker_timezone_or_utc(NULL) <> 'UTC' THEN
    RAISE EXCEPTION 'saker_timezone_or_utc postcheck failed';
  END IF;

  IF has_function_privilege('anon', 'public.saker_timezone_or_utc(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.saker_timezone_or_utc(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_performance_snapshot(text)', 'EXECUTE')
  THEN
    RAISE EXCEPTION 'timezone callers changed a grant';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';

COMMIT;
