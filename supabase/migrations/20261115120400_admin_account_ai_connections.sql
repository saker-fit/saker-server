-- Forward only (small database window, item 5): an account's Connect AI
-- connections for the website's /ops account page, in the shape agreed with
-- the website on November 15, 2026.
--
-- public.admin_account_ai_connections(p_user uuid) RETURNS jsonb
--   SECURITY DEFINER (private.ai_connections has no grants at all), empty
--   search_path, EXECUTE for service_role only; refuses a request that
--   carries an end-user identity (42501) and a NULL account (22023).
--
--   {"items": [{"id": uuid, "permissions": [text], "created_at": timestamptz,
--               "revoked_at": timestamptz | null}, ...]}
--
--   WHERE user_id = p_user, newest first (created_at, then id), at most 100,
--   {"items": []} when there are none. Issuer, audience and client_id are
--   never returned. Tombstones of deleted accounts (user_id NULL) never match.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.admin_account_ai_connections(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_items jsonb;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'An account id is required.' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'permissions', pg_catalog.to_jsonb(c.permissions),
           'created_at', c.created_at,
           'revoked_at', c.revoked_at
         ) ORDER BY c.created_at DESC, c.id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT a.id, a.permissions, a.created_at, a.revoked_at
        FROM private.ai_connections AS a
       WHERE a.user_id = p_user
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 100
    ) AS c;

  RETURN jsonb_build_object('items', v_items);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_account_ai_connections(uuid)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.admin_account_ai_connections(uuid) TO service_role;
COMMENT ON FUNCTION public.admin_account_ai_connections(uuid) IS
  'Server Ops only: {"items":[{id, permissions, created_at, revoked_at}]} for one account, newest first, '
  'at most 100. Never issuer, audience or client_id.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.admin_account_ai_connections(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_account_ai_connections(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_account_ai_connections(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_account_ai_connections grants are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
