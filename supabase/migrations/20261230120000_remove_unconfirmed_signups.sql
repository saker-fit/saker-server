-- Forward only. Removes sign-ups whose email was never confirmed, three days after
-- they were made. Such an account was never opened and holds nothing, but it
-- keeps the password of whoever typed the address first. Signing up again
-- after the removal starts a new account. This shortens how long such a password
-- can matter; the app and the website save the new password when an address is
-- confirmed, which ends it.
BEGIN;

-- Up to p_limit accounts per call; returns how many were removed. An account
-- is left alone when anything at all points to it beyond the empty rows every
-- sign-up gets, so a table added later can only make this remove less.
CREATE FUNCTION private.remove_unconfirmed_signups(p_limit integer DEFAULT 25)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET lock_timeout = '2s' AS $function$
DECLARE
  v_user uuid;
  v_ref record;
  v_holds boolean;
  v_removed integer := 0;
  v_started constant timestamptz := clock_timestamp();
BEGIN
  FOR v_user IN
    SELECT u.id FROM auth.users AS u
     WHERE u.email_confirmed_at IS NULL AND u.phone_confirmed_at IS NULL AND u.last_sign_in_at IS NULL
       AND u.created_at < now() - interval '3 days'
       -- A sign-up that was sent a confirmation email, none of them recent: a
       -- code works for an hour. Accounts of people on other servers, invited
       -- people and accounts an operator adds never match.
       AND u.confirmation_sent_at < now() - interval '2 hours'
       AND coalesce(u.recovery_sent_at, '-infinity') < now() - interval '2 hours'
       AND u.invited_at IS NULL AND NOT u.is_anonymous AND NOT u.is_sso_user
       AND u.deleted_at IS NULL AND u.banned_until IS NULL
       AND EXISTS (SELECT 1 FROM auth.identities AS i WHERE i.user_id = u.id AND i.provider = 'email')
       AND NOT EXISTS (SELECT 1 FROM auth.identities AS i WHERE i.user_id = u.id AND i.provider <> 'email')
       AND NOT EXISTS (SELECT 1 FROM auth.sessions AS s WHERE s.user_id = u.id)
       -- A self-hosted server's invite code was used up by this account.
       AND NOT (to_regclass('saker_community.invites') IS NOT NULL AND coalesce(u.raw_user_meta_data, '{}') ? 'invite_code')
     ORDER BY random()
     LIMIT least(greatest(coalesce(p_limit, 0), 0), 1000)
     FOR UPDATE SKIP LOCKED
  LOOP
    -- Short, because removing an account holds locks that saving a workout waits for.
    -- The rest waits for the next run.
    EXIT WHEN clock_timestamp() > v_started + interval '1 second';
    BEGIN
      v_holds := false;
      FOR v_ref IN
        SELECT c.conrelid::regclass AS tbl, a.attname AS col
          FROM pg_catalog.pg_constraint AS c
          JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
         WHERE c.contype = 'f'
           AND c.confrelid IN ('auth.users'::regclass, 'public.profiles'::regclass, 'public.user_profiles'::regclass)
           AND c.conrelid NOT IN ('auth.identities'::regclass, 'auth.one_time_tokens'::regclass,
             'public.profiles'::regclass, 'public.user_profiles'::regclass, 'public.user_settings'::regclass,
             'public.user_privacy_settings'::regclass, 'public.user_legal_acceptances'::regclass)
      LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = $1)', v_ref.tbl, v_ref.col) INTO v_holds USING v_user;
        EXIT WHEN v_holds;
      END LOOP;
      IF NOT v_holds THEN
        DELETE FROM auth.users AS u WHERE u.id = v_user;
        v_removed := v_removed + 1;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'remove_unconfirmed_signups: one account was left (%)', sqlstate;
    END;
  END LOOP;
  RETURN v_removed;
END; $function$;

REVOKE ALL ON FUNCTION private.remove_unconfirmed_signups(integer) FROM PUBLIC, anon, authenticated, service_role;

SELECT cron.schedule('saker-unconfirmed-signups', '*/10 * * * *', $job$SELECT private.remove_unconfirmed_signups()$job$);

COMMIT;
