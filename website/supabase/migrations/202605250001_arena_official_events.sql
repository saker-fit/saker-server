-- Official Arena events for Saker ops.
-- Durable metadata/results only; live countdown/start/finish/ranking remains owned by arena-realtime.

create table if not exists public.arena_worlds (
  key text primary key,
  display_name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.arena_worlds (key, display_name) values
  ('city-loop', 'City Loop'),
  ('stadium-track', 'Stadium Track'),
  ('desert-loop', 'Desert Loop'),
  ('velodrome', 'Velodrome')
on conflict (key) do update
set
  display_name = excluded.display_name,
  is_active = true;

create table if not exists public.arena_events (
  id uuid primary key default gen_random_uuid(),
  is_official boolean not null default true,
  title text not null,
  description text,
  world_id text not null references public.arena_worlds(key),
  distance_meters integer not null,
  target_duration_seconds integer,
  scheduled_start_at timestamptz not null,
  registration_open_at timestamptz,
  visibility text not null default 'private',
  max_active_participants integer not null default 200,
  max_spectators integer not null default 1000,
  supported_roles text[] not null default array['runner', 'spectator']::text[],
  status text not null default 'draft',
  created_by_user_id uuid references auth.users(id) on delete set null,
  cancelled_at timestamptz,
  cancelled_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_event_waves (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  title text not null,
  scheduled_start_at timestamptz not null,
  distance_meters integer,
  capacity integer not null default 200,
  supported_roles text[] not null default array['runner', 'spectator']::text[],
  status text not null default 'scheduled',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_event_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  wave_id uuid references public.arena_event_waves(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null,
  status text not null default 'registered',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_event_results (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  wave_id uuid references public.arena_event_waves(id) on delete set null,
  entry_id uuid references public.arena_event_entries(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  role text not null,
  rank integer,
  elapsed_ms integer,
  distance_meters integer,
  status text not null default 'finished',
  source text not null default 'arena-realtime',
  recorded_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists arena_events_status_visibility_start_idx
  on public.arena_events (status, visibility, scheduled_start_at desc);
create index if not exists arena_events_world_start_idx
  on public.arena_events (world_id, scheduled_start_at desc);
create index if not exists arena_event_waves_event_start_idx
  on public.arena_event_waves (event_id, scheduled_start_at);
create unique index if not exists arena_event_entries_user_role_uidx
  on public.arena_event_entries (event_id, user_id, role);
create index if not exists arena_event_entries_user_idx
  on public.arena_event_entries (user_id, created_at desc);
create index if not exists arena_event_results_event_rank_idx
  on public.arena_event_results (event_id, rank);
create index if not exists arena_event_results_user_idx
  on public.arena_event_results (user_id, recorded_at desc);

create or replace function public.set_arena_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists arena_worlds_set_updated_at on public.arena_worlds;
create trigger arena_worlds_set_updated_at
before update on public.arena_worlds
for each row execute function public.set_arena_updated_at();

drop trigger if exists arena_events_set_updated_at on public.arena_events;
create trigger arena_events_set_updated_at
before update on public.arena_events
for each row execute function public.set_arena_updated_at();

drop trigger if exists arena_event_waves_set_updated_at on public.arena_event_waves;
create trigger arena_event_waves_set_updated_at
before update on public.arena_event_waves
for each row execute function public.set_arena_updated_at();

drop trigger if exists arena_event_entries_set_updated_at on public.arena_event_entries;
create trigger arena_event_entries_set_updated_at
before update on public.arena_event_entries
for each row execute function public.set_arena_updated_at();

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_official_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_official_check
      check (is_official is true);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_status_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_status_check
      check (status in ('draft', 'scheduled', 'registration_open', 'cancelled', 'closed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_visibility_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_visibility_check
      check (visibility in ('private', 'listed', 'public'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_distance_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_distance_check
      check (distance_meters between 100 and 1000000);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_duration_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_duration_check
      check (target_duration_seconds is null or target_duration_seconds between 60 and 604800);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_registration_before_start_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_registration_before_start_check
      check (registration_open_at is null or registration_open_at <= scheduled_start_at);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_capacity_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_capacity_check
      check (
        max_active_participants between 1 and 10000
        and max_spectators between 0 and 100000
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_events_supported_roles_check'
      and conrelid = 'public.arena_events'::regclass
  ) then
    alter table public.arena_events
      add constraint arena_events_supported_roles_check
      check (
        array_length(supported_roles, 1) >= 1
        and supported_roles <@ array['runner', 'rider', 'spectator']::text[]
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_waves_status_check'
      and conrelid = 'public.arena_event_waves'::regclass
  ) then
    alter table public.arena_event_waves
      add constraint arena_event_waves_status_check
      check (status in ('draft', 'scheduled', 'cancelled', 'closed'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_waves_distance_check'
      and conrelid = 'public.arena_event_waves'::regclass
  ) then
    alter table public.arena_event_waves
      add constraint arena_event_waves_distance_check
      check (distance_meters is null or distance_meters between 100 and 1000000);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_waves_capacity_check'
      and conrelid = 'public.arena_event_waves'::regclass
  ) then
    alter table public.arena_event_waves
      add constraint arena_event_waves_capacity_check
      check (capacity between 1 and 10000);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_waves_supported_roles_check'
      and conrelid = 'public.arena_event_waves'::regclass
  ) then
    alter table public.arena_event_waves
      add constraint arena_event_waves_supported_roles_check
      check (
        array_length(supported_roles, 1) >= 1
        and supported_roles <@ array['runner', 'rider', 'spectator']::text[]
      );
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_entries_role_check'
      and conrelid = 'public.arena_event_entries'::regclass
  ) then
    alter table public.arena_event_entries
      add constraint arena_event_entries_role_check
      check (role in ('runner', 'rider', 'spectator'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_entries_status_check'
      and conrelid = 'public.arena_event_entries'::regclass
  ) then
    alter table public.arena_event_entries
      add constraint arena_event_entries_status_check
      check (status in ('registered', 'checked_in', 'started', 'finished', 'cancelled', 'disqualified'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'arena_event_results_values_check'
      and conrelid = 'public.arena_event_results'::regclass
  ) then
    alter table public.arena_event_results
      add constraint arena_event_results_values_check
      check (
        status in ('finished', 'dnf', 'dq')
        and (rank is null or rank > 0)
        and (elapsed_ms is null or elapsed_ms >= 0)
        and (distance_meters is null or distance_meters between 0 and 1000000)
      );
  end if;
end
$$;

alter table public.arena_worlds enable row level security;
alter table public.arena_events enable row level security;
alter table public.arena_event_waves enable row level security;
alter table public.arena_event_entries enable row level security;
alter table public.arena_event_results enable row level security;

revoke all on table public.arena_worlds from anon, authenticated;
revoke all on table public.arena_events from anon, authenticated;
revoke all on table public.arena_event_waves from anon, authenticated;
revoke all on table public.arena_event_entries from anon, authenticated;
revoke all on table public.arena_event_results from anon, authenticated;

grant select on table public.arena_worlds to anon, authenticated;
grant select on table public.arena_events to anon, authenticated;
grant select on table public.arena_event_waves to anon, authenticated;
grant select, insert on table public.arena_event_entries to authenticated;
grant select on table public.arena_event_results to anon, authenticated;

grant all on table public.arena_worlds to service_role;
grant all on table public.arena_events to service_role;
grant all on table public.arena_event_waves to service_role;
grant all on table public.arena_event_entries to service_role;
grant all on table public.arena_event_results to service_role;

drop policy if exists arena_worlds_select_active on public.arena_worlds;
create policy arena_worlds_select_active
  on public.arena_worlds
  for select
  to anon, authenticated
  using (is_active is true);

drop policy if exists arena_events_select_public on public.arena_events;
create policy arena_events_select_public
  on public.arena_events
  for select
  to anon, authenticated
  using (
    visibility in ('listed', 'public')
    and status in ('scheduled', 'registration_open', 'closed')
  );

drop policy if exists arena_events_select_participant on public.arena_events;
create policy arena_events_select_participant
  on public.arena_events
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.arena_event_entries entry
      where entry.event_id = arena_events.id
        and entry.user_id = auth.uid()
    )
  );

drop policy if exists arena_events_select_admin on public.arena_events;
create policy arena_events_select_admin
  on public.arena_events
  for select
  to authenticated
  using (public.is_admin(auth.uid()));

drop policy if exists arena_event_waves_select_visible_event on public.arena_event_waves;
create policy arena_event_waves_select_visible_event
  on public.arena_event_waves
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.arena_events event
      where event.id = arena_event_waves.event_id
    )
  );

drop policy if exists arena_event_entries_select_own_or_admin on public.arena_event_entries;
create policy arena_event_entries_select_own_or_admin
  on public.arena_event_entries
  for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin(auth.uid()));

drop policy if exists arena_event_entries_insert_registration on public.arena_event_entries;
create policy arena_event_entries_insert_registration
  on public.arena_event_entries
  for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and coalesce((auth.jwt()->>'is_anonymous')::boolean, false) is false
    and status = 'registered'
    and exists (
      select 1
      from public.arena_events event
      where event.id = arena_event_entries.event_id
        and event.status = 'registration_open'
        and event.visibility in ('listed', 'public')
        and arena_event_entries.role = any(event.supported_roles)
    )
    and (
      wave_id is null
      or exists (
        select 1
        from public.arena_event_waves wave
        where wave.id = arena_event_entries.wave_id
          and wave.event_id = arena_event_entries.event_id
          and wave.status = 'scheduled'
          and arena_event_entries.role = any(wave.supported_roles)
      )
    )
  );

drop policy if exists arena_event_results_select_visible_event on public.arena_event_results;
create policy arena_event_results_select_visible_event
  on public.arena_event_results
  for select
  to anon, authenticated
  using (
    exists (
      select 1
      from public.arena_events event
      where event.id = arena_event_results.event_id
    )
  );

drop policy if exists arena_event_results_select_own on public.arena_event_results;
create policy arena_event_results_select_own
  on public.arena_event_results
  for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin(auth.uid()));

comment on table public.arena_events is
  'Official Arena event metadata managed from Saker ops. Live race timing/ranking belongs to arena-realtime.';
comment on table public.arena_event_results is
  'Durable Arena result records written by server/realtime-owned paths, not normal browser clients.';
