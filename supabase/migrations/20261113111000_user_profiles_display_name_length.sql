-- Display names: at most 40 characters (build 51).
--
-- The app now trims display names, collapses whitespace runs to one space,
-- keeps them on one line and caps them at 40 Unicode code points (the unit
-- char_length counts). This adds the matching rule on the server:
--   check (display_name is null or char_length(display_name) <= 40)
-- on public.user_profiles, named user_profiles_display_name_length_chk so
-- newer app builds can map a violation to product copy. Older builds show
-- their generic "Couldn't update your profile right now." for it.
--
-- Production had no longer names when this was written (2026-11-13, read-only
-- check: over_40 = 0, longest = 10). The constraint is added NOT VALID and
-- then validated, so the table is only briefly locked.
--
-- public.create_user_profile_on_signup() (AFTER INSERT ON auth.users) is
-- re-created from its latest definition
-- (20261112160000_signup_records_terms_acceptance.sql) with one change:
-- sign-up metadata names are cut with left(..., 40) instead of
-- left(..., 80), so a long sign-up name is truncated instead of failing the
-- sign-up on the new check. CREATE OR REPLACE keeps the owner (postgres),
-- SECURITY DEFINER, search_path '' and the ACL (EXECUTE revoked from PUBLIC,
-- granted to service_role only).
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_display_name_length_chk;
ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_display_name_length_chk
  CHECK (display_name IS NULL OR char_length(display_name) <= 40)
  NOT VALID;
ALTER TABLE public.user_profiles
  VALIDATE CONSTRAINT user_profiles_display_name_length_chk;

COMMENT ON CONSTRAINT user_profiles_display_name_length_chk
  ON public.user_profiles IS
  'Display names are at most 40 characters (char_length). The app trims and '
  'collapses whitespace before saving.';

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
    40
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


COMMIT;

NOTIFY pgrst, 'reload schema';
