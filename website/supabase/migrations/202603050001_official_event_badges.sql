-- Official event badge support: deterministic badge metadata, admin helper, RLS, and storage bucket.
-- Additive only and idempotent.

alter table public.official_events
  add column if not exists badge_hash text;

alter table public.official_events
  add column if not exists badge_style_version integer not null default 1;

alter table public.official_events
  add column if not exists badge_config jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'official_events_badge_style_version_check'
      and conrelid = 'public.official_events'::regclass
  ) and not exists (
    select 1
    from public.official_events
    where badge_style_version is not null
      and (badge_style_version < 1 or badge_style_version > 99)
  ) then
    alter table public.official_events
      add constraint official_events_badge_style_version_check
      check (badge_style_version between 1 and 99);
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'official_events_badge_hash_length_check'
      and conrelid = 'public.official_events'::regclass
  ) and not exists (
    select 1
    from public.official_events
    where badge_hash is not null
      and (char_length(badge_hash) < 32 or char_length(badge_hash) > 128)
  ) then
    alter table public.official_events
      add constraint official_events_badge_hash_length_check
      check (badge_hash is null or char_length(badge_hash) between 32 and 128);
  end if;
end
$$;

create index if not exists official_events_badge_hash_idx
  on public.official_events (badge_hash);

create index if not exists official_events_badge_style_version_idx
  on public.official_events (badge_style_version);

do $$
begin
  if exists (
    select 1
    from pg_attribute
    where attrelid = 'public.official_events'::regclass
      and attname = 'sport_key'
      and not attisdropped
  ) then
    create index if not exists official_events_sport_key_idx
      on public.official_events (sport_key);
  end if;

  if exists (
    select 1
    from pg_attribute
    where attrelid = 'public.official_events'::regclass
      and attname = 'parent_event_id'
      and not attisdropped
  ) then
    create index if not exists official_events_parent_event_id_idx
      on public.official_events (parent_event_id);
  end if;

  if exists (
    select 1
    from pg_attribute
    where attrelid = 'public.official_events'::regclass
      and attname = 'date'
      and not attisdropped
  ) then
    create index if not exists official_events_date_idx
      on public.official_events (date);
  end if;
end
$$;

do $$
begin
  if to_regclass('public.user_roles') is null then
    create table public.user_roles (
      user_id uuid primary key references auth.users(id) on delete cascade,
      role text not null,
      created_at timestamptz not null default now()
    );
  end if;
end
$$;

alter table public.user_roles
  add column if not exists user_id uuid;

alter table public.user_roles
  add column if not exists role text;

alter table public.user_roles
  add column if not exists created_at timestamptz not null default now();

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'user_roles_user_id_fk'
      and conrelid = 'public.user_roles'::regclass
  ) then
    alter table public.user_roles
      add constraint user_roles_user_id_fk
      foreign key (user_id) references auth.users(id) on delete cascade;
  end if;
exception
  when duplicate_object then
    null;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'user_roles_role_check'
      and conrelid = 'public.user_roles'::regclass
  ) and not exists (
    select 1
    from public.user_roles
    where role is not null
      and role not in ('admin', 'moderator')
  ) then
    alter table public.user_roles
      add constraint user_roles_role_check
      check (role in ('admin', 'moderator'));
  end if;
end
$$;

create unique index if not exists user_roles_user_role_uidx
  on public.user_roles (user_id, role);

create or replace function public.is_admin(uid uuid)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = uid
      and ur.role = 'admin'
  );
$$;

revoke all on function public.is_admin(uuid) from public;
grant execute on function public.is_admin(uuid) to authenticated;
grant execute on function public.is_admin(uuid) to service_role;

alter table public.official_events enable row level security;
alter table public.user_roles enable row level security;

revoke all on table public.official_events from anon;
revoke all on table public.user_roles from anon;

grant select, insert, update, delete on table public.official_events to authenticated;
grant select on table public.user_roles to authenticated;
grant all on table public.official_events to service_role;
grant all on table public.user_roles to service_role;

do $$
begin
  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'official_events'
      and policyname = 'official_events_select_authenticated'
  ) then
    create policy official_events_select_authenticated
      on public.official_events
      for select
      to authenticated
      using (true);
  end if;

  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'official_events'
      and policyname = 'official_events_insert_admin'
  ) then
    create policy official_events_insert_admin
      on public.official_events
      for insert
      to authenticated
      with check (public.is_admin(auth.uid()));
  end if;

  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'official_events'
      and policyname = 'official_events_update_admin'
  ) then
    create policy official_events_update_admin
      on public.official_events
      for update
      to authenticated
      using (public.is_admin(auth.uid()))
      with check (public.is_admin(auth.uid()));
  end if;

  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'official_events'
      and policyname = 'official_events_delete_admin'
  ) then
    create policy official_events_delete_admin
      on public.official_events
      for delete
      to authenticated
      using (public.is_admin(auth.uid()));
  end if;

  if not exists (
    select 1
    from pg_policies
    where schemaname = 'public'
      and tablename = 'user_roles'
      and policyname = 'user_roles_select_self'
  ) then
    create policy user_roles_select_self
      on public.user_roles
      for select
      to authenticated
      using (user_id = auth.uid());
  end if;
end
$$;

insert into storage.buckets (id, name, public, allowed_mime_types)
values ('event-badges', 'event-badges', true, array['image/svg+xml']::text[])
on conflict (id) do update
set
  name = excluded.name,
  public = true,
  allowed_mime_types = case
    when storage.buckets.allowed_mime_types is null
      or coalesce(array_length(storage.buckets.allowed_mime_types, 1), 0) = 0
    then excluded.allowed_mime_types
    else storage.buckets.allowed_mime_types
  end;
