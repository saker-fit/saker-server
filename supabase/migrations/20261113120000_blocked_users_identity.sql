-- get_blocked_users_with_identity() lists the caller's blocks with the
-- blocked person's public identity (username, display name, avatar) for
-- Settings -> Blocked accounts. The existing client read of user_blocks
-- (ids only) is unchanged; older apps keep working.
BEGIN;

-- ---------------------------------------------------------------------------
-- SECURITY DEFINER because user_profiles only lets a caller read their own
-- row; it returns nothing but the caller's own user_blocks rows. Identity
-- follows get_muted_users / search_users: when the blocked person has also
-- blocked the caller, or the blocked account is socially suspended,
-- username, display_name and avatar_url come back NULL (blocked_id and
-- created_at stay so the row can still be unblocked). Otherwise blocking
-- someone would let you keep reading the identity of a person who blocked
-- you.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_blocked_users_with_identity()
RETURNS TABLE (
  blocked_id uuid,
  username text,
  display_name text,
  avatar_url text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    b.blocked_id,
    CASE WHEN identity.visible THEN prof.username END,
    CASE WHEN identity.visible THEN prof.display_name END,
    CASE WHEN identity.visible THEN prof.avatar_url END,
    b.created_at
  FROM public.user_blocks AS b
  LEFT JOIN public.user_profiles AS prof ON prof.id = b.blocked_id
  CROSS JOIN LATERAL (
    SELECT
      NOT EXISTS (
        SELECT 1
          FROM public.user_blocks AS back
         WHERE back.blocker_id = b.blocked_id
           AND back.blocked_id = _caller
      )
      AND NOT public._is_user_socially_suspended(b.blocked_id) AS visible
  ) AS identity
  WHERE b.blocker_id = _caller
  ORDER BY b.created_at DESC, b.blocked_id;
END;
$function$;

COMMENT ON FUNCTION public.get_blocked_users_with_identity() IS
  'The caller''s own blocks, newest first, with the blocked person''s username, display name and avatar; identity is NULL when that person has also blocked the caller or is socially suspended.';

REVOKE ALL ON FUNCTION public.get_blocked_users_with_identity()
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_blocked_users_with_identity()
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
