-- EVT-0: canonical official Arena event contract v1.
-- saker_website/ops is authoritative for official event metadata migrations.
-- Durable metadata/results live in Postgres; live countdown, start, finish
-- detection, waves/shards, rankings, spectator feeds, and result handoff remain
-- owned by arena-realtime.

create table if not exists public.arena_worlds (
  key text primary key,
  display_name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.arena_worlds (key, display_name, is_active) values
  ('saker_city_loop', 'Saker City Loop', true),
  ('saker_coastal_circuit', 'Saker Coastal Circuit', true)
on conflict (key) do update
set
  display_name = excluded.display_name,
  is_active = excluded.is_active,
  updated_at = now();

update public.arena_worlds
set is_active = false, updated_at = now()
where key in ('city-loop', 'stadium-track', 'desert-loop', 'velodrome');

create table if not exists public.arena_events (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid null references auth.users(id) on delete set null,
  created_by_user_id uuid null references auth.users(id) on delete set null,
  title text not null,
  description text null,
  is_official boolean not null default true,
  world_id text not null,
  route_projection jsonb not null,
  distance_meters integer null,
  target_duration_seconds integer null,
  scheduled_start_at timestamptz not null,
  registration_open_at timestamptz null,
  lobby_open_at timestamptz null,
  visibility text not null default 'private',
  status text not null default 'draft',
  max_active_participants integer not null default 50,
  max_spectators integer not null default 25,
  supported_device_roles text[] not null default array['bike', 'treadmill', 'spectator']::text[],
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_event_waves (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  label text not null,
  scheduled_start_at timestamptz not null,
  route_projection jsonb null,
  distance_meters integer null,
  participant_capacity integer not null,
  spectator_capacity integer not null,
  sort_order integer not null default 0,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.arena_event_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  wave_id uuid null references public.arena_event_waves(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  participant_role text not null default 'participant',
  device_role text not null,
  status text not null default 'registered',
  created_at timestamptz not null default now()
);

create table if not exists public.arena_event_results (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events(id) on delete cascade,
  wave_id uuid null references public.arena_event_waves(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_summary_id uuid null,
  rank integer null,
  finish_time_ms integer null,
  distance_meters integer null,
  status text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table if exists public.arena_events drop constraint if exists arena_events_status_check;
alter table if exists public.arena_events drop constraint if exists arena_events_official_check;
alter table if exists public.arena_events drop constraint if exists arena_events_world_id_check;
alter table if exists public.arena_events drop constraint if exists arena_events_route_projection_object_check;
alter table if exists public.arena_events drop constraint if exists arena_events_visibility_check;
alter table if exists public.arena_events drop constraint if exists arena_events_distance_check;
alter table if exists public.arena_events drop constraint if exists arena_events_duration_check;
alter table if exists public.arena_events drop constraint if exists arena_events_registration_before_start_check;
alter table if exists public.arena_events drop constraint if exists arena_events_lobby_before_start_check;
alter table if exists public.arena_events drop constraint if exists arena_events_capacity_check;
alter table if exists public.arena_events drop constraint if exists arena_events_supported_roles_check;
alter table if exists public.arena_events drop constraint if exists arena_events_supported_device_roles_check;
alter table if exists public.arena_event_waves drop constraint if exists arena_event_waves_status_check;
alter table if exists public.arena_event_waves drop constraint if exists arena_event_waves_route_projection_object_check;
alter table if exists public.arena_event_waves drop constraint if exists arena_event_waves_distance_check;
alter table if exists public.arena_event_waves drop constraint if exists arena_event_waves_capacity_check;
alter table if exists public.arena_event_waves drop constraint if exists arena_event_waves_supported_roles_check;
alter table if exists public.arena_event_entries drop constraint if exists arena_event_entries_role_check;
alter table if exists public.arena_event_entries drop constraint if exists arena_event_entries_participant_role_check;
alter table if exists public.arena_event_entries drop constraint if exists arena_event_entries_status_check;
alter table if exists public.arena_event_entries drop constraint if exists arena_event_entries_device_role_check;
alter table if exists public.arena_event_results drop constraint if exists arena_event_results_values_check;
alter table if exists public.arena_event_results drop constraint if exists arena_event_results_status_check;

alter table public.arena_events
  add column if not exists owner_user_id uuid null references auth.users(id) on delete set null,
  add column if not exists created_by_user_id uuid null references auth.users(id) on delete set null,
  add column if not exists is_official boolean,
  add column if not exists route_projection jsonb,
  add column if not exists distance_meters integer null,
  add column if not exists target_duration_seconds integer null,
  add column if not exists lobby_open_at timestamptz null,
  add column if not exists max_active_participants integer,
  add column if not exists max_spectators integer,
  add column if not exists supported_device_roles text[],
  add column if not exists metadata jsonb,
  add column if not exists created_at timestamptz,
  add column if not exists updated_at timestamptz;

alter table public.arena_events
  alter column distance_meters drop not null,
  alter column is_official set default true,
  alter column visibility set default 'private',
  alter column status set default 'draft',
  alter column max_active_participants set default 50,
  alter column max_spectators set default 25,
  alter column supported_device_roles set default array['bike', 'treadmill', 'spectator']::text[],
  alter column metadata set default '{}'::jsonb,
  alter column created_at set default now(),
  alter column updated_at set default now();

update public.arena_events
set
  is_official = coalesce(is_official, true),
  metadata = coalesce(metadata, '{}'::jsonb),
  created_at = coalesce(created_at, now()),
  updated_at = coalesce(updated_at, now());

update public.arena_events
set
  metadata = metadata || jsonb_build_object('legacyWorldId', world_id),
  world_id = case
    when world_id = 'city-loop' then 'saker_city_loop'
    when world_id in ('stadium-track', 'desert-loop', 'velodrome') then 'saker_city_loop'
    else world_id
  end
where world_id in ('city-loop', 'stadium-track', 'desert-loop', 'velodrome');

update public.arena_events
set world_id = 'saker_city_loop'
where world_id not in ('saker_city_loop', 'saker_coastal_circuit');

update public.arena_events
set
  visibility = case lower(visibility)
    when 'listed' then 'public_listed'
    when 'public' then 'public_listed'
    when 'unlisted' then 'invite_code'
    when 'code' then 'invite_code'
    else lower(visibility)
  end,
  status = case lower(status)
    when 'countdown' then 'staging'
    when 'published' then 'scheduled'
    when 'open' then 'registration_open'
    when 'live' then 'active'
    when 'complete' then 'results'
    when 'completed' then 'results'
    when 'finished' then 'results'
    when 'archived' then 'closed'
    else lower(status)
  end;

update public.arena_events event
set supported_device_roles = coalesce(
  (
    select array_agg(distinct mapped_role order by mapped_role)
    from (
      select case lower(role_value)
        when 'bike' then 'bike'
        when 'rider' then 'bike'
        when 'ride' then 'bike'
        when 'treadmill' then 'treadmill'
        when 'runner' then 'treadmill'
        when 'run' then 'treadmill'
        when 'spectator' then 'spectator'
        else null
      end as mapped_role
      from jsonb_array_elements_text(
        coalesce(
          nullif(to_jsonb(event.supported_device_roles), 'null'::jsonb),
          nullif(to_jsonb(event)->'supported_roles', 'null'::jsonb),
          '[]'::jsonb
        )
      ) as roles(role_value)
    ) mapped
    where mapped_role is not null
  ),
  array['bike', 'treadmill', 'spectator']::text[]
);

update public.arena_events event
set
  max_active_participants = coalesce(
    max_active_participants,
    nullif(to_jsonb(event)->>'max_participants', '')::integer,
    50
  ),
  max_spectators = coalesce(max_spectators, 25);

create or replace function public._arena_official_event_route_projection_v1(
  p_event_id uuid,
  p_world_id text,
  p_distance_meters integer,
  p_target_duration_seconds integer,
  p_created_at timestamptz
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  safe_world_id text := case
    when p_world_id in ('saker_city_loop', 'saker_coastal_circuit') then p_world_id
    else 'saker_city_loop'
  end;
  route_id text := case
    when safe_world_id = 'saker_coastal_circuit' then 'saker-coastal-circuit'
    else 'saker-city-loop'
  end;
  world_distance integer := case
    when safe_world_id = 'saker_coastal_circuit' then 5000
    else 1700
  end;
  safe_distance integer := greatest(1, coalesce(p_distance_meters, world_distance));
  remainder numeric := mod(safe_distance, world_distance);
  exact_lap boolean := remainder <= 0.001 or world_distance - remainder <= 0.001;
begin
  if p_distance_meters is null and p_target_duration_seconds is not null then
    return jsonb_build_object(
      'schemaVersion', 1,
      'worldId', safe_world_id,
      'routeId', route_id,
      'targetType', 'duration',
      'targetDurationSeconds', greatest(1, p_target_duration_seconds),
      'eventId', p_event_id,
      'lapPolicy', 'endless',
      'finishPolicy', 'time_expired',
      'gradePolicy', 'world_grade',
      'projectedFinishDistanceMeters', null,
      'projectedLapCount', null,
      'projectedRemainderMeters', null,
      'createdAt', coalesce(p_created_at, now())
    );
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'schemaVersion', 1,
    'worldId', safe_world_id,
    'routeId', route_id,
    'targetType', 'event_fixed',
    'targetDistanceMeters', safe_distance,
    'targetDurationSeconds', case
      when p_target_duration_seconds is not null then greatest(1, p_target_duration_seconds)
      else null
    end,
    'eventId', p_event_id,
    'lapPolicy', case
      when safe_distance < world_distance - 0.001 then 'partial_finish'
      when safe_distance > world_distance + 0.001 then 'repeat_loop'
      else 'single'
    end,
    'finishPolicy', 'projected_finish',
    'gradePolicy', 'world_grade',
    'projectedFinishDistanceMeters', safe_distance,
    'projectedLapCount', case
      when exact_lap then greatest(1, round(safe_distance::numeric / world_distance)::integer)
      else floor(safe_distance::numeric / world_distance)::integer
    end,
    'projectedRemainderMeters', case when exact_lap then 0 else remainder end,
    'createdAt', coalesce(p_created_at, now())
  ));
end;
$$;

update public.arena_events event
set route_projection = public._arena_official_event_route_projection_v1(
  event.id,
  event.world_id,
  event.distance_meters,
  event.target_duration_seconds,
  event.created_at
)
where route_projection is null
  or route_projection = '{}'::jsonb
  or route_projection->>'schemaVersion' is distinct from '1'
  or route_projection->>'worldId' is null
  or route_projection->>'worldId' not in ('saker_city_loop', 'saker_coastal_circuit');

update public.arena_events event
set
  distance_meters = coalesce(
    distance_meters,
    nullif(route_projection->>'projectedFinishDistanceMeters', '')::numeric::integer,
    nullif(route_projection->>'targetDistanceMeters', '')::numeric::integer
  ),
  target_duration_seconds = coalesce(
    target_duration_seconds,
    nullif(route_projection->>'targetDurationSeconds', '')::numeric::integer
  );

alter table public.arena_events
  alter column is_official set not null,
  alter column route_projection set not null,
  alter column max_active_participants set not null,
  alter column max_spectators set not null,
  alter column supported_device_roles set not null,
  alter column metadata set not null,
  alter column created_at set not null,
  alter column updated_at set not null;

alter table public.arena_event_waves
  add column if not exists label text,
  add column if not exists route_projection jsonb null,
  add column if not exists distance_meters integer null,
  add column if not exists participant_capacity integer,
  add column if not exists spectator_capacity integer,
  add column if not exists sort_order integer,
  add column if not exists metadata jsonb,
  add column if not exists created_at timestamptz,
  add column if not exists updated_at timestamptz;

alter table public.arena_event_waves
  alter column sort_order set default 0,
  alter column metadata set default '{}'::jsonb,
  alter column created_at set default now(),
  alter column updated_at set default now();

update public.arena_event_waves wave
set
  label = coalesce(label, nullif(to_jsonb(wave)->>'title', ''), 'Open wave'),
  participant_capacity = coalesce(
    participant_capacity,
    nullif(to_jsonb(wave)->>'capacity', '')::integer,
    50
  ),
  spectator_capacity = coalesce(spectator_capacity, 25),
  sort_order = coalesce(sort_order, 0),
  metadata = coalesce(metadata, '{}'::jsonb),
  created_at = coalesce(created_at, now()),
  updated_at = coalesce(updated_at, now());

alter table public.arena_event_waves
  alter column label set not null,
  alter column participant_capacity set not null,
  alter column spectator_capacity set not null,
  alter column sort_order set not null,
  alter column metadata set not null,
  alter column created_at set not null,
  alter column updated_at set not null;

alter table public.arena_event_entries
  add column if not exists participant_role text,
  add column if not exists device_role text,
  add column if not exists created_at timestamptz;

alter table public.arena_event_entries
  alter column wave_id drop not null,
  alter column participant_role set default 'participant',
  alter column status set default 'registered',
  alter column created_at set default now();

update public.arena_event_entries entry
set
  device_role = coalesce(
    device_role,
    case lower(coalesce(to_jsonb(entry)->>'role', 'participant'))
      when 'rider' then 'bike'
      when 'ride' then 'bike'
      when 'bike' then 'bike'
      when 'runner' then 'treadmill'
      when 'run' then 'treadmill'
      when 'treadmill' then 'treadmill'
      when 'spectator' then 'spectator'
      else 'treadmill'
    end
  ),
  participant_role = coalesce(
    participant_role,
    case
      when lower(coalesce(device_role, to_jsonb(entry)->>'role', 'participant')) = 'spectator'
        then 'spectator'
      else 'participant'
    end
  ),
  status = lower(coalesce(status, 'registered')),
  created_at = coalesce(created_at, now());

update public.arena_event_entries
set status = case status
  when 'checked_in' then 'registered'
  when 'started' then 'active'
  when 'disqualified' then 'cancelled'
  else status
end;

alter table public.arena_event_entries
  alter column participant_role set not null,
  alter column device_role set not null,
  alter column status set not null,
  alter column created_at set not null;

alter table public.arena_event_results
  add column if not exists activity_summary_id uuid null,
  add column if not exists finish_time_ms integer null,
  add column if not exists distance_meters integer null,
  add column if not exists metadata jsonb,
  add column if not exists created_at timestamptz;

alter table public.arena_event_results
  alter column metadata set default '{}'::jsonb,
  alter column created_at set default now();

update public.arena_event_results result
set
  finish_time_ms = coalesce(
    finish_time_ms,
    nullif(to_jsonb(result)->>'elapsed_ms', '')::integer
  ),
  status = case lower(coalesce(status, 'finished'))
    when 'dq' then 'dnf'
    else lower(coalesce(status, 'finished'))
  end,
  metadata = coalesce(metadata, '{}'::jsonb)
    || jsonb_strip_nulls(jsonb_build_object(
      'legacyRole', to_jsonb(result)->>'role',
      'legacySource', to_jsonb(result)->>'source'
    )),
  created_at = coalesce(created_at, now());

alter table public.arena_event_results
  alter column status set not null,
  alter column metadata set not null,
  alter column created_at set not null;

do $$
begin
  if not exists (
    select 1 from public.arena_event_entries where user_id is null
  ) then
    alter table public.arena_event_entries alter column user_id set not null;
  end if;

  if not exists (
    select 1 from public.arena_event_results where user_id is null
  ) then
    alter table public.arena_event_results alter column user_id set not null;
  end if;
end
$$;

alter table public.arena_events
  add constraint arena_events_official_check check (is_official is true),
  add constraint arena_events_world_id_check check (world_id in ('saker_city_loop', 'saker_coastal_circuit')),
  add constraint arena_events_route_projection_object_check check (jsonb_typeof(route_projection) = 'object'),
  add constraint arena_events_status_check check (
    status in (
      'draft',
      'scheduled',
      'registration_open',
      'lobby_open',
      'staging',
      'active',
      'finishing',
      'results',
      'closed',
      'cancelled'
    )
  ),
  add constraint arena_events_visibility_check check (
    visibility in ('private', 'invite_code', 'friends', 'public_listed')
  ),
  add constraint arena_events_distance_check check (
    distance_meters is null or distance_meters between 1 and 1000000
  ),
  add constraint arena_events_duration_check check (
    target_duration_seconds is null or target_duration_seconds between 1 and 604800
  ),
  add constraint arena_events_registration_before_start_check check (
    registration_open_at is null or registration_open_at <= scheduled_start_at
  ),
  add constraint arena_events_lobby_before_start_check check (
    lobby_open_at is null or lobby_open_at <= scheduled_start_at
  ),
  add constraint arena_events_capacity_check check (
    max_active_participants between 1 and 10000
    and max_spectators between 0 and 100000
  ),
  add constraint arena_events_supported_device_roles_check check (
    array_length(supported_device_roles, 1) >= 1
    and supported_device_roles <@ array['bike', 'treadmill', 'spectator']::text[]
  );

alter table public.arena_event_waves
  add constraint arena_event_waves_route_projection_object_check check (
    route_projection is null or jsonb_typeof(route_projection) = 'object'
  ),
  add constraint arena_event_waves_distance_check check (
    distance_meters is null or distance_meters between 1 and 1000000
  ),
  add constraint arena_event_waves_capacity_check check (
    participant_capacity between 1 and 10000
    and spectator_capacity between 0 and 100000
  );

alter table public.arena_event_entries
  add constraint arena_event_entries_participant_role_check check (
    participant_role in ('participant', 'spectator')
  ),
  add constraint arena_event_entries_device_role_check check (
    device_role in ('bike', 'treadmill', 'spectator')
  ),
  add constraint arena_event_entries_status_check check (
    status in ('registered', 'staging', 'active', 'finished', 'dnf', 'disconnected', 'left', 'cancelled')
  );

alter table public.arena_event_results
  add constraint arena_event_results_status_check check (
    status in ('finished', 'dnf', 'disconnected', 'unranked')
  ),
  add constraint arena_event_results_values_check check (
    (rank is null or rank > 0)
    and (finish_time_ms is null or finish_time_ms >= 0)
    and (distance_meters is null or distance_meters between 0 and 1000000)
  );

create index if not exists arena_events_status_idx on public.arena_events (status);
create index if not exists arena_events_visibility_idx on public.arena_events (visibility);
create index if not exists arena_events_scheduled_start_at_idx on public.arena_events (scheduled_start_at);
create index if not exists arena_events_world_id_idx on public.arena_events (world_id);
create index if not exists arena_events_public_listed_start_idx
  on public.arena_events (scheduled_start_at)
  where visibility = 'public_listed' and status <> 'draft' and status <> 'cancelled';
create index if not exists arena_event_waves_event_sort_idx
  on public.arena_event_waves (event_id, sort_order, scheduled_start_at);
create unique index if not exists arena_event_entries_event_user_uidx
  on public.arena_event_entries (event_id, user_id);
create index if not exists arena_event_entries_user_idx
  on public.arena_event_entries (user_id, created_at desc);
create unique index if not exists arena_event_results_event_user_uidx
  on public.arena_event_results (event_id, user_id);
create index if not exists arena_event_results_event_rank_idx
  on public.arena_event_results (event_id, rank);

create or replace function public.set_arena_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists arena_events_set_updated_at on public.arena_events;
create trigger arena_events_set_updated_at
before update on public.arena_events
for each row execute function public.set_arena_updated_at();

drop trigger if exists arena_event_waves_set_updated_at on public.arena_event_waves;
create trigger arena_event_waves_set_updated_at
before update on public.arena_event_waves
for each row execute function public.set_arena_updated_at();

create or replace function public.record_arena_event_result(
  p_event_id uuid,
  p_wave_id uuid,
  p_participant_id uuid,
  p_entry_id uuid default null,
  p_user_id uuid default null,
  p_world_id text default null,
  p_finish_time_ms integer default null,
  p_rank integer default null,
  p_distance_meters double precision default 0,
  p_status text default 'finished',
  p_activity_summary_id uuid default null,
  p_session_summary_id uuid default null,
  p_metadata jsonb default '{}'::jsonb
)
returns public.arena_event_results
language plpgsql
security invoker
set search_path = ''
as $$
declare
  safe_status text := lower(coalesce(nullif(btrim(p_status), ''), 'finished'));
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_entry public.arena_event_entries%rowtype;
  saved_result public.arena_event_results%rowtype;
  resolved_user_id uuid;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'server-owned result write required' using errcode = '42501';
  end if;

  if safe_status not in ('finished', 'dnf', 'disconnected', 'unranked') then
    raise exception 'invalid event result status' using errcode = '22023';
  end if;

  if p_entry_id is not null then
    select *
    into target_entry
    from public.arena_event_entries entry
    where entry.id = p_entry_id
      and entry.event_id = p_event_id
      and (p_wave_id is null or entry.wave_id = p_wave_id);
  end if;

  resolved_user_id := coalesce(p_user_id, target_entry.user_id);

  if resolved_user_id is null then
    raise exception 'event result user_id is required' using errcode = '23502';
  end if;

  insert into public.arena_event_results (
    event_id,
    wave_id,
    user_id,
    activity_summary_id,
    rank,
    finish_time_ms,
    distance_meters,
    status,
    metadata
  )
  values (
    p_event_id,
    p_wave_id,
    resolved_user_id,
    p_activity_summary_id,
    p_rank,
    p_finish_time_ms,
    greatest(0, round(coalesce(p_distance_meters, 0)))::integer,
    safe_status,
    (
      safe_metadata
      - 'rawBlePackets'
      - 'rawHardwareDiagnostics'
      - 'privateDeviceName'
      - 'deviceName'
      - 'bluetoothId'
      - 'bluetoothDeviceId'
      - 'bluetoothDeviceName'
      - 'routeHistory'
      - 'telemetry'
      - 'samples'
    ) || jsonb_strip_nulls(jsonb_build_object(
      'source', 'arena-realtime',
      'participantId', p_participant_id,
      'entryId', coalesce(p_entry_id, target_entry.id),
      'worldId', p_world_id,
      'sessionSummaryId', p_session_summary_id
    ))
  )
  on conflict (event_id, user_id)
  do update set
    wave_id = excluded.wave_id,
    activity_summary_id = coalesce(excluded.activity_summary_id, public.arena_event_results.activity_summary_id),
    rank = excluded.rank,
    finish_time_ms = excluded.finish_time_ms,
    distance_meters = excluded.distance_meters,
    status = excluded.status,
    metadata = public.arena_event_results.metadata || excluded.metadata
  returning * into saved_result;

  if target_entry.id is not null then
    update public.arena_event_entries entry
    set status = case
      when safe_status = 'finished' then 'finished'
      when safe_status = 'dnf' then 'dnf'
      when safe_status = 'disconnected' then 'disconnected'
      else entry.status
    end
    where entry.id = target_entry.id;
  end if;

  update public.arena_events event
  set status = case
    when event.status in ('cancelled', 'closed') then event.status
    else 'results'
  end
  where event.id = p_event_id;

  return saved_result;
end;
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

revoke all on function public.record_arena_event_result(
  uuid,
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  integer,
  integer,
  double precision,
  text,
  uuid,
  uuid,
  jsonb
) from public, anon, authenticated;
grant execute on function public.record_arena_event_result(
  uuid,
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  integer,
  integer,
  double precision,
  text,
  uuid,
  uuid,
  jsonb
) to service_role;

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
    is_official is true
    and visibility = 'public_listed'
    and status in (
      'scheduled',
      'registration_open',
      'lobby_open',
      'staging',
      'active',
      'finishing',
      'results',
      'closed'
    )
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
        and event.is_official is true
        and event.visibility = 'public_listed'
        and event.status in (
          'scheduled',
          'registration_open',
          'lobby_open',
          'staging',
          'active',
          'finishing',
          'results',
          'closed'
        )
    )
    or exists (
      select 1
      from public.arena_event_entries entry
      where entry.event_id = arena_event_waves.event_id
        and entry.user_id = auth.uid()
    )
    or public.is_admin(auth.uid())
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
    and participant_role in ('participant', 'spectator')
    and exists (
      select 1
      from public.arena_events event
      where event.id = arena_event_entries.event_id
        and event.is_official is true
        and event.status in ('registration_open', 'lobby_open')
        and event.visibility = 'public_listed'
        and arena_event_entries.device_role = any(event.supported_device_roles)
    )
    and (
      wave_id is null
      or exists (
        select 1
        from public.arena_event_waves wave
        where wave.id = arena_event_entries.wave_id
          and wave.event_id = arena_event_entries.event_id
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
        and event.is_official is true
        and event.visibility = 'public_listed'
        and event.status in ('results', 'closed')
    )
  );

drop policy if exists arena_event_results_select_own on public.arena_event_results;
create policy arena_event_results_select_own
  on public.arena_event_results
  for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin(auth.uid()));

comment on table public.arena_events is
  'Canonical v1 official Arena event metadata managed by Saker Website ops. route_projection is the source of truth for official distance, duration, and finish behavior.';
comment on table public.arena_event_results is
  'Durable official Arena result summaries written by arena-realtime/service-role paths only; browser clients have no result write grant.';
comment on function public.record_arena_event_result(
  uuid,
  uuid,
  uuid,
  uuid,
  uuid,
  text,
  integer,
  integer,
  double precision,
  text,
  uuid,
  uuid,
  jsonb
) is
  'Service-role-only official Arena result handoff used by arena-realtime. Sanitizes live telemetry before durable persistence.';

drop function if exists public._arena_official_event_route_projection_v1(
  uuid,
  text,
  integer,
  integer,
  timestamptz
);
