begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'profile-avatars',
  'profile-avatars',
  true,
  4194304,
  array['image/png', 'image/jpeg', 'image/webp']::text[]
)
on conflict (id) do update
set
  name = excluded.name,
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists profile_avatars_select_public on storage.objects;
create policy profile_avatars_select_public
  on storage.objects
  for select
  to public
  using (bucket_id = 'profile-avatars');

drop policy if exists profile_avatars_insert_own on storage.objects;
create policy profile_avatars_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists profile_avatars_update_own on storage.objects;
create policy profile_avatars_update_own
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists profile_avatars_delete_own on storage.objects;
create policy profile_avatars_delete_own
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create or replace function public.list_blocked_users(
  lim integer default 20,
  cursor_ts timestamptz default null
)
returns table (
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  is_public boolean,
  blocked_at timestamptz
)
language plpgsql
stable
security definer
set search_path = 'public'
as $$
declare
  _caller uuid := auth.uid();
  _safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if _caller is null then
    raise exception 'Not authenticated';
  end if;

  return query
    select
      profile.id as user_id,
      profile.username,
      profile.display_name,
      profile.avatar_url,
      profile.is_public,
      blocks.created_at as blocked_at
    from public.user_blocks blocks
    join public.user_profiles profile
      on profile.id = blocks.blocked_id
    where blocks.blocker_id = _caller
      and (cursor_ts is null or blocks.created_at < cursor_ts)
    order by blocks.created_at desc
    limit _safe_lim;
end;
$$;

revoke all on function public.list_blocked_users(integer, timestamptz) from public, anon;
grant execute on function public.list_blocked_users(integer, timestamptz) to authenticated;
grant execute on function public.list_blocked_users(integer, timestamptz) to service_role;

commit;
