-- Forward only (small database window, item 4): a bounded email-fragment
-- account search for the website's /ops account lookup, in the shape agreed
-- with the website on November 15, 2026.
--
-- public.admin_find_accounts_by_email(p_fragment text) RETURNS jsonb
--   {"items": [{"id": uuid, "email": text, "created_at": timestamptz}]}
--   SECURITY DEFINER (it reads auth.users), empty search_path, EXECUTE for
--   service_role only; refuses a request that carries an end-user identity
--   (42501). The fragment is trimmed and must be 3 to 254 characters, else
--   22023. It matches case-insensitively anywhere in the email, literally:
--   backslash, percent and underscore are escaped, so they match themselves.
--   Newest accounts first (created_at, then id), at most 20 items;
--   {"items": []} when nothing matches.
--
-- The website writes its own audit row before showing results and never logs
-- the typed fragment.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.admin_find_accounts_by_email(p_fragment text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_fragment text := pg_catalog.btrim(p_fragment);
  v_pattern text;
  v_items jsonb;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF v_fragment IS NULL OR pg_catalog.char_length(v_fragment) NOT BETWEEN 3 AND 254 THEN
    RAISE EXCEPTION 'The search needs 3 to 254 characters.' USING ERRCODE = '22023';
  END IF;

  v_pattern := '%'
    || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
         v_fragment, '\', '\\'), '%', '\%'), '_', '\_')
    || '%';

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'email', m.email, 'created_at', m.created_at
         ) ORDER BY m.created_at DESC, m.id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT u.id, u.email::text AS email, u.created_at
        FROM auth.users AS u
       WHERE u.email ILIKE v_pattern ESCAPE '\'
       ORDER BY u.created_at DESC, u.id DESC
       LIMIT 20
    ) AS m;

  RETURN jsonb_build_object('items', v_items);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_find_accounts_by_email(text)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.admin_find_accounts_by_email(text) TO service_role;
COMMENT ON FUNCTION public.admin_find_accounts_by_email(text) IS
  'Server Ops only: {"items":[{id, email, created_at}]} for up to 20 accounts whose email contains the trimmed '
  'fragment (3-254 chars, matched literally and case-insensitively), newest first.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.admin_find_accounts_by_email(text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_find_accounts_by_email(text)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.admin_find_accounts_by_email(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'admin_find_accounts_by_email grants are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
