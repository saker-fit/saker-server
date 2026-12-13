-- Forward only (wave 2 package B, item 5; advisor function_search_path_mutable):
-- pin search_path on the project's SECURITY INVOKER functions in public.
--
-- 44 project functions in public (normalisers, label builders, validation
-- helpers and updated_at / ownership trigger functions) have no search_path
-- setting, so each resolves unqualified names with whatever path its caller
-- has. They are pinned to the path every caller has today:
--
--   pg_catalog, public, extensions
--
-- (PostgREST requests run with `public, extensions`; pg_cron and migrations
-- run as postgres with `"$user", public, extensions`; pg_catalog is always
-- searched first when it is not listed, so listing it first changes nothing.
-- No schema named after a calling role holds an object these bodies use.)
-- An empty path is not used: not every body is fully schema-qualified.
--
-- Selected from the catalog at apply time, because wave 2 package A replaces
-- some function bodies before this runs (CREATE OR REPLACE without SET clears
-- a setting) and production may hold functions this repository did not
-- create: every function or procedure in schema public that is owned by
-- postgres, is not SECURITY DEFINER (those already pin their path), has no
-- search_path setting, and is not a member of an extension (pg_trgm and
-- unaccent install 35 functions into public; they are left alone).
--
-- Exclusions: none found. Every pinned function was exercised on a local
-- replay (each normaliser compared pinned against unpinned on sample inputs,
-- every trigger through the full set of database matrices).
--
-- A pinned SQL function is no longer inlined by the planner; measured cost
-- about 1.6 microseconds per call (build_exercise_display_name, 200,000 calls).
--
-- A NOTICE names every pinned function. Re-running pins nothing new.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $pin$
DECLARE
  -- Functions to leave unpinned, with the reason, if one is ever found to
  -- break (signature -> reason). Empty: nothing broke on the local replay.
  c_excluded constant jsonb := '{}'::jsonb;
  v_fn record;
  v_count integer := 0;
BEGIN
  FOR v_fn IN
    SELECT p.oid, p.oid::regprocedure::text AS signature, p.prokind
      FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.prokind IN ('f', 'p')
       AND p.proowner = 'postgres'::regrole
       AND NOT p.prosecdef
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.unnest(p.proconfig) AS setting
          WHERE setting LIKE 'search_path=%')
       AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_depend AS d
          WHERE d.classid = 'pg_catalog.pg_proc'::regclass
            AND d.objid = p.oid AND d.deptype = 'e')
     ORDER BY 2
  LOOP
    IF c_excluded ? v_fn.signature THEN
      RAISE NOTICE 'search_path pin: % left unpinned (%)', v_fn.signature, c_excluded ->> v_fn.signature;
      CONTINUE;
    END IF;
    EXECUTE pg_catalog.format('ALTER %s %s SET search_path = pg_catalog, public, extensions',
      CASE v_fn.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, v_fn.signature);
    v_count := v_count + 1;
    RAISE NOTICE 'search_path pin: %', v_fn.signature;
  END LOOP;
  RAISE NOTICE 'search_path pin: % functions pinned', v_count;
END
$pin$;

DO $postcheck$
DECLARE
  v_left text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ')
    INTO v_left
    FROM pg_catalog.pg_proc AS p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.prokind IN ('f', 'p')
     AND p.proowner = 'postgres'::regrole
     AND NOT p.prosecdef
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.unnest(p.proconfig) AS s WHERE s LIKE 'search_path=%')
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend AS d
                      WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'search_path pin: still unpinned: %', v_left;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_depend AS d
        ON d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
     WHERE p.pronamespace = 'public'::regnamespace
       AND p.proconfig IS NOT NULL) THEN
    RAISE EXCEPTION 'search_path pin: an extension function was changed';
  END IF;
END
$postcheck$;

COMMIT;
