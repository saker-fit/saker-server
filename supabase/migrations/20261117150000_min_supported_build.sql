-- Forward only (launch P1-R4): the minimum supported app build per platform,
-- read by the app at startup to show a blocking "Update required" screen.
--
-- public.get_min_supported_build(p_platform text) RETURNS jsonb
--   {"min_build": int, "message": text|null} for 'android' or 'ios'. Any
--   other value, including NULL, is refused (22023 "Unknown platform.").
--   SECURITY INVOKER, STABLE, empty search_path, no table: the minimums are
--   constants in the body, the pattern of public.saker_sync_contract_version().
--   EXECUTE for anon and authenticated only (the check runs before sign-in).
--
-- The owner raises a minimum by re-creating the function with
-- CREATE OR REPLACE (docs/release/MIN_SUPPORTED_BUILD_RUNBOOK.md); there is no
-- client write path. Both platforms start at 0, so nothing is blocked.
--
-- Compatibility: apps from before this migration never call it. Apps with the
-- gate block only on a fresh answer from this function and let the user
-- through when it is missing (older server), the network is down, or the
-- call errors or times out. Other migrations may guard on
-- public.get_min_supported_build('android')->>'min_build'.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.get_min_supported_build(p_platform text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  -- Minimum supported builds. Change only with CREATE OR REPLACE per the
  -- runbook; keep the two keys and the refusal below.
  IF p_platform = 'android' THEN
    RETURN '{"min_build": 0, "message": null}'::jsonb;
  ELSIF p_platform = 'ios' THEN
    RETURN '{"min_build": 0, "message": null}'::jsonb;
  END IF;
  RAISE EXCEPTION 'Unknown platform.' USING ERRCODE = '22023';
END;
$function$;

ALTER FUNCTION public.get_min_supported_build(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_min_supported_build(text)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_min_supported_build(text) TO anon, authenticated;
COMMENT ON FUNCTION public.get_min_supported_build(text) IS
  'App startup gate (P1-R4): {min_build, message} for ''android'' or ''ios''. '
  'Callable signed out. Refuses any other platform (22023). Raise with CREATE OR REPLACE.';

DO $postcheck$
BEGIN
  IF NOT has_function_privilege('anon', 'public.get_min_supported_build(text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_min_supported_build(text)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_min_supported_build(text)', 'EXECUTE')
     OR has_function_privilege('saker_semantic', 'public.get_min_supported_build(text)', 'EXECUTE')
     OR (SELECT p.prosecdef FROM pg_catalog.pg_proc AS p
          WHERE p.oid = 'public.get_min_supported_build(text)'::regprocedure)
     OR public.get_min_supported_build('android') <> '{"min_build": 0, "message": null}'::jsonb
     OR public.get_min_supported_build('ios') <> '{"min_build": 0, "message": null}'::jsonb THEN
    RAISE EXCEPTION 'get_min_supported_build grants, security mode or seed values are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';

COMMIT;
