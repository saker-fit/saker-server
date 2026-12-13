-- Neutralize website-only migrations that describe weaker rules than production.
--
-- The app repository (sakerpro-android/supabase/migrations) is the only source
-- of truth for the shared Saker database. The files in this folder were applied
-- by hand long ago and three of them grant more than production allows today.
-- They are kept unchanged (history is never rewritten); this migration runs
-- after them so that a replay of this folder (supabase db reset / db push into a
-- new environment) ends in the production-correct state instead:
--
--   202605200001_account_privacy_settings.sql   public bucket profile-avatars,
--                                               readable by anyone
--   202603040001_admin_share_schema_diff.sql    anon may execute
--                                               resolve_event_share_token
--   202603050001_official_event_badges.sql      official_events readable with
--                                               using (true); is_admin(uid)
--                                               answers for any uid
--
-- Every statement is idempotent and a no-op against production (checked
-- read-only on 2026-12-05). Do not push this folder to production; see
-- supabase/README.md.

begin;

-- 1. Avatars live in the private post-images bucket. Remove the public bucket's
--    policies and make the bucket private if it exists.
drop policy if exists profile_avatars_select_public on storage.objects;
drop policy if exists profile_avatars_insert_own on storage.objects;
drop policy if exists profile_avatars_update_own on storage.objects;
drop policy if exists profile_avatars_delete_own on storage.objects;
update storage.buckets set public = false where id = 'profile-avatars';

-- 2. The share-token resolver needs a signed-in caller.
do $$
begin
  if to_regprocedure('public.resolve_event_share_token(text)') is not null then
    revoke all on function public.resolve_event_share_token(text) from public;
    revoke all on function public.resolve_event_share_token(text) from anon;
    grant execute on function public.resolve_event_share_token(text) to authenticated, service_role;
  end if;
end;
$$;

-- 3. An end user may only ask whether they themselves are an admin.
do $$
begin
  if to_regprocedure('private.saker_caller_is_end_user()') is not null then
    execute $f$
      create or replace function public.is_admin(uid uuid)
      returns boolean
      language sql
      stable security definer
      set search_path to ''
      as $body$
        select case
          when private.saker_caller_is_end_user()
               and uid is distinct from auth.uid() then false
          else exists (
            select 1
              from public.user_roles ur
             where ur.user_id = uid
               and ur.role = 'admin'
          )
        end;
      $body$
    $f$;
  else
    -- Environment without the app's private helpers: same rule, using the
    -- request role directly.
    execute $f$
      create or replace function public.is_admin(uid uuid)
      returns boolean
      language sql
      stable security definer
      set search_path to ''
      as $body$
        select case
          when coalesce(auth.role(), '') in ('anon', 'authenticated')
               and uid is distinct from auth.uid() then false
          else exists (
            select 1
              from public.user_roles ur
             where ur.user_id = uid
               and ur.role = 'admin'
          )
        end;
      $body$
    $f$;
  end if;
  revoke all on function public.is_admin(uuid) from public;
  revoke all on function public.is_admin(uuid) from anon;
  grant execute on function public.is_admin(uuid) to authenticated, service_role;
end;
$$;

-- 4. Signed-in people read published official events only (production policy
--    official_events_select); admins manage them through the *_admin policies.
do $$
begin
  if to_regclass('public.official_events') is null then
    return;
  end if;
  drop policy if exists official_events_select_authenticated on public.official_events;
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'official_events' and column_name = 'is_published'
  ) then
    if not exists (
      select 1 from pg_policies
       where schemaname = 'public' and tablename = 'official_events' and policyname = 'official_events_select'
    ) then
      create policy official_events_select
        on public.official_events
        for select
        to authenticated
        using (coalesce(is_published, false));
    end if;
  else
    -- No publish flag in this environment: only admins may read.
    create policy official_events_select_authenticated
      on public.official_events
      for select
      to authenticated
      using (public.is_admin((select auth.uid())));
  end if;
end;
$$;

commit;
