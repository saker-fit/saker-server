-- Wave 2, package A, item G: small grants and checks.
--
-- 1. is_admin(uid) (latest: baseline) answers a request with an end-user
--    identity (signed-in or anonymous) only about its own id: any other uid
--    gets false. Service role and jobs without a JWT keep today's answers.
--    Every RLS policy calls is_admin(auth.uid()) and no function calls it,
--    so policies are unaffected; the website's /ops pages pass the signed-in
--    user's own id. search_path is now '' (it was 'public').
-- 2. TRUNCATE is revoked from authenticated and anon on every table in
--    public (catalog-driven), and the postgres role's default privileges no
--    longer grant it on future public tables.
-- 3. anon loses SELECT on the Arena tables arena_event_results,
--    arena_event_waves, arena_events and arena_worlds (each guarded with
--    to_regclass).
-- 4. Minimum age (audit P2-A5): user_profiles.date_of_birth may not make the
--    person younger than 13, on insert and whenever the value changes
--    (23514, constraint name user_profiles_minimum_age). The check is lenient
--    by the time zones: it accepts the date when the person is 13 anywhere on
--    Earth (the calendar date at UTC+14). NULL stays allowed, and unrelated
--    updates of existing rows (including an upsert that re-sends the stored
--    value) are never refused. Production had no profile under 13 (read-only
--    check, 2026-11-14).
-- 5. public.is_username_available(text) (audit P2-A6) returns only a
--    boolean: false for a name that does not match ^[a-z0-9_]{3,24}$ after
--    trim + lowercase (the app's normalisation in
--    SocialService.isUsernameAvailable) or that another account holds (case-
--    insensitively); true otherwise, so the caller's own current username
--    reads as available when it is entered again. EXECUTE for
--    authenticated only. The app's former table query could see only the
--    caller's own row, so it always answered "available".
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. is_admin ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin(uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN private.saker_caller_is_end_user()
         AND uid IS DISTINCT FROM auth.uid() THEN false
    ELSE EXISTS (
      SELECT 1
        FROM public.user_roles ur
       WHERE ur.user_id = uid
         AND ur.role = 'admin'
    )
  END;
$$;

COMMENT ON FUNCTION public.is_admin(uuid) IS
  'True when uid holds the admin role. A request with an end-user identity gets an answer only about its own auth.uid(); other ids return false.';

-- 2. TRUNCATE ----------------------------------------------------------------
DO $revoke_truncate$
DECLARE
  _table record;
BEGIN
  FOR _table IN
    SELECT c.oid::regclass AS name
      FROM pg_catalog.pg_class c
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format(
      'REVOKE TRUNCATE ON TABLE %s FROM authenticated, anon',
      _table.name
    );
  END LOOP;
END
$revoke_truncate$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE ON TABLES FROM authenticated, anon;

-- 3. Arena anon reads ----------------------------------------------------------
DO $arena_anon$
DECLARE
  _name text;
BEGIN
  FOREACH _name IN ARRAY ARRAY[
    'public.arena_event_results',
    'public.arena_event_waves',
    'public.arena_events',
    'public.arena_worlds'
  ]
  LOOP
    IF to_regclass(_name) IS NOT NULL THEN
      EXECUTE format('REVOKE SELECT ON TABLE %s FROM anon', _name);
    END IF;
  END LOOP;
END
$arena_anon$;

-- 4. Minimum age ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.saker_enforce_minimum_age()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _stored date;
BEGIN
  IF NEW.date_of_birth IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.date_of_birth IS NOT DISTINCT FROM OLD.date_of_birth THEN
    RETURN NEW;
  END IF;

  -- An upsert of an existing row fires this as an INSERT: an unchanged
  -- stored value is not re-checked.
  IF TG_OP = 'INSERT' THEN
    SELECT p.date_of_birth INTO _stored
      FROM public.user_profiles p
     WHERE p.id = NEW.id;
    IF FOUND AND NEW.date_of_birth IS NOT DISTINCT FROM _stored THEN
      RETURN NEW;
    END IF;
  END IF;

  -- The latest calendar date anywhere on Earth is the one at UTC+14.
  IF (NEW.date_of_birth + interval '13 years')::date
       > ((now() AT TIME ZONE 'UTC') + interval '14 hours')::date THEN
    RAISE EXCEPTION 'You must be at least 13 years old to use Saker.'
      USING ERRCODE = '23514',
            CONSTRAINT = 'user_profiles_minimum_age';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.saker_enforce_minimum_age() FROM PUBLIC;

DROP TRIGGER IF EXISTS saker_enforce_minimum_age ON public.user_profiles;
CREATE TRIGGER saker_enforce_minimum_age
  BEFORE INSERT OR UPDATE OF date_of_birth ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION private.saker_enforce_minimum_age();

-- 5. Username availability -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_username_available(p_username text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _normalized text := lower(
    regexp_replace(coalesce(p_username, ''), '^\s+|\s+$', '', 'g')
  );
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN false;
  END IF;

  IF _normalized !~ '^[a-z0-9_]{3,24}$' THEN
    RETURN false;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1
      FROM public.user_profiles p
     WHERE lower(p.username) = _normalized
       AND p.id IS DISTINCT FROM auth.uid()
  );
END;
$$;

COMMENT ON FUNCTION public.is_username_available(text) IS
  'Whether a username (trimmed, lowercased, ^[a-z0-9_]{3,24}$) is free. Answers only true or false.';

REVOKE ALL ON FUNCTION public.is_username_available(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_username_available(text) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
