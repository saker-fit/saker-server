-- Wave 2, package A, item A (audit P1-S1): the visibility helpers stop being
-- an oracle.
--
-- public._can_see_user(_caller, _target) and
-- public._can_see_section(_caller, _target, _section) are SECURITY DEFINER,
-- granted to authenticated, and trusted the _caller they were given. Any
-- signed-in user could ask whether two other people blocked each other, or
-- whether X follows private account Y.
--
-- Every call site at 20261114120000 passes the current subject (auth.uid()):
--   * RLS: routines_shared_select, uep_select and user_posts_select pass
--     auth.uid() directly.
--   * 24 SECURITY DEFINER functions (feeds, post detail, profile, stats,
--     shared routines, passport, search, report, leaderboards, Arena friend
--     and player search, progression sharing) pass a variable assigned from
--     auth.uid() (or `select auth.uid()` in the Arena CTEs).
--   * The storage read helpers _can_read_post_images_object and
--     _can_read_private_post_passport_media_path pass p_caller_id only after
--     refusing any p_caller_id other than auth.uid().
--   * No trigger, cron job, service-role path or saker_semantic function
--     calls either helper. saker_semantic has no EXECUTE on them.
-- So no internal caller asks on behalf of a different user today.
--
-- Change:
--   * The unchecked logic moves, unchanged, to private._can_see_user and
--     private._can_see_section (SECURITY DEFINER, search_path '', EXECUTE for
--     service_role only; the private schema is not exposed to clients).
--     Server code that must ask on behalf of someone other than the
--     requesting user (a future fan-out, for example) calls these.
--   * public._can_see_user / public._can_see_section become thin checked
--     wrappers with the same names, arguments, return type, owner and ACL:
--     in a request that carries an end-user identity (auth.uid() set, or a
--     JWT role of anon or authenticated) a _caller other than auth.uid()
--     returns false. Requests without an end-user identity (service role,
--     pg_cron jobs with no JWT, the postgres owner) keep today's answers.
--   * private.saker_caller_is_end_user() is the shared predicate; is_admin
--     uses it too (20261114130500).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.saker_caller_is_end_user()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
      OR coalesce(auth.role(), '') IN ('anon', 'authenticated');
$$;

COMMENT ON FUNCTION private.saker_caller_is_end_user() IS
  'True when the current request carries an end-user identity (auth.uid() set, or a JWT role of anon or authenticated). False for service role, pg_cron jobs without a JWT and direct owner sessions.';

REVOKE ALL ON FUNCTION private.saker_caller_is_end_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.saker_caller_is_end_user() TO service_role;

-- Unchecked logic, copied from the baseline definitions with qualified names.
CREATE OR REPLACE FUNCTION private._can_see_user(_caller uuid, _target uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _is_public BOOLEAN;
BEGIN
  IF _caller IS NULL OR _target IS NULL THEN
    RETURN false;
  END IF;

  IF _caller = _target THEN
    RETURN true;
  END IF;

  IF public._is_user_socially_suspended(_target) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = _target)
       OR (blocker_id = _target AND blocked_id = _caller)
  ) THEN
    RETURN false;
  END IF;

  SELECT is_public
    INTO _is_public
    FROM public.user_profiles
   WHERE id = _target;

  IF _is_public THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.user_follows
     WHERE follower_id = _caller
       AND following_id = _target
       AND status = 'accepted'
  );
END;
$$;

CREATE OR REPLACE FUNCTION private._can_see_section(
  _caller uuid,
  _target uuid,
  _section text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _setting TEXT;
BEGIN
  IF _caller = _target THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = _target)
       OR (blocker_id = _target AND blocked_id = _caller)
  ) THEN
    RETURN false;
  END IF;

  SELECT COALESCE(
    CASE
      WHEN _section = 'show_hardware' THEN show_hardware
      ELSE privacy_settings ->> _section
    END,
    'followers'
  )
    INTO _setting
    FROM public.user_profiles
   WHERE id = _target;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  CASE _setting
    WHEN 'public' THEN
      RETURN true;
    WHEN 'nobody' THEN
      RETURN false;
    WHEN 'private' THEN
      RETURN false;
    ELSE
      RETURN EXISTS (
        SELECT 1 FROM public.user_follows
         WHERE follower_id = _caller
           AND following_id = _target
           AND status = 'accepted'
      );
  END CASE;
END;
$$;

COMMENT ON FUNCTION private._can_see_user(uuid, uuid) IS
  'Unchecked profile visibility for server code that asks on behalf of a user other than the requester. Clients use public._can_see_user, which only answers for auth.uid().';
COMMENT ON FUNCTION private._can_see_section(uuid, uuid, text) IS
  'Unchecked section visibility for server code that asks on behalf of a user other than the requester. Clients use public._can_see_section, which only answers for auth.uid().';

REVOKE ALL ON FUNCTION private._can_see_user(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION private._can_see_section(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private._can_see_user(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION private._can_see_section(uuid, uuid, text) TO service_role;

-- Checked public wrappers. CREATE OR REPLACE keeps the OID (RLS policies and
-- SQL-standard bodies bind by OID), the owner and the existing ACL
-- (authenticated, service_role).
CREATE OR REPLACE FUNCTION public._can_see_user(_caller uuid, _target uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF private.saker_caller_is_end_user()
     AND _caller IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  RETURN private._can_see_user(_caller, _target);
END;
$$;

CREATE OR REPLACE FUNCTION public._can_see_section(
  _caller uuid,
  _target uuid,
  _section text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF private.saker_caller_is_end_user()
     AND _caller IS DISTINCT FROM auth.uid() THEN
    RETURN false;
  END IF;

  RETURN private._can_see_section(_caller, _target, _section);
END;
$$;

COMMENT ON FUNCTION public._can_see_user(uuid, uuid) IS
  'Profile visibility for the requesting user. In a request with an end-user identity, a _caller other than auth.uid() gets false. Server code asking for someone else calls private._can_see_user.';
COMMENT ON FUNCTION public._can_see_section(uuid, uuid, text) IS
  'Section visibility for the requesting user. In a request with an end-user identity, a _caller other than auth.uid() gets false. Server code asking for someone else calls private._can_see_section.';

REVOKE ALL ON FUNCTION public._can_see_user(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._can_see_section(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._can_see_user(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._can_see_section(uuid, uuid, text) TO authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
