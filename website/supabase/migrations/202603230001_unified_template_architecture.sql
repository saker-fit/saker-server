-- Unified template architecture + plan/workout execution sync.
-- Additive migration only. Legacy builder/mobile paths remain valid until parity cutover.

create or replace function public.template_content_is_valid(content_type text, content jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  block_row jsonb;
  exercise_row jsonb;
  step_row jsonb;
begin
  if content is null or jsonb_typeof(content) <> 'object' then
    return false;
  end if;

  if content_type = 'strength_v1' then
    if coalesce(jsonb_typeof(content->'blocks') = 'array', false) is false then
      return false;
    end if;

    if jsonb_array_length(coalesce(content->'blocks', '[]'::jsonb)) < 1 then
      return false;
    end if;

    for block_row in
      select value
      from jsonb_array_elements(content->'blocks')
    loop
      if coalesce(jsonb_typeof(block_row) = 'object', false) is false then
        return false;
      end if;

      if coalesce(jsonb_typeof(block_row->'exercises') = 'array', false) is false then
        return false;
      end if;

      for exercise_row in
        select value
        from jsonb_array_elements(block_row->'exercises')
      loop
        if coalesce(jsonb_typeof(exercise_row) = 'object', false) is false then
          return false;
        end if;

        if coalesce(jsonb_typeof(exercise_row->'exerciseRef') = 'object', false) is false then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseRef'->>'sourceType', '') not in ('official', 'user') then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseRef'->>'sourceId', '') = '' then
          return false;
        end if;

        if coalesce(jsonb_typeof(exercise_row->'exerciseSnapshot') = 'object', false) is false then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'displayLabel', '') = '' then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'deterministicLabel', '') = '' then
          return false;
        end if;

        if coalesce(exercise_row->'exerciseSnapshot'->>'canonical_name', '') = '' then
          return false;
        end if;
      end loop;
    end loop;

    return true;
  end if;

  if content_type = 'protocol_v1' then
    if coalesce(jsonb_typeof(content->'steps') = 'array', false) is false then
      return false;
    end if;

    for step_row in
      select value
      from jsonb_array_elements(content->'steps')
    loop
      if coalesce(jsonb_typeof(step_row) = 'object', false) is false then
        return false;
      end if;

      if coalesce(step_row->>'description', '') = '' then
        return false;
      end if;
    end loop;

    return true;
  end if;

  return false;
end;
$$;

create or replace function public.session_snapshot_is_valid(snapshot jsonb)
returns boolean
language plpgsql
immutable
as $$
begin
  if snapshot is null or jsonb_typeof(snapshot) <> 'object' then
    return false;
  end if;

  if coalesce(snapshot->>'snapshotVersion', '') <> '1' then
    return false;
  end if;

  if coalesce(snapshot->>'sessionTypeKey', '') = '' then
    return false;
  end if;

  if coalesce(snapshot->>'sessionTypeLabel', '') = '' then
    return false;
  end if;

  if coalesce(snapshot->>'contentType', '') not in ('strength_v1', 'protocol_v1') then
    return false;
  end if;

  if coalesce(snapshot->>'contentSubtype', '') = '' then
    return false;
  end if;

  if coalesce(jsonb_typeof(snapshot->'provenance') = 'object', false) is false then
    return false;
  end if;

  if coalesce(jsonb_typeof(snapshot->'display') = 'object', false) is false then
    return false;
  end if;

  if coalesce(snapshot->'display'->>'name', '') = '' then
    return false;
  end if;

  return public.template_content_is_valid(snapshot->>'contentType', snapshot->'content');
end;
$$;

create or replace function public.prevent_template_version_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'template_versions are immutable';
end;
$$;

create or replace function public.validate_template_latest_version()
returns trigger
language plpgsql
as $$
declare
  matched_template_id uuid;
begin
  if new.latest_version_id is null then
    return new;
  end if;

  select tv.template_id
  into matched_template_id
  from public.template_versions tv
  where tv.id = new.latest_version_id;

  if matched_template_id is null then
    raise exception 'latest_version_id must reference an existing template version';
  end if;

  if matched_template_id <> new.id then
    raise exception 'latest_version_id must belong to the same template';
  end if;

  return new;
end;
$$;

alter table public.exercises
  add column if not exists archived_at timestamptz;

alter table public.user_exercises
  add column if not exists archived_at timestamptz;

create table if not exists public.templates (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid references auth.users(id) on delete cascade,
  origin text not null,
  lifecycle_state text not null default 'active',
  latest_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint templates_origin_check
    check (origin in ('system', 'user')),
  constraint templates_lifecycle_state_check
    check (lifecycle_state in ('active', 'archived')),
  constraint templates_origin_owner_check
    check (
      (origin = 'system' and owner_user_id is null)
      or
      (origin = 'user' and owner_user_id is not null)
    ),
  constraint templates_archived_state_check
    check (
      (lifecycle_state = 'active' and archived_at is null)
      or
      (lifecycle_state = 'archived' and archived_at is not null)
    )
);

create table if not exists public.template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.templates(id) on delete restrict,
  version_number integer not null,
  template_kind text not null,
  template_type text not null,
  content_type text not null,
  content_subtype text not null,
  session_type_key text not null,
  session_type_label text not null,
  name text not null,
  description text not null default '',
  default_phase text not null default 'Base',
  default_duration_minutes integer not null default 0,
  tags jsonb not null default '[]'::jsonb,
  icon_key text,
  accent_color text,
  content jsonb not null default '{}'::jsonb,
  created_by_user_id uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  duplicated_from_template_id uuid references public.templates(id) on delete set null,
  duplicated_from_version_id uuid references public.template_versions(id) on delete set null,
  constraint template_versions_version_number_check
    check (version_number >= 1),
  constraint template_versions_template_kind_check
    check (template_kind in ('workout', 'recovery')),
  constraint template_versions_content_type_check
    check (content_type in ('strength_v1', 'protocol_v1')),
  constraint template_versions_session_type_key_check
    check (char_length(trim(session_type_key)) > 0),
  constraint template_versions_session_type_label_check
    check (char_length(trim(session_type_label)) > 0),
  constraint template_versions_default_duration_minutes_check
    check (default_duration_minutes >= 0),
  constraint template_versions_template_type_check
    check (char_length(trim(template_type)) > 0),
  constraint template_versions_content_subtype_check
    check (char_length(trim(content_subtype)) > 0),
  constraint template_versions_name_check
    check (char_length(trim(name)) > 0),
  constraint template_versions_tags_array_check
    check (jsonb_typeof(tags) = 'array'),
  constraint template_versions_duplicated_from_pair_check
    check (
      (duplicated_from_template_id is null and duplicated_from_version_id is null)
      or
      (duplicated_from_template_id is not null and duplicated_from_version_id is not null)
    ),
  constraint template_versions_content_valid_check
    check (public.template_content_is_valid(content_type, content)),
  constraint template_versions_template_version_unique
    unique (template_id, version_number)
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'templates_latest_version_fk'
      and conrelid = 'public.templates'::regclass
  ) then
    alter table public.templates
      add constraint templates_latest_version_fk
      foreign key (latest_version_id) references public.template_versions(id) on delete restrict;
  end if;
end
$$;

create table if not exists public.user_template_preferences (
  user_id uuid not null references auth.users(id) on delete cascade,
  template_id uuid not null references public.templates(id) on delete cascade,
  is_pinned boolean not null default false,
  visibility_state text not null default 'visible',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_template_preferences_visibility_check
    check (visibility_state in ('visible', 'hidden')),
  primary key (user_id, template_id)
);

create table if not exists public.plan_sessions (
  id bigint generated always as identity primary key,
  plan_id bigint not null references public.training_programs(id) on delete cascade,
  relative_day integer not null,
  week_index integer not null,
  phase text not null default '',
  scheduled_label text not null default '',
  source_template_id uuid references public.templates(id) on delete restrict,
  source_template_version_id uuid references public.template_versions(id) on delete restrict,
  session_type_key text not null,
  session_type_label text not null,
  session_snapshot jsonb not null,
  is_detached boolean not null default false,
  detached_from_template_at timestamptz,
  detached_from_template_version_id uuid references public.template_versions(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint plan_sessions_relative_day_check
    check (relative_day >= 1),
  constraint plan_sessions_week_index_check
    check (week_index >= 1),
  constraint plan_sessions_source_pair_check
    check (
      (source_template_id is null and source_template_version_id is null)
      or
      (source_template_id is not null and source_template_version_id is not null)
    ),
  constraint plan_sessions_session_type_key_check
    check (char_length(trim(session_type_key)) > 0),
  constraint plan_sessions_session_type_label_check
    check (char_length(trim(session_type_label)) > 0),
  constraint plan_sessions_session_type_key_matches_snapshot_check
    check (session_type_key = session_snapshot->>'sessionTypeKey'),
  constraint plan_sessions_session_type_label_matches_snapshot_check
    check (session_type_label = session_snapshot->>'sessionTypeLabel'),
  constraint plan_sessions_source_template_matches_snapshot_check
    check (coalesce(source_template_id::text, '') = coalesce(session_snapshot->'provenance'->>'sourceTemplateId', '')),
  constraint plan_sessions_source_template_version_matches_snapshot_check
    check (coalesce(source_template_version_id::text, '') = coalesce(session_snapshot->'provenance'->>'sourceTemplateVersionId', '')),
  constraint plan_sessions_is_detached_matches_snapshot_check
    check (is_detached = coalesce((session_snapshot->'provenance'->>'isDetached')::boolean, false)),
  constraint plan_sessions_detached_version_matches_snapshot_check
    check (coalesce(detached_from_template_version_id::text, '') = coalesce(session_snapshot->'provenance'->>'detachedFromTemplateVersionId', '')),
  constraint plan_sessions_detach_lifecycle_check
    check (
      (is_detached = false and detached_from_template_at is null and detached_from_template_version_id is null)
      or
      (
        is_detached = true
        and detached_from_template_at is not null
        and (
          source_template_id is null
          or detached_from_template_version_id is not null
        )
      )
    ),
  constraint plan_sessions_snapshot_valid_check
    check (public.session_snapshot_is_valid(session_snapshot))
);

create table if not exists public.workout_sessions (
  id bigint generated always as identity primary key,
  planned_workout_id bigint references public.planned_workouts(id) on delete set null,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  status text not null default 'in_progress',
  source_template_id uuid references public.templates(id) on delete set null,
  source_template_version_id uuid references public.template_versions(id) on delete set null,
  started_from_plan_session_id bigint references public.plan_sessions(id) on delete set null,
  session_type_key text not null,
  session_type_label text not null,
  start_snapshot jsonb not null,
  execution_data jsonb not null default '{}'::jsonb,
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workout_sessions_status_check
    check (status in ('in_progress', 'completed', 'abandoned')),
  constraint workout_sessions_completed_at_check
    check (
      (status = 'completed' and completed_at is not null)
      or
      (status in ('in_progress', 'abandoned') and completed_at is null)
    ),
  constraint workout_sessions_source_pair_check
    check (
      (source_template_id is null and source_template_version_id is null)
      or
      (source_template_id is not null and source_template_version_id is not null)
    ),
  constraint workout_sessions_session_type_key_check
    check (char_length(trim(session_type_key)) > 0),
  constraint workout_sessions_session_type_label_check
    check (char_length(trim(session_type_label)) > 0),
  constraint workout_sessions_session_type_key_matches_snapshot_check
    check (session_type_key = start_snapshot->>'sessionTypeKey'),
  constraint workout_sessions_session_type_label_matches_snapshot_check
    check (session_type_label = start_snapshot->>'sessionTypeLabel'),
  constraint workout_sessions_source_template_matches_snapshot_check
    check (coalesce(source_template_id::text, '') = coalesce(start_snapshot->'provenance'->>'sourceTemplateId', '')),
  constraint workout_sessions_source_template_version_matches_snapshot_check
    check (coalesce(source_template_version_id::text, '') = coalesce(start_snapshot->'provenance'->>'sourceTemplateVersionId', '')),
  constraint workout_sessions_execution_data_check
    check (jsonb_typeof(execution_data) = 'object'),
  constraint workout_sessions_summary_check
    check (jsonb_typeof(summary) = 'object'),
  constraint workout_sessions_snapshot_valid_check
    check (public.session_snapshot_is_valid(start_snapshot))
);

alter table public.planned_workouts
  add column if not exists plan_session_id bigint references public.plan_sessions(id) on delete set null;

alter table public.planned_workouts
  add column if not exists builder_session_type_key text;

alter table public.planned_workouts
  add column if not exists builder_session_type_label text;

alter table public.planned_workouts
  add column if not exists source_template_id uuid references public.templates(id) on delete set null;

alter table public.planned_workouts
  add column if not exists source_template_version_id uuid references public.template_versions(id) on delete set null;

alter table public.planned_workouts
  add column if not exists session_snapshot jsonb;

alter table public.planned_workouts
  add column if not exists materialization_hash text;

alter table public.planned_workouts
  add column if not exists is_current boolean not null default true;

alter table public.planned_workouts
  add column if not exists superseded_at timestamptz;

alter table public.planned_workouts
  add column if not exists superseded_by_planned_workout_id bigint references public.planned_workouts(id) on delete set null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_session_type_key_matches_snapshot_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_session_type_key_matches_snapshot_check
      check (
        plan_session_id is null
        or builder_session_type_key = session_snapshot->>'sessionTypeKey'
      );
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_session_type_label_matches_snapshot_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_session_type_label_matches_snapshot_check
      check (
        plan_session_id is null
        or builder_session_type_label = session_snapshot->>'sessionTypeLabel'
      );
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_source_template_matches_snapshot_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_source_template_matches_snapshot_check
      check (
        plan_session_id is null
        or coalesce(source_template_id::text, '') = coalesce(session_snapshot->'provenance'->>'sourceTemplateId', '')
      );
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_source_template_version_matches_snapshot_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_source_template_version_matches_snapshot_check
      check (
        plan_session_id is null
        or coalesce(source_template_version_id::text, '') = coalesce(session_snapshot->'provenance'->>'sourceTemplateVersionId', '')
      );
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_canonical_snapshot_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_canonical_snapshot_check
      check (
        plan_session_id is null
        or (
          session_snapshot is not null
          and builder_session_type_key is not null
          and builder_session_type_label is not null
          and public.session_snapshot_is_valid(session_snapshot)
        )
      );
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_superseded_state_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_superseded_state_check
      check (superseded_at is null or is_current = false);
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_source_pair_check'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_source_pair_check
      check (
        (source_template_id is null and source_template_version_id is null)
        or
        (source_template_id is not null and source_template_version_id is not null)
      );
  end if;
end
$$;

create index if not exists templates_origin_lifecycle_idx
  on public.templates (origin, lifecycle_state);

create index if not exists templates_owner_lifecycle_idx
  on public.templates (owner_user_id, lifecycle_state);

create index if not exists template_versions_template_id_version_number_idx
  on public.template_versions (template_id, version_number desc);

create unique index if not exists template_versions_template_id_id_uniq
  on public.template_versions (template_id, id);

create index if not exists plan_sessions_plan_relative_day_idx
  on public.plan_sessions (plan_id, relative_day);

create index if not exists plan_sessions_source_template_idx
  on public.plan_sessions (source_template_id);

create unique index if not exists planned_workouts_current_plan_session_uniq
  on public.planned_workouts (plan_session_id)
  where plan_session_id is not null and is_current = true;

create index if not exists planned_workouts_program_scheduled_date_idx
  on public.planned_workouts (program_id, scheduled_date);

create index if not exists workout_sessions_user_status_started_idx
  on public.workout_sessions (user_id, status, started_at desc);

create index if not exists workout_sessions_planned_workout_idx
  on public.workout_sessions (planned_workout_id);

create index if not exists workout_sessions_started_from_plan_session_idx
  on public.workout_sessions (started_from_plan_session_id);

drop index if exists public.workout_sessions_planned_workout_in_progress_uniq;

create unique index if not exists workout_sessions_planned_workout_uniq
  on public.workout_sessions (planned_workout_id)
  where planned_workout_id is not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'template_versions_duplicated_from_pair_fk'
      and conrelid = 'public.template_versions'::regclass
  ) then
    alter table public.template_versions
      add constraint template_versions_duplicated_from_pair_fk
      foreign key (duplicated_from_template_id, duplicated_from_version_id)
      references public.template_versions (template_id, id)
      on delete set null;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'plan_sessions_source_template_pair_fk'
      and conrelid = 'public.plan_sessions'::regclass
  ) then
    alter table public.plan_sessions
      add constraint plan_sessions_source_template_pair_fk
      foreign key (source_template_id, source_template_version_id)
      references public.template_versions (template_id, id)
      on delete restrict;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'plan_sessions_detached_template_pair_fk'
      and conrelid = 'public.plan_sessions'::regclass
  ) then
    alter table public.plan_sessions
      add constraint plan_sessions_detached_template_pair_fk
      foreign key (source_template_id, detached_from_template_version_id)
      references public.template_versions (template_id, id)
      on delete restrict;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workouts_source_template_pair_fk'
      and conrelid = 'public.planned_workouts'::regclass
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_source_template_pair_fk
      foreign key (source_template_id, source_template_version_id)
      references public.template_versions (template_id, id)
      on delete restrict;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'workout_sessions_source_template_pair_fk'
      and conrelid = 'public.workout_sessions'::regclass
  ) then
    alter table public.workout_sessions
      add constraint workout_sessions_source_template_pair_fk
      foreign key (source_template_id, source_template_version_id)
      references public.template_versions (template_id, id)
      on delete restrict;
  end if;
end
$$;

drop trigger if exists templates_set_updated_at on public.templates;
create trigger templates_set_updated_at
before update on public.templates
for each row execute function public.update_updated_at_column();

drop trigger if exists templates_latest_version_matches_template on public.templates;
create trigger templates_latest_version_matches_template
before insert or update on public.templates
for each row execute function public.validate_template_latest_version();

drop trigger if exists user_template_preferences_set_updated_at on public.user_template_preferences;
create trigger user_template_preferences_set_updated_at
before update on public.user_template_preferences
for each row execute function public.update_updated_at_column();

drop trigger if exists plan_sessions_set_updated_at on public.plan_sessions;
create trigger plan_sessions_set_updated_at
before update on public.plan_sessions
for each row execute function public.update_updated_at_column();

drop trigger if exists workout_sessions_set_updated_at on public.workout_sessions;
create trigger workout_sessions_set_updated_at
before update on public.workout_sessions
for each row execute function public.update_updated_at_column();

drop trigger if exists template_versions_no_mutation on public.template_versions;
create trigger template_versions_no_mutation
before update or delete on public.template_versions
for each row execute function public.prevent_template_version_mutation();

grant select, insert, update on table public.templates to authenticated;
grant select, insert on table public.template_versions to authenticated;
grant select, insert, update, delete on table public.user_template_preferences to authenticated;
grant select, insert, update, delete on table public.plan_sessions to authenticated;
revoke all on table public.planned_workouts from authenticated;
grant select on table public.planned_workouts to authenticated;
grant select, insert, update on table public.workout_sessions to authenticated;

grant all on table public.templates to service_role;
grant all on table public.template_versions to service_role;
grant all on table public.user_template_preferences to service_role;
grant all on table public.plan_sessions to service_role;
grant all on table public.planned_workouts to service_role;
grant all on table public.workout_sessions to service_role;

grant usage, select on sequence public.plan_sessions_id_seq to authenticated;
grant usage, select on sequence public.workout_sessions_id_seq to authenticated;
grant all on sequence public.plan_sessions_id_seq to service_role;
grant all on sequence public.workout_sessions_id_seq to service_role;

do $$
begin
  if to_regclass('public.planned_workouts_id_seq') is not null then
    execute 'revoke all on sequence public.planned_workouts_id_seq from authenticated';
    execute 'grant all on sequence public.planned_workouts_id_seq to service_role';
  end if;
end
$$;

alter table public.templates enable row level security;
alter table public.template_versions enable row level security;
alter table public.user_template_preferences enable row level security;
alter table public.plan_sessions enable row level security;
alter table public.planned_workouts enable row level security;
alter table public.workout_sessions enable row level security;

drop policy if exists templates_select_visible on public.templates;
create policy templates_select_visible
  on public.templates
  for select
  to authenticated
  using (
    origin = 'system'
    or owner_user_id = auth.uid()
    or public.is_admin(auth.uid())
  );

drop policy if exists templates_insert_owned_or_admin on public.templates;
create policy templates_insert_owned_or_admin
  on public.templates
  for insert
  to authenticated
  with check (
    (origin = 'user' and owner_user_id = auth.uid())
    or
    (origin = 'system' and owner_user_id is null and public.is_admin(auth.uid()))
  );

drop policy if exists templates_update_owned_or_admin on public.templates;
create policy templates_update_owned_or_admin
  on public.templates
  for update
  to authenticated
  using (
    (origin = 'user' and owner_user_id = auth.uid())
    or
    public.is_admin(auth.uid())
  )
  with check (
    (origin = 'user' and owner_user_id = auth.uid())
    or
    (origin = 'system' and owner_user_id is null and public.is_admin(auth.uid()))
  );

drop policy if exists template_versions_select_readable on public.template_versions;
create policy template_versions_select_readable
  on public.template_versions
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.templates t
      where t.id = template_versions.template_id
        and (
          t.origin = 'system'
          or t.owner_user_id = auth.uid()
          or public.is_admin(auth.uid())
        )
    )
  );

drop policy if exists template_versions_insert_owned_or_admin on public.template_versions;
create policy template_versions_insert_owned_or_admin
  on public.template_versions
  for insert
  to authenticated
  with check (
    (created_by_user_id is null or created_by_user_id = auth.uid() or public.is_admin(auth.uid()))
    and
    exists (
      select 1
      from public.templates t
      where t.id = template_versions.template_id
        and (
          (t.origin = 'user' and t.owner_user_id = auth.uid())
          or public.is_admin(auth.uid())
        )
    )
  );

drop policy if exists user_template_preferences_own on public.user_template_preferences;
create policy user_template_preferences_own
  on public.user_template_preferences
  to authenticated
  using (
    user_id = auth.uid()
    and exists (
      select 1
      from public.templates t
      where t.id = user_template_preferences.template_id
        and (
          t.origin = 'system'
          or t.owner_user_id = auth.uid()
          or public.is_admin(auth.uid())
        )
    )
  )
  with check (
    user_id = auth.uid()
    and exists (
      select 1
      from public.templates t
      where t.id = user_template_preferences.template_id
        and (
          t.origin = 'system'
          or t.owner_user_id = auth.uid()
          or public.is_admin(auth.uid())
        )
    )
  );

drop policy if exists plan_sessions_manage_own on public.plan_sessions;
create policy plan_sessions_manage_own
  on public.plan_sessions
  to authenticated
  using (
    exists (
      select 1
      from public.training_programs tp
      where tp.id = plan_sessions.plan_id
        and tp.user_id = auth.uid()
    )
    and (
      plan_sessions.source_template_id is null
      or exists (
        select 1
        from public.templates t
        join public.template_versions tv
          on tv.template_id = t.id
         and tv.id = plan_sessions.source_template_version_id
        where t.id = plan_sessions.source_template_id
          and (
            t.origin = 'system'
            or t.owner_user_id = auth.uid()
            or public.is_admin(auth.uid())
          )
      )
    )
  )
  with check (
    exists (
      select 1
      from public.training_programs tp
      where tp.id = plan_sessions.plan_id
        and tp.user_id = auth.uid()
    )
    and (
      plan_sessions.source_template_id is null
      or exists (
        select 1
        from public.templates t
        join public.template_versions tv
          on tv.template_id = t.id
         and tv.id = plan_sessions.source_template_version_id
        where t.id = plan_sessions.source_template_id
          and (
            t.origin = 'system'
            or t.owner_user_id = auth.uid()
            or public.is_admin(auth.uid())
          )
      )
    )
  );

drop policy if exists workout_sessions_manage_own on public.workout_sessions;
create policy workout_sessions_manage_own
  on public.workout_sessions
  to authenticated
  using (
    user_id = auth.uid()
    and (
      planned_workout_id is null
      or exists (
        select 1
        from public.planned_workouts pw
        where pw.id = workout_sessions.planned_workout_id
          and pw.user_id = auth.uid()
      )
    )
    and (
      started_from_plan_session_id is null
      or exists (
        select 1
        from public.plan_sessions ps
        join public.training_programs tp
          on tp.id = ps.plan_id
        where ps.id = workout_sessions.started_from_plan_session_id
          and tp.user_id = auth.uid()
      )
    )
    and (
      source_template_id is null
      or exists (
        select 1
        from public.templates t
        join public.template_versions tv
          on tv.template_id = t.id
         and tv.id = workout_sessions.source_template_version_id
        where t.id = workout_sessions.source_template_id
          and (
            t.origin = 'system'
            or t.owner_user_id = auth.uid()
            or public.is_admin(auth.uid())
          )
      )
    )
  )
  with check (
    user_id = auth.uid()
    and (
      planned_workout_id is null
      or exists (
        select 1
        from public.planned_workouts pw
        where pw.id = workout_sessions.planned_workout_id
          and pw.user_id = auth.uid()
      )
    )
    and (
      started_from_plan_session_id is null
      or exists (
        select 1
        from public.plan_sessions ps
        join public.training_programs tp
          on tp.id = ps.plan_id
        where ps.id = workout_sessions.started_from_plan_session_id
          and tp.user_id = auth.uid()
      )
    )
    and (
      source_template_id is null
      or exists (
        select 1
        from public.templates t
        join public.template_versions tv
          on tv.template_id = t.id
         and tv.id = workout_sessions.source_template_version_id
        where t.id = workout_sessions.source_template_id
          and (
            t.origin = 'system'
            or t.owner_user_id = auth.uid()
            or public.is_admin(auth.uid())
          )
      )
    )
  );

drop policy if exists "Users manage own planned_workouts" on public.planned_workouts;
drop policy if exists planned_workouts_select_own on public.planned_workouts;
create policy planned_workouts_select_own
  on public.planned_workouts
  for select
  to authenticated
  using (
    auth.uid() = user_id
  );

insert into public.templates (id, owner_user_id, origin, lifecycle_state, latest_version_id)
values
  ('11111111-1111-4111-8111-111111111111', null, 'system', 'active', null),
  ('11111111-1111-4111-8111-111111111121', null, 'system', 'active', null),
  ('11111111-1111-4111-8111-111111111131', null, 'system', 'active', null),
  ('11111111-1111-4111-8111-111111111141', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222211', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222221', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222231', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222241', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222251', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222261', null, 'system', 'active', null),
  ('22222222-2222-4222-8222-222222222271', null, 'system', 'active', null)
on conflict (id) do nothing;

insert into public.template_versions (
  id,
  template_id,
  version_number,
  template_kind,
  template_type,
  content_type,
  content_subtype,
  session_type_key,
  session_type_label,
  name,
  description,
  default_phase,
  default_duration_minutes,
  tags,
  icon_key,
  accent_color,
  content
)
values
  (
    '11111111-1111-4111-8111-111111111112',
    '11111111-1111-4111-8111-111111111111',
    1,
    'workout',
    'strength',
    'strength_v1',
    'full_body',
    'strength.full_body',
    'Strength: Full Body',
    'Strength',
    'General full-body strength session template.',
    'Base',
    60,
    '["strength","full body"]'::jsonb,
    'Dumbbell',
    '#EF4444',
    '{"blocks":[{"id":"main","orderIndex":0,"label":"Main Block","exercises":[]}]}'::jsonb
  ),
  (
    '11111111-1111-4111-8111-111111111122',
    '11111111-1111-4111-8111-111111111121',
    1,
    'workout',
    'run',
    'protocol_v1',
    'easy_run',
    'run.easy',
    'Cardio: Easy Run',
    'Run',
    'General running session template.',
    'Base',
    45,
    '["run","cardio"]'::jsonb,
    'Footprints',
    '#22C55E',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Easy Run: 45 min :Z2 — Conversational pace.","notes":""}]}'::jsonb
  ),
  (
    '11111111-1111-4111-8111-111111111132',
    '11111111-1111-4111-8111-111111111131',
    1,
    'workout',
    'ride',
    'protocol_v1',
    'bike',
    'ride.endurance',
    'Cardio: Bike',
    'Ride',
    'General cycling session template.',
    'Base',
    60,
    '["bike","cardio"]'::jsonb,
    'Bike',
    '#F59E0B',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Bike: 60 min @ Z2 — Smooth aerobic pace.","notes":""}]}'::jsonb
  ),
  (
    '11111111-1111-4111-8111-111111111142',
    '11111111-1111-4111-8111-111111111141',
    1,
    'workout',
    'swim',
    'protocol_v1',
    'swim',
    'swim.endurance',
    'Cardio: Swim',
    'Swim',
    'General swim session template.',
    'Base',
    45,
    '["swim","cardio"]'::jsonb,
    'Waves',
    '#06B6D4',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Swim: 45 min @ easy effort.","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222212',
    '22222222-2222-4222-8222-222222222211',
    1,
    'recovery',
    'mobility',
    'protocol_v1',
    'mobility',
    'recovery.mobility',
    'Recovery: Mobility',
    'Mobility Reset',
    '10–20 min hips, ankles, t-spine, and shoulders.',
    'Recovery',
    15,
    '["hips","ankles","t-spine","shoulders"]'::jsonb,
    'Waves',
    '#8B5CF6',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"warmup","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Warmup: 5 min easy movement","notes":""},{"id":"step-1","stepOrder":1,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 10 min mobility flow","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    '22222222-2222-4222-8222-222222222221',
    1,
    'recovery',
    'activation',
    'protocol_v1',
    'activation',
    'recovery.activation',
    'Recovery: Activation',
    'Prehab / Activation',
    '10–15 min band work, glutes, core, rotator cuff, foot/ankle.',
    'Recovery',
    15,
    '["band work","glutes","core","rotator cuff","foot","ankle"]'::jsonb,
    'Dumbbell',
    '#A855F7',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"warmup","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Warmup: 3 min easy prep","notes":""},{"id":"step-1","stepOrder":1,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 12 min activation circuit","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222232',
    '22222222-2222-4222-8222-222222222231',
    1,
    'recovery',
    'active_recovery',
    'protocol_v1',
    'active_recovery',
    'recovery.active',
    'Recovery: Active',
    'Active Recovery',
    '20–40 min walk, easy spin, row, or very easy jog.',
    'Recovery',
    30,
    '["walk","spin","row","easy jog"]'::jsonb,
    'Footprints',
    '#7C3AED',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 30 min @ Z1 — Keep the effort conversational and restorative.","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222242',
    '22222222-2222-4222-8222-222222222241',
    1,
    'recovery',
    'breathwork',
    'protocol_v1',
    'breathwork',
    'recovery.breathwork',
    'Recovery: Breathwork',
    'Breathwork / Downshift',
    '5–10 min parasympathetic reset, cooldown, or pre-sleep downshift.',
    'Recovery',
    10,
    '["parasympathetic","cooldown","sleep"]'::jsonb,
    'Wind',
    '#9333EA',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 10 min nasal breathing / downshift work.","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222252',
    '22222222-2222-4222-8222-222222222251',
    1,
    'recovery',
    'heat',
    'protocol_v1',
    'heat',
    'recovery.heat',
    'Recovery: Heat',
    'Sauna / Heat',
    '10–20 min simple timer-based heat exposure.',
    'Recovery',
    15,
    '["sauna","heat"]'::jsonb,
    'BookOpen',
    '#C084FC',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 15 min heat exposure","notes":""},{"id":"step-1","stepOrder":1,"stepType":"cooldown","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Cooldown: 5 min easy recovery","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222262',
    '22222222-2222-4222-8222-222222222261',
    1,
    'recovery',
    'compression',
    'protocol_v1',
    'compression',
    'recovery.compression',
    'Recovery: Compression',
    'Compression / Elevation',
    '15–30 min legs up, boots, or passive recovery.',
    'Recovery',
    20,
    '["legs up","boots","passive recovery"]'::jsonb,
    'BookOpen',
    '#6D28D9',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 20 min compression / elevation","notes":""}]}'::jsonb
  ),
  (
    '22222222-2222-4222-8222-222222222272',
    '22222222-2222-4222-8222-222222222271',
    1,
    'recovery',
    'soft_tissue',
    'protocol_v1',
    'soft_tissue',
    'recovery.soft_tissue',
    'Recovery: Soft Tissue',
    'Massage / Soft Tissue',
    '10–30 min massage gun, lacrosse ball, foam roll, or manual therapy.',
    'Recovery',
    20,
    '["massage gun","lacrosse ball","foam roll","manual therapy"]'::jsonb,
    'BookOpen',
    '#7E22CE',
    '{"steps":[{"id":"step-0","stepOrder":0,"stepType":"active","durationType":"open","durationValue":null,"targetType":"open","targetValue":null,"repeatCount":null,"repeatGroup":null,"description":"Work: 20 min soft tissue work","notes":""}]}'::jsonb
  )
on conflict (id) do nothing;

update public.templates t
set latest_version_id = seeded.version_id
from (
  values
    ('11111111-1111-4111-8111-111111111111'::uuid, '11111111-1111-4111-8111-111111111112'::uuid),
    ('11111111-1111-4111-8111-111111111121'::uuid, '11111111-1111-4111-8111-111111111122'::uuid),
    ('11111111-1111-4111-8111-111111111131'::uuid, '11111111-1111-4111-8111-111111111132'::uuid),
    ('11111111-1111-4111-8111-111111111141'::uuid, '11111111-1111-4111-8111-111111111142'::uuid),
    ('22222222-2222-4222-8222-222222222211'::uuid, '22222222-2222-4222-8222-222222222212'::uuid),
    ('22222222-2222-4222-8222-222222222221'::uuid, '22222222-2222-4222-8222-222222222222'::uuid),
    ('22222222-2222-4222-8222-222222222231'::uuid, '22222222-2222-4222-8222-222222222232'::uuid),
    ('22222222-2222-4222-8222-222222222241'::uuid, '22222222-2222-4222-8222-222222222242'::uuid),
    ('22222222-2222-4222-8222-222222222251'::uuid, '22222222-2222-4222-8222-222222222252'::uuid),
    ('22222222-2222-4222-8222-222222222261'::uuid, '22222222-2222-4222-8222-222222222262'::uuid),
    ('22222222-2222-4222-8222-222222222271'::uuid, '22222222-2222-4222-8222-222222222272'::uuid)
) as seeded(template_id, version_id)
where t.id = seeded.template_id
  and t.latest_version_id is distinct from seeded.version_id;
