begin;

-- Repair schema drift between the mobile-era user_settings table and the
-- app.saker.fit web settings surface. Keep existing settings columns intact.

alter table public.user_settings
  add column if not exists id uuid,
  add column if not exists user_id uuid,
  add column if not exists unit_system text not null default 'imperial',
  add column if not exists weight_unit text not null default 'lbs',
  add column if not exists distance_unit text not null default 'mi',
  add column if not exists height_unit text not null default 'ft_in',
  add column if not exists temperature_unit text not null default 'F',
  add column if not exists date_format text not null default 'YYYY-MM-DD',
  add column if not exists theme text not null default 'system',
  add column if not exists notifications_enabled boolean not null default true;

update public.user_settings
set
  user_id = coalesce(user_id, id),
  id = coalesce(id, user_id),
  unit_system = coalesce(unit_system, 'imperial'),
  weight_unit = coalesce(weight_unit, 'lbs'),
  distance_unit = coalesce(distance_unit, 'mi'),
  height_unit = coalesce(height_unit, 'ft_in'),
  temperature_unit = coalesce(temperature_unit, 'F'),
  date_format = coalesce(date_format, 'YYYY-MM-DD'),
  theme = coalesce(theme, 'system'),
  notifications_enabled = coalesce(notifications_enabled, true);

alter table public.user_settings
  alter column id set default auth.uid(),
  alter column user_id set default auth.uid(),
  alter column unit_system set default 'imperial',
  alter column weight_unit set default 'lbs',
  alter column distance_unit set default 'mi',
  alter column height_unit set default 'ft_in',
  alter column temperature_unit set default 'F',
  alter column date_format set default 'YYYY-MM-DD',
  alter column theme set default 'system',
  alter column notifications_enabled set default true;

alter table public.user_settings
  alter column unit_system set not null,
  alter column weight_unit set not null,
  alter column distance_unit set not null,
  alter column height_unit set not null,
  alter column temperature_unit set not null,
  alter column date_format set not null,
  alter column theme set not null,
  alter column notifications_enabled set not null;

do $$
begin
  if not exists (
    select 1
    from public.user_settings
    where id is null or user_id is null
  ) then
    alter table public.user_settings alter column id set not null;
    alter table public.user_settings alter column user_id set not null;
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_id_user_id_match'
  ) then
    alter table public.user_settings
      add constraint user_settings_id_user_id_match
      check (id = user_id);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_unit_system_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_unit_system_check
      check (unit_system in ('metric', 'imperial'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_weight_unit_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_weight_unit_check
      check (weight_unit in ('kg', 'lbs'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_distance_unit_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_distance_unit_check
      check (distance_unit in ('km', 'mi'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_height_unit_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_height_unit_check
      check (height_unit in ('cm', 'ft_in'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_temperature_unit_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_temperature_unit_check
      check (temperature_unit in ('C', 'F'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_date_format_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_date_format_check
      check (date_format in ('YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_theme_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_theme_check
      check (theme in ('light', 'dark', 'system'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_user_id_key'
  ) then
    alter table public.user_settings
      add constraint user_settings_user_id_key unique (user_id);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_user_id_auth_fkey'
  ) then
    alter table public.user_settings
      add constraint user_settings_user_id_auth_fkey
      foreign key (user_id) references auth.users(id) on delete cascade
      not valid;
  end if;
end $$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = 'public'
as $$
begin
  insert into public.profiles (id, created_at)
  values (new.id, now())
  on conflict (id) do nothing;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  return new;
end;
$$;

alter table public.user_settings enable row level security;

revoke all on table public.user_settings from public, anon, authenticated;
grant select, insert, update on table public.user_settings to authenticated;
grant all on table public.user_settings to service_role;

drop policy if exists "Users can insert own settings" on public.user_settings;
drop policy if exists "Users can update own settings" on public.user_settings;
drop policy if exists "Users can view own settings" on public.user_settings;
drop policy if exists settings_crud_own on public.user_settings;
drop policy if exists user_settings_select_own on public.user_settings;
drop policy if exists user_settings_insert_own on public.user_settings;
drop policy if exists user_settings_update_own on public.user_settings;

create policy user_settings_select_own
  on public.user_settings
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy user_settings_insert_own
  on public.user_settings
  for insert
  to authenticated
  with check (
    (select auth.uid()) = user_id
    and id = user_id
  );

create policy user_settings_update_own
  on public.user_settings
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and id = user_id
  );

commit;
