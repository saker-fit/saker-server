create table if not exists public.user_privacy_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  activity_visibility text not null default 'private',
  arena_presence_visible boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_privacy_settings_activity_visibility_check
    check (activity_visibility in ('private', 'friends', 'public'))
);

create schema if not exists private;

create or replace function private.set_user_privacy_settings_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists user_privacy_settings_set_updated_at
  on public.user_privacy_settings;

create trigger user_privacy_settings_set_updated_at
before update on public.user_privacy_settings
for each row execute function private.set_user_privacy_settings_updated_at();

alter table public.user_privacy_settings enable row level security;

revoke all on table public.user_privacy_settings from anon;
grant select, insert, update on table public.user_privacy_settings to authenticated;
grant all on table public.user_privacy_settings to service_role;

drop policy if exists user_privacy_settings_select_own
  on public.user_privacy_settings;

create policy user_privacy_settings_select_own
  on public.user_privacy_settings
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_privacy_settings_insert_own
  on public.user_privacy_settings;

create policy user_privacy_settings_insert_own
  on public.user_privacy_settings
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists user_privacy_settings_update_own
  on public.user_privacy_settings;

create policy user_privacy_settings_update_own
  on public.user_privacy_settings
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
