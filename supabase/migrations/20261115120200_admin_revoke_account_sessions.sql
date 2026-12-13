-- Forward only (small database window, item 3): end every Supabase Auth
-- session of one account, for the website's /ops "sign out everywhere".
--
-- public.admin_revoke_account_sessions(p_user uuid) RETURNS jsonb
--   SECURITY DEFINER, empty search_path, EXECUTE for service_role only. It
--   refuses a request that carries an end-user identity (42501) and a NULL
--   account (22023). It deletes the account's rows from auth.sessions and
--   returns {"revoked_sessions": n}, the number deleted (0 for an unknown
--   account or one with no session; shape agreed with the website).
--   auth.refresh_tokens.session_id references auth.sessions with ON DELETE
--   CASCADE, so the refresh tokens go with them.
--
-- What happens to an access token that was already issued (verified on the
-- local stack, Supabase CLI 2.115.0, November 15, 2026):
--   * The JWT itself stays cryptographically valid until it expires
--     (jwt_expiry; supabase/config.toml does not set it, so the default 3600
--     seconds applies locally; production's value must be read from the
--     dashboard). But Saker does not rely on expiry:
--   * Data API (tables and RPCs): authenticator's pgrst.db_pre_request is
--     public.saker_primary_request_guard (20261107120001), which calls
--     public.saker_account_access_allowed(); for role authenticated that
--     requires a live auth.sessions row matching the JWT's session_id. After
--     the delete, the same token gets HTTP 403, SQLSTATE 28000 "The
--     authenticated session is unavailable." on the very next request.
--   * Every RLS table in public and storage.objects carries the restrictive
--     saker_live_account policy and the a_saker_account_write_barrier
--     trigger, both on the same predicate, so Storage and definer write
--     paths refuse the token too.
--   * Supabase Auth GET /user answers 403 session_not_found, so Edge
--     Functions that validate the bearer with Supabase Auth (delete-account,
--     off-text-search) refuse it; a refresh answers 400
--     refresh_token_not_found, so the app signs out at its next refresh.
--   * server/saker-api verifies the JWT locally (JWKS) and then forwards the
--     same bearer to PostgREST, so its data calls hit the pre-request guard.
--   * Not covered: Connect AI delegations (saker.fit-issued tokens on the
--     saker_semantic path) are not Auth sessions; revoke those separately
--     (private.ai_connections.revoked_at). Realtime was not tested.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.admin_revoke_account_sessions(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_deleted integer;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'An account id is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM auth.sessions WHERE user_id = p_user;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN jsonb_build_object('revoked_sessions', v_deleted);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_revoke_account_sessions(uuid)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.admin_revoke_account_sessions(uuid) TO service_role;
COMMENT ON FUNCTION public.admin_revoke_account_sessions(uuid) IS
  'Server Ops only: deletes the account''s auth.sessions rows (refresh tokens cascade); returns {"revoked_sessions": n}. '
  'Existing access tokens stop working at once through the session check in public.saker_account_access_allowed().';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.admin_revoke_account_sessions(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_revoke_account_sessions(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_revoke_account_sessions(uuid)', 'EXECUTE')
     OR NOT has_table_privilege('postgres', 'auth.sessions', 'DELETE') THEN
    RAISE EXCEPTION 'admin_revoke_account_sessions grants are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
