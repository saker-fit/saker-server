-- DB-02 correctness and authorization hardening.
--
-- This forward migration is deliberately limited to release-blocking security
-- findings that affect ownership, caller authority, Storage privacy, or safe
-- defaults for future local-first/sync objects. It does not attempt to clear
-- advisory-only performance warnings or unused-index findings.

BEGIN;

-- auth.role() is deprecated for authorization decisions. Replace only the
-- eight reviewed Saker functions, fail closed if a signature or expected
-- marker is missing, and preserve each function's existing ACL and attributes.
DO $migration$
DECLARE
  function_signature text;
  function_oid regprocedure;
  function_definition text;
  target_signatures constant text[] := ARRAY[
    'public._assert_content_report_admin_reader()',
    'public._enforce_food_cache_daily_limit()',
    'public._enforce_food_log_daily_limit()',
    'public._record_food_log_rate_limit_event()',
    'public._set_auth_uid()',
    'public.event_instance_rate_limit()',
    'public.record_arena_event_result(uuid,uuid,uuid,uuid,uuid,text,integer,integer,double precision,text,uuid,uuid,jsonb)',
    'public.user_event_participation_prepare()'
  ];
BEGIN
  FOREACH function_signature IN ARRAY target_signatures LOOP
    function_oid := to_regprocedure(function_signature);
    IF function_oid IS NULL THEN
      RAISE EXCEPTION 'DB-02 target function is missing: %', function_signature;
    END IF;

    function_definition := pg_get_functiondef(function_oid);
    IF strpos(function_definition, 'auth.role()') = 0 THEN
      RAISE EXCEPTION 'DB-02 auth.role() marker is missing: %', function_signature;
    END IF;

    EXECUTE replace(
      function_definition,
      'auth.role()',
      '(auth.jwt() ->> ''role'')'
    );
  END LOOP;
END
$migration$;

-- Trigger functions are invoked by table triggers, never directly by mobile
-- clients. Remove inherited/default callable surfaces for every public trigger
-- function and retain service-role execution for operations and migrations.
DO $migration$
DECLARE
  target_function regprocedure;
BEGIN
  FOR target_function IN
    SELECT function_row.oid::regprocedure
    FROM pg_proc function_row
    JOIN pg_namespace function_namespace
      ON function_namespace.oid = function_row.pronamespace
    WHERE function_namespace.nspname = 'public'
      AND function_row.prorettype = 'pg_catalog.trigger'::regtype
    ORDER BY function_row.oid::regprocedure::text
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      target_function
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %s TO service_role',
      target_function
    );
  END LOOP;
END
$migration$;

REVOKE EXECUTE ON FUNCTION
  public.health_activity_local_date(uuid, timestamp with time zone)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.health_activity_local_date(uuid, timestamp with time zone)
TO service_role;

DO $migration$
DECLARE
  target_function regprocedure;
  target_count integer := 0;
BEGIN
  FOR target_function IN
    SELECT function_row.oid::regprocedure
    FROM pg_proc function_row
    JOIN pg_namespace function_namespace
      ON function_namespace.oid = function_row.pronamespace
    WHERE function_namespace.nspname = 'public'
      AND function_row.proname = 'log_food_with_fast_handling'
    ORDER BY function_row.oid::regprocedure::text
  LOOP
    target_count := target_count + 1;
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon',
      target_function
    );
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role',
      target_function
    );
  END LOOP;

  IF target_count = 0 THEN
    RAISE EXCEPTION 'DB-02 log_food_with_fast_handling function is missing';
  END IF;
END
$migration$;

-- Moderation review rows are an internal service-role surface. Authenticated
-- DML grants without any policy are both misleading and unsafe for future
-- policy changes.
REVOKE ALL ON TABLE public.food_flag_reviews
FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.food_flag_reviews TO service_role;

DROP POLICY IF EXISTS eb_update ON public.equipment_brands;
CREATE POLICY eb_update
ON public.equipment_brands
FOR UPDATE
TO authenticated
USING (user_id = auth.uid() AND is_system = false)
WITH CHECK (user_id = auth.uid() AND is_system = false);

DROP POLICY IF EXISTS recipes_owner ON public.recipes;
CREATE POLICY recipes_owner
ON public.recipes
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS recipe_ingredients_owner ON public.recipe_ingredients;
CREATE POLICY recipe_ingredients_owner
ON public.recipe_ingredients
TO authenticated
USING (
  recipe_id IN (
    SELECT recipe_row.id
    FROM public.recipes AS recipe_row
    WHERE recipe_row.user_id = auth.uid()
  )
)
WITH CHECK (
  recipe_id IN (
    SELECT recipe_row.id
    FROM public.recipes AS recipe_row
    WHERE recipe_row.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS tdee_history_update ON public.tdee_history;
CREATE POLICY tdee_history_update
ON public.tdee_history
FOR UPDATE
TO authenticated
USING (auth.uid() = user_id)
WITH CHECK (auth.uid() = user_id);

-- Public buckets can serve an object by its known public URL without granting
-- anonymous metadata listing. Authenticated owners retain SELECT so Storage
-- upsert continues to satisfy the documented select/insert/update contract.
DROP POLICY IF EXISTS "Public read post-images" ON storage.objects;
DROP POLICY IF EXISTS "Users read own image metadata" ON storage.objects;
CREATE POLICY "Users read own image metadata"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'post-images'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

-- New app-owned objects must be granted deliberately. Existing ACLs remain
-- unchanged; only future defaults are fail-closed for clients.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  GRANT EXECUTE ON FUNCTIONS TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA private
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
  GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
  GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA private
  GRANT EXECUTE ON FUNCTIONS TO service_role;

COMMIT;
