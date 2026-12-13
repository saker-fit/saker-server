-- Differential admin/share schema support for saker.fit website.
-- Additive only: this migration avoids destructive changes and guards most operations with catalog checks.

do $$
begin
  if to_regclass('public.official_events') is null then
    create table public.official_events (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      sport_key text not null,
      canonical_distance_meters integer,
      website_url text,
      official_svg_url text,
      status text not null default 'active',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  end if;
end
$$;

alter table public.official_events add column if not exists canonical_distance_meters integer;
alter table public.official_events add column if not exists website_url text;
alter table public.official_events add column if not exists official_svg_url text;
alter table public.official_events add column if not exists status text default 'active';
alter table public.official_events add column if not exists created_at timestamptz not null default now();
alter table public.official_events add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if to_regclass('public.event_instances') is null then
    create table public.event_instances (
      id uuid primary key default gen_random_uuid(),
      official_event_id uuid references public.official_events(id) on delete set null,
      name text not null,
      date date not null,
      location_string text,
      visibility text not null default 'unlisted',
      status text not null default 'draft',
      duplicate_of_event_instance_id uuid references public.event_instances(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  end if;
end
$$;

alter table public.event_instances add column if not exists official_event_id uuid references public.official_events(id) on delete set null;
alter table public.event_instances add column if not exists name text;
alter table public.event_instances add column if not exists date date;
alter table public.event_instances add column if not exists location_string text;
alter table public.event_instances add column if not exists visibility text default 'unlisted';
alter table public.event_instances add column if not exists status text default 'draft';
alter table public.event_instances add column if not exists duplicate_of_event_instance_id uuid references public.event_instances(id) on delete set null;
alter table public.event_instances add column if not exists created_at timestamptz not null default now();
alter table public.event_instances add column if not exists updated_at timestamptz not null default now();

do $$
begin
  if to_regclass('public.event_share_tokens') is null then
    create table public.event_share_tokens (
      token text primary key,
      event_instance_id uuid not null references public.event_instances(id) on delete cascade,
      created_by_user_id uuid references auth.users(id) on delete set null,
      created_at timestamptz not null default now(),
      expires_at timestamptz,
      revoked_at timestamptz
    );
  end if;
end
$$;

alter table public.event_share_tokens add column if not exists event_instance_id uuid references public.event_instances(id) on delete cascade;
alter table public.event_share_tokens add column if not exists created_by_user_id uuid references auth.users(id) on delete set null;
alter table public.event_share_tokens add column if not exists created_at timestamptz not null default now();
alter table public.event_share_tokens add column if not exists expires_at timestamptz;
alter table public.event_share_tokens add column if not exists revoked_at timestamptz;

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

alter table public.user_roles add column if not exists role text;
alter table public.user_roles add column if not exists created_at timestamptz not null default now();

do $$
begin
  if to_regclass('public.admin_audit_logs') is null then
    create table public.admin_audit_logs (
      id uuid primary key default gen_random_uuid(),
      admin_user_id uuid not null references auth.users(id) on delete cascade,
      action text not null,
      target_table text not null,
      target_id text not null,
      payload jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    );
  end if;
end
$$;

alter table public.admin_audit_logs add column if not exists admin_user_id uuid references auth.users(id) on delete cascade;
alter table public.admin_audit_logs add column if not exists action text;
alter table public.admin_audit_logs add column if not exists target_table text;
alter table public.admin_audit_logs add column if not exists target_id text;
alter table public.admin_audit_logs add column if not exists payload jsonb not null default '{}'::jsonb;
alter table public.admin_audit_logs add column if not exists created_at timestamptz not null default now();

create index if not exists official_events_name_idx on public.official_events (lower(name));
create index if not exists official_events_status_idx on public.official_events (status);
create index if not exists event_instances_official_event_idx on public.event_instances (official_event_id);
create index if not exists event_instances_date_idx on public.event_instances (date desc);
create index if not exists event_instances_status_visibility_idx on public.event_instances (status, visibility);
create index if not exists event_share_tokens_event_instance_idx on public.event_share_tokens (event_instance_id);
create index if not exists event_share_tokens_active_idx on public.event_share_tokens (created_at desc) where revoked_at is null;
create index if not exists admin_audit_logs_created_at_idx on public.admin_audit_logs (created_at desc);
create index if not exists admin_audit_logs_admin_user_idx on public.admin_audit_logs (admin_user_id, created_at desc);
create index if not exists admin_audit_logs_target_table_idx on public.admin_audit_logs (target_table, created_at desc);
create index if not exists admin_audit_logs_action_idx on public.admin_audit_logs (action, created_at desc);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'official_events_status_check'
      and conrelid = 'public.official_events'::regclass
  ) and not exists (
    select 1
    from public.official_events
    where status is not null
      and status not in ('active', 'archived')
  ) then
    alter table public.official_events
      add constraint official_events_status_check
      check (status in ('active', 'archived'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'official_events_distance_check'
      and conrelid = 'public.official_events'::regclass
  ) and not exists (
    select 1
    from public.official_events
    where canonical_distance_meters is not null
      and (canonical_distance_meters <= 0 or canonical_distance_meters > 1000000)
  ) then
    alter table public.official_events
      add constraint official_events_distance_check
      check (
        canonical_distance_meters is null
        or (canonical_distance_meters > 0 and canonical_distance_meters <= 1000000)
      );
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'event_instances_visibility_check'
      and conrelid = 'public.event_instances'::regclass
  ) and not exists (
    select 1
    from public.event_instances
    where visibility is not null
      and visibility not in ('unlisted', 'public')
  ) then
    alter table public.event_instances
      add constraint event_instances_visibility_check
      check (visibility in ('unlisted', 'public'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'event_instances_status_check'
      and conrelid = 'public.event_instances'::regclass
  ) and not exists (
    select 1
    from public.event_instances
    where status is not null
      and status not in ('draft', 'published', 'archived')
  ) then
    alter table public.event_instances
      add constraint event_instances_status_check
      check (status in ('draft', 'published', 'archived'));
  end if;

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

  if not exists (
    select 1
    from pg_constraint
    where conname = 'event_share_tokens_token_length_check'
      and conrelid = 'public.event_share_tokens'::regclass
  ) and not exists (
    select 1
    from public.event_share_tokens
    where char_length(token) < 32
  ) then
    alter table public.event_share_tokens
      add constraint event_share_tokens_token_length_check
      check (char_length(token) >= 32);
  end if;
end
$$;

do $$
begin
  if exists (select 1 from pg_proc where proname = 'set_updated_at' and pronamespace = 'public'::regnamespace) then
    if not exists (
      select 1 from pg_trigger
      where tgname = 'set_official_events_updated_at'
        and tgrelid = 'public.official_events'::regclass
    ) then
      create trigger set_official_events_updated_at
      before update on public.official_events
      for each row execute function public.set_updated_at();
    end if;

    if not exists (
      select 1 from pg_trigger
      where tgname = 'set_event_instances_updated_at'
        and tgrelid = 'public.event_instances'::regclass
    ) then
      create trigger set_event_instances_updated_at
      before update on public.event_instances
      for each row execute function public.set_updated_at();
    end if;
  end if;
end
$$;

alter table public.official_events enable row level security;
alter table public.event_instances enable row level security;
alter table public.event_share_tokens enable row level security;
alter table public.user_roles enable row level security;
alter table public.admin_audit_logs enable row level security;

revoke all on table public.official_events from anon, authenticated;
revoke all on table public.event_instances from anon, authenticated;
revoke all on table public.event_share_tokens from anon, authenticated;
revoke all on table public.user_roles from anon, authenticated;
revoke all on table public.admin_audit_logs from anon, authenticated;

grant all on table public.official_events to service_role;
grant all on table public.event_instances to service_role;
grant all on table public.event_share_tokens to service_role;
grant all on table public.user_roles to service_role;
grant all on table public.admin_audit_logs to service_role;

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
  sport_key text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with singleton as (
    select 1 as one
  ),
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
    end as sport_key
  from singleton s
  left join token_row tr on true
  left join public.event_instances ei on ei.id = tr.event_instance_id
  left join public.official_events oe on oe.id = ei.official_event_id;
end;
$$;

revoke all on function public.resolve_event_share_token(text) from public;
grant execute on function public.resolve_event_share_token(text) to anon;
grant execute on function public.resolve_event_share_token(text) to authenticated;
grant execute on function public.resolve_event_share_token(text) to service_role;
