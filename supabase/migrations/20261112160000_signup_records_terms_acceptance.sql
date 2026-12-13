-- Record the sign-up Terms acceptance on the server, at account creation.
--
-- The app's sign-up form says "By creating an account you confirm you're 13
-- or older and agree to the Terms of Service and Privacy Policy" and sends
-- signUp data {terms_document: 'terms_privacy_age13', terms_version: <ver>}.
-- public.create_user_profile_on_signup() (AFTER INSERT ON auth.users) now
-- inserts one public.user_legal_acceptances row with server time when that
-- metadata is present and well-formed. The new step sits in its own exception
-- block, so a malformed value or any failure there never fails a sign-up.
-- Every other line of the function is the live production text (prosrc MD5
-- 21488ffe57cd30ced3bd11d978c91b13, 2,346 characters, read 2026-11-12, equal
-- to 20260823184012_production_baseline_through_v125.sql). CREATE OR REPLACE
-- keeps the owner (postgres), SECURITY DEFINER, search_path '' and the ACL.
--
-- The table becomes server-written only: the client insert policy and the
-- column-level INSERT grant from 20261112150000 are removed; owners keep
-- SELECT of their own rows. Accounts created before this build, or through
-- the website, have no row.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.create_user_profile_on_signup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  safe_display_name text := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), '')
    ),
    80
  );
  requested_username text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  safe_username text := case
    when requested_username ~ '^[a-z0-9_]{3,24}$' then requested_username
    else null
  end;
begin
  insert into public.profiles (id, display_name, created_at)
  values (new.id, safe_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name
  where nullif(btrim(public.profiles.display_name), '') is null
    and excluded.display_name is not null;

  if safe_username is not null and exists (
    select 1
    from public.user_profiles profile
    where lower(profile.username) = safe_username
      and profile.id <> new.id
  ) then
    raise exception 'that username is already taken.' using errcode = '23505';
  end if;

  begin
    insert into public.user_profiles (id, display_name, username)
    values (new.id, safe_display_name, safe_username)
    on conflict (id) do update
      set
        display_name = case
          when nullif(btrim(public.user_profiles.display_name), '') is null
            then excluded.display_name
          else public.user_profiles.display_name
        end,
        username = case
          when nullif(btrim(public.user_profiles.username), '') is null
            then excluded.username
          else public.user_profiles.username
        end,
        updated_at = now()
    where (
        nullif(btrim(public.user_profiles.display_name), '') is null
        and excluded.display_name is not null
      )
      or (
        nullif(btrim(public.user_profiles.username), '') is null
        and excluded.username is not null
      );
  exception
    when unique_violation then
      if safe_username is not null then
        raise exception 'that username is already taken.' using errcode = '23505';
      end if;

      raise;
  end;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  -- Terms of Service + Privacy Policy + 13-or-older statement from the app's
  -- sign-up form (signUp data: terms_document, terms_version). Recorded with
  -- server time. Its own exception block: it can never fail a sign-up.
  begin
    if new.raw_user_meta_data ->> 'terms_document' = 'terms_privacy_age13'
      and (new.raw_user_meta_data ->> 'terms_version') ~ '^[A-Za-z0-9._-]{1,32}$'
    then
      insert into public.user_legal_acceptances (user_id, document, version)
      values (
        new.id,
        'terms_privacy_age13',
        new.raw_user_meta_data ->> 'terms_version'
      )
      on conflict (user_id, document, version) do nothing;
    end if;
  exception
    when others then
      raise warning 'create_user_profile_on_signup: terms acceptance not recorded (%)', sqlstate;
  end;

  return new;
end;
$function$;

DROP POLICY IF EXISTS user_legal_acceptances_insert_own
  ON public.user_legal_acceptances;
REVOKE INSERT (document, version) ON TABLE public.user_legal_acceptances
  FROM authenticated;
REVOKE INSERT ON TABLE public.user_legal_acceptances FROM authenticated;

COMMENT ON TABLE public.user_legal_acceptances IS
  'Append-only record of each account accepting a legal document version '
  '(terms_privacy_age13 = Terms of Service + Privacy Policy + 13 or older). '
  'Written only by create_user_profile_on_signup from sign-up metadata, with '
  'server time; owners may read their own rows.';

COMMIT;

NOTIFY pgrst, 'reload schema';
