-- Official events hierarchy: sport_types reference table, parent-child events, and metadata.
-- Additive only: guards all structural changes with catalog checks.

-- ────────────────────────────────────────────────────────────────────────────
-- 1. sport_types — table already exists in production with columns:
--    key, display_name, category, metrics_type, default_svg_asset,
--    is_active, created_at, updated_at
-- ────────────────────────────────────────────────────────────────────────────

-- Clean up label column if it was added by a previous partial migration run
alter table public.sport_types drop column if exists label;

-- Seed initial sport types (idempotent via ON CONFLICT)
insert into public.sport_types (key, display_name, category, metrics_type) values
  ('triathlon',              'Triathlon',              'endurance', 'multisport'),
  ('powerlifting',           'Powerlifting',           'strength',  'powerlifting'),
  ('hyrox',                  'HYROX',                  'hybrid',    'hyrox'),
  ('crossfit',               'CrossFit',               'hybrid',    'generic'),
  ('running',                'Running',                'endurance', 'endurance'),
  ('cycling',                'Cycling',                'endurance', 'endurance'),
  ('obstacle_course_racing', 'Obstacle Course Racing', 'endurance', 'obstacle_race'),
  ('swimming',               'Swimming',               'endurance', 'endurance'),
  ('weightlifting',          'Weightlifting',           'strength',  'generic'),
  ('strongman',              'Strongman',               'strength',  'generic')
on conflict (key) do nothing;

-- Backfill: ensure any existing sport_key values in official_events are present
-- in sport_types before we add the FK constraint.
insert into public.sport_types (key, display_name, category, metrics_type)
select distinct oe.sport_key,
       initcap(replace(oe.sport_key, '_', ' ')),
       'other',
       'generic'
from public.official_events oe
where not exists (select 1 from public.sport_types st where st.key = oe.sport_key)
on conflict (key) do nothing;

alter table public.sport_types enable row level security;
revoke all on table public.sport_types from anon, authenticated;
grant all on table public.sport_types to service_role;

-- ────────────────────────────────────────────────────────────────────────────
-- 2. parent_event_id on official_events (self-FK, ON DELETE RESTRICT)
-- ────────────────────────────────────────────────────────────────────────────
alter table public.official_events
  add column if not exists parent_event_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'official_events_parent_event_fk'
      and conrelid = 'public.official_events'::regclass
  ) then
    alter table public.official_events
      add constraint official_events_parent_event_fk
      foreign key (parent_event_id) references public.official_events(id)
      on delete restrict;
  end if;
end
$$;

-- Prevent self-referencing parent
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'official_events_no_self_parent'
      and conrelid = 'public.official_events'::regclass
  ) then
    alter table public.official_events
      add constraint official_events_no_self_parent
      check (parent_event_id is distinct from id);
  end if;
end
$$;

create index if not exists official_events_parent_idx
  on public.official_events (parent_event_id);

-- ────────────────────────────────────────────────────────────────────────────
-- 3. date + metadata columns on official_events
-- ────────────────────────────────────────────────────────────────────────────
alter table public.official_events
  add column if not exists date date;

alter table public.official_events
  add column if not exists metadata jsonb not null default '{}'::jsonb;

-- ────────────────────────────────────────────────────────────────────────────
-- 4. FK from sport_key → sport_types
-- ────────────────────────────────────────────────────────────────────────────
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'official_events_sport_key_fk'
      and conrelid = 'public.official_events'::regclass
  ) then
    alter table public.official_events
      add constraint official_events_sport_key_fk
      foreign key (sport_key) references public.sport_types(key);
  end if;
end
$$;

-- ────────────────────────────────────────────────────────────────────────────
-- 5. Update resolve_event_share_token to return new fields
-- ────────────────────────────────────────────────────────────────────────────
drop function if exists public.resolve_event_share_token(text);

create or replace function public.resolve_event_share_token(p_token text)
returns table (
  token_status text,
  event_name text,
  event_date date,
  location_string text,
  visibility text,
  status text,
  canonical_distance_meters integer,
  website_url text,
  official_svg_url text,
  sport_key text,
  parent_event_id uuid,
  parent_event_name text,
  metadata jsonb
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with singleton as (select 1 as one),
  token_row as (
    select est.token, est.event_instance_id, est.expires_at, est.revoked_at
    from public.event_share_tokens est
    where est.token = p_token
    limit 1
  )
  select
    case
      when tr.token is null then 'expired'
      when tr.revoked_at is not null then 'revoked'
      when tr.expires_at is not null and tr.expires_at <= now() then 'expired'
      when ei.id is null then 'unavailable'
      when ei.status in ('draft', 'archived') then 'unavailable'
      else 'active'
    end as token_status,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.name
    end as event_name,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.date
    end as event_date,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.location_string
    end as location_string,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.visibility
    end as visibility,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else ei.status
    end as status,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.canonical_distance_meters
    end as canonical_distance_meters,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.website_url
    end as website_url,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.official_svg_url
    end as official_svg_url,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.sport_key
    end as sport_key,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.parent_event_id
    end as parent_event_id,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else parent_oe.name
    end as parent_event_name,

    case
      when tr.token is null then null
      when tr.revoked_at is not null then null
      when tr.expires_at is not null and tr.expires_at <= now() then null
      when ei.id is null then null
      when ei.status in ('draft', 'archived') then null
      else oe.metadata
    end as metadata

  from singleton s
  left join token_row tr on true
  left join public.event_instances ei on ei.id = tr.event_instance_id
  left join public.official_events oe on oe.id = ei.official_event_id
  left join public.official_events parent_oe on parent_oe.id = oe.parent_event_id;
end;
$$;

revoke all on function public.resolve_event_share_token(text) from public;
grant execute on function public.resolve_event_share_token(text) to anon;
grant execute on function public.resolve_event_share_token(text) to authenticated;
grant execute on function public.resolve_event_share_token(text) to service_role;
