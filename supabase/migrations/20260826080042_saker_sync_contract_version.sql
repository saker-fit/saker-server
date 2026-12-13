-- Stable, unauthenticated discovery contract for the Saker-owned sync API.
--
-- This marker is deliberately the final P5c migration. Its preflight proves
-- that both the P5b synchronization foundation and the cascade-safe account
-- lifetime barrier are present before readiness can advertise contract v1.
-- The function itself reads no tables, claims, settings, or request state.

BEGIN;

DO $preflight$
DECLARE
  enqueue_oid oid := pg_catalog.to_regprocedure(
    'private.enqueue_performance_recompute(uuid,text)'
  )::oid;
  missing_signatures text[];
BEGIN
  SELECT pg_catalog.array_agg(required.signature ORDER BY required.signature)
  INTO missing_signatures
  FROM pg_catalog.unnest(ARRAY[
    'public.saker_sync_pull(uuid,text,integer,bigint,bigint,integer)',
    'public.saker_sync_push(jsonb)',
    'public.saker_sync_register_device(uuid,integer,bigint,text,text,bigint)',
    'public.saker_sync_snapshot(jsonb)'
  ]::text[]) AS required(signature)
  WHERE pg_catalog.to_regprocedure(required.signature) IS NULL;

  IF missing_signatures IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'Saker sync contract-version migration requires the complete P5b RPC foundation.',
      DETAIL = pg_catalog.array_to_string(missing_signatures, ', ');
  END IF;

  IF pg_catalog.to_regclass('private.sync_streams') IS NULL
     OR pg_catalog.to_regclass('private.sync_receipts') IS NULL
     OR pg_catalog.to_regclass('private.sync_snapshot_sessions') IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'Saker sync contract-version migration requires the complete P5b storage foundation.';
  END IF;

  IF enqueue_oid IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc AS procedure
    JOIN pg_catalog.pg_roles AS owner_role
      ON owner_role.oid = procedure.proowner
    JOIN pg_catalog.pg_language AS function_language
      ON function_language.oid = procedure.prolang
    WHERE procedure.oid = enqueue_oid
      AND owner_role.rolname = 'postgres'
      AND function_language.lanname = 'sql'
      AND procedure.prosecdef
      AND procedure.provolatile = 'v'
      AND procedure.prokind = 'f'
      AND pg_catalog.cardinality(procedure.proconfig) = 1
      AND procedure.proconfig[1] IN ('search_path=', 'search_path=""')
      AND pg_catalog.pg_get_function_arguments(procedure.oid) =
        'p_user_id uuid, p_reason text DEFAULT ''source_changed''::text'
      AND pg_catalog.strpos(
        pg_catalog.lower(procedure.prosrc),
        'eligible_user as materialized'
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.lower(procedure.prosrc),
        'from auth.users as auth_user'
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.lower(procedure.prosrc),
        'for key share of auth_user'
      ) > 0
      AND pg_catalog.strpos(
        pg_catalog.lower(procedure.prosrc),
        'from eligible_user'
      ) > 0
      AND procedure.proacl IS NOT NULL
      AND pg_catalog.has_function_privilege(
        'service_role',
        procedure.oid,
        'EXECUTE'
      )
      AND NOT pg_catalog.has_function_privilege(
        'anon',
        procedure.oid,
        'EXECUTE'
      )
      AND NOT pg_catalog.has_function_privilege(
        'authenticated',
        procedure.oid,
        'EXECUTE'
      )
      AND EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(procedure.proacl) AS acl
        WHERE acl.grantee = 'service_role'::pg_catalog.regrole::oid
          AND acl.privilege_type = 'EXECUTE'
          AND NOT acl.is_grantable
      )
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.aclexplode(procedure.proacl) AS acl
        WHERE acl.privilege_type = 'EXECUTE'
          AND (
            acl.grantee = 0
            OR acl.grantee NOT IN (
              procedure.proowner,
              'service_role'::pg_catalog.regrole::oid
            )
            OR (
              acl.grantee = 'service_role'::pg_catalog.regrole::oid
              AND acl.is_grantable
            )
          )
      )
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'Saker sync contract-version migration requires the cascade-safe account lifetime barrier.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint AS constraint_row
    WHERE constraint_row.conrelid =
      'private.performance_recompute_queue'::pg_catalog.regclass
      AND constraint_row.confrelid = 'auth.users'::pg_catalog.regclass
      AND constraint_row.contype = 'f'
      AND constraint_row.confdeltype = 'c'
      AND constraint_row.convalidated
      AND pg_catalog.pg_get_constraintdef(
        constraint_row.oid,
        true
      ) = 'FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE'
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'Saker sync contract-version migration requires the validated account cascade.';
  END IF;
END;
$preflight$;

CREATE FUNCTION public.saker_sync_contract_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT 1::integer;
$function$;

ALTER FUNCTION public.saker_sync_contract_version() OWNER TO postgres;

REVOKE ALL ON FUNCTION public.saker_sync_contract_version()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_contract_version()
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.saker_sync_contract_version() IS
  'Returns the installed Saker sync database contract version without reading data.';

NOTIFY pgrst, 'reload schema';

COMMIT;
