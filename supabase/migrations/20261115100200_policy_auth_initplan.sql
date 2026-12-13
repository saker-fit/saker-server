-- Forward only (wave 2 package B, item 3; audit P2-B6): row-level security
-- policies evaluate auth.uid(), auth.jwt() and auth.role() once per statement.
--
-- A bare auth.uid() in a policy is re-evaluated for every row the policy
-- checks. Written as (SELECT auth.uid()) it becomes an initplan: evaluated
-- once per statement, same value (the functions are STABLE and read only the
-- request's JWT settings). This is the rewrite the Supabase performance
-- advisor asks for (auth_rls_initplan); it changes no policy's meaning.
--
-- The policies are rewritten from the catalog at apply time, not from a
-- hand-written list, because wave 2 package A replaces at least one policy
-- before this runs and production may hold policies this repository did not
-- create:
--
--   * scope: every policy on a table in schema public owned by postgres and
--     not belonging to an extension, plus this project's own policies on
--     storage.objects (allow-list below). Schema private, extension tables and
--     Supabase-owned tables are left alone.
--   * each USING / WITH CHECK expression is deparsed with an empty
--     search_path (fully qualified), every bare auth.uid() / auth.jwt() /
--     auth.role() is wrapped, occurrences already wrapped are kept, and the
--     policy is changed with ALTER POLICY (roles, command, PERMISSIVE /
--     RESTRICTIVE and name are untouched). A policy with nothing to wrap is
--     skipped.
--   * after each ALTER the stored expression is read back and un-wrapped; it
--     must equal the original exactly and contain no bare call. Any mismatch
--     raises, and the whole migration rolls back.
--
-- A NOTICE names every changed policy. Re-running changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $initplan$
DECLARE
  -- This project's storage.objects policies (repository migrations
  -- 20260823184937, 20260823185012, 20261017030935, 20261104120000).
  c_storage_policies constant text[] := ARRAY[
    'Private delete own food scan training media',
    'Private delete own post/passport media',
    'Private read own food scan training media',
    'Private read visible post/passport media',
    'Private update own post/passport media',
    'Private upload own food scan training media',
    'Private upload own post/passport media',
    'Users delete own images',
    'Users read own image metadata',
    'Users update own images',
    'Users upload own images',
    'Visible read post-images',
    'saker_live_account'
  ];
  c_wrapped constant text := '\( SELECT auth\.(uid|jwt|role)\(\) AS \1\)';
  c_bare constant text := 'auth\.(uid|jwt|role)\(\)';
  v_policy record;
  v_using text;
  v_check text;
  v_sql text;
  v_after record;
  v_changed integer := 0;
  v_skipped integer := 0;
BEGIN
  -- Deparse and re-parse with no implicit schemas, so the round trip resolves
  -- every name exactly as stored.
  PERFORM pg_catalog.set_config('search_path', '', true);

  FOR v_policy IN
    SELECT pol.oid, pol.polname, n.nspname, c.relname,
           pg_catalog.pg_get_expr(pol.polqual, pol.polrelid) AS using_expr,
           pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expr
      FROM pg_catalog.pg_policy AS pol
      JOIN pg_catalog.pg_class AS c ON c.oid = pol.polrelid
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE (
             n.nspname = 'public'
             AND c.relowner = 'postgres'::regrole
             AND NOT EXISTS (
               SELECT 1 FROM pg_catalog.pg_depend AS d
                WHERE d.classid = 'pg_catalog.pg_class'::regclass
                  AND d.objid = c.oid AND d.deptype = 'e')
           )
        OR (
             n.nspname = 'storage' AND c.relname = 'objects'
             AND pol.polname = ANY (c_storage_policies)
           )
     ORDER BY n.nspname, c.relname, pol.polname
  LOOP
    -- Protect calls that are already wrapped, wrap the bare ones, restore.
    v_using := pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
      v_policy.using_expr, c_wrapped, pg_catalog.chr(1) || '\1' || pg_catalog.chr(2), 'g'),
      c_bare, '(SELECT auth.\1())', 'g'),
      pg_catalog.chr(1) || '(uid|jwt|role)' || pg_catalog.chr(2), '( SELECT auth.\1() AS \1)', 'g');
    v_check := pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
      v_policy.check_expr, c_wrapped, pg_catalog.chr(1) || '\1' || pg_catalog.chr(2), 'g'),
      c_bare, '(SELECT auth.\1())', 'g'),
      pg_catalog.chr(1) || '(uid|jwt|role)' || pg_catalog.chr(2), '( SELECT auth.\1() AS \1)', 'g');
    IF v_using IS NOT DISTINCT FROM v_policy.using_expr
       AND v_check IS NOT DISTINCT FROM v_policy.check_expr THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    v_sql := pg_catalog.format('ALTER POLICY %I ON %I.%I', v_policy.polname, v_policy.nspname, v_policy.relname);
    IF v_using IS DISTINCT FROM v_policy.using_expr THEN
      v_sql := v_sql || ' USING (' || v_using || ')';
    END IF;
    IF v_check IS DISTINCT FROM v_policy.check_expr THEN
      v_sql := v_sql || ' WITH CHECK (' || v_check || ')';
    END IF;
    EXECUTE v_sql;

    SELECT pg_catalog.pg_get_expr(pol.polqual, pol.polrelid) AS using_expr,
           pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expr
      INTO v_after
      FROM pg_catalog.pg_policy AS pol
     WHERE pol.oid = v_policy.oid;

    IF pg_catalog.regexp_replace(v_after.using_expr, c_wrapped, 'auth.\1()', 'g')
         IS DISTINCT FROM pg_catalog.regexp_replace(v_policy.using_expr, c_wrapped, 'auth.\1()', 'g')
       OR pg_catalog.regexp_replace(v_after.check_expr, c_wrapped, 'auth.\1()', 'g')
         IS DISTINCT FROM pg_catalog.regexp_replace(v_policy.check_expr, c_wrapped, 'auth.\1()', 'g')
       OR pg_catalog.regexp_count(coalesce(v_after.using_expr, ''), c_bare)
         <> pg_catalog.regexp_count(coalesce(v_after.using_expr, ''), c_wrapped)
       OR pg_catalog.regexp_count(coalesce(v_after.check_expr, ''), c_bare)
         <> pg_catalog.regexp_count(coalesce(v_after.check_expr, ''), c_wrapped)
    THEN
      RAISE EXCEPTION 'policy initplan: %.% "%" did not round-trip. before USING % CHECK %; after USING % CHECK %',
        v_policy.nspname, v_policy.relname, v_policy.polname,
        v_policy.using_expr, v_policy.check_expr, v_after.using_expr, v_after.check_expr;
    END IF;

    v_changed := v_changed + 1;
    RAISE NOTICE 'policy initplan: %.% "%" (calls wrapped: USING %, WITH CHECK %)',
      v_policy.nspname, v_policy.relname, v_policy.polname,
      pg_catalog.regexp_count(coalesce(v_after.using_expr, ''), c_wrapped) - pg_catalog.regexp_count(coalesce(v_policy.using_expr, ''), c_wrapped),
      pg_catalog.regexp_count(coalesce(v_after.check_expr, ''), c_wrapped) - pg_catalog.regexp_count(coalesce(v_policy.check_expr, ''), c_wrapped);
  END LOOP;

  RAISE NOTICE 'policy initplan: % policies changed, % in scope had nothing to wrap',
    v_changed, v_skipped;
END
$initplan$;

DO $postcheck$
DECLARE
  v_left text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', '', true);
  SELECT string_agg(pg_catalog.format('%I.%I %I', n.nspname, c.relname, pol.polname), ', ')
    INTO v_left
    FROM pg_catalog.pg_policy AS pol
    JOIN pg_catalog.pg_class AS c ON c.oid = pol.polrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relowner = 'postgres'::regrole
     AND pg_catalog.regexp_count(
           coalesce(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), '') || ' '
           || coalesce(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), ''),
           'auth\.(uid|jwt|role)\(\)')
         <> pg_catalog.regexp_count(
           coalesce(pg_catalog.pg_get_expr(pol.polqual, pol.polrelid), '') || ' '
           || coalesce(pg_catalog.pg_get_expr(pol.polwithcheck, pol.polrelid), ''),
           '\( SELECT auth\.(uid|jwt|role)\(\) AS \1\)');
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION 'policy initplan: policies still call auth functions per row: %', v_left;
  END IF;
END
$postcheck$;

COMMIT;
