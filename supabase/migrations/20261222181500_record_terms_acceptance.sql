-- Record the Terms acceptance of someone who signs up with Apple.
--
-- The email sign-up form sends the accepted version with the sign-up request
-- and create_user_profile_on_signup() records it (20261112160000). A sign-in
-- with an Apple identity token has no such request, so the app calls this
-- right after signing in. The statement is shown above the Apple button.
--
-- The table stays server-written: the caller supplies only the version text,
-- the account comes from auth.uid() and the time from the server. Calling it
-- again for the same version changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.record_terms_acceptance(p_version text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  caller constant uuid := auth.uid();
begin
  if caller is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_version is null or p_version !~ '^[A-Za-z0-9._-]{1,32}$' then
    raise exception 'Invalid version' using errcode = '22023';
  end if;
  -- One account can add only a handful of rows, whatever it sends.
  if (
    select count(*)
    from public.user_legal_acceptances
    where user_id = caller
  ) >= 50 then
    return;
  end if;
  insert into public.user_legal_acceptances (user_id, document, version)
  values (caller, 'terms_privacy_age13', p_version)
  on conflict (user_id, document, version) do nothing;
end;
$function$;

REVOKE ALL ON FUNCTION public.record_terms_acceptance(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_terms_acceptance(text) TO authenticated;

COMMENT ON FUNCTION public.record_terms_acceptance(text) IS
  'Records, with server time, that the signed-in account accepted this '
  'version of the Terms, Privacy Policy and 13-or-older statement. Called by '
  'the app after Sign in with Apple.';

COMMIT;

NOTIFY pgrst, 'reload schema';
