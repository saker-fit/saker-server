begin;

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

alter table public.planned_workout_steps
  add column if not exists distance_unit text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workout_steps_distance_unit_check'
      and conrelid = 'public.planned_workout_steps'::regclass
  ) then
    alter table public.planned_workout_steps
      add constraint planned_workout_steps_distance_unit_check
      check (
        distance_unit is null
        or distance_unit in ('mi', 'km', 'm', 'yd')
      );
  end if;
end $$;

create or replace function public.list_saker_planner_window(
  p_start_date date default current_date,
  p_days integer default 14
)
returns table (
  planned_workout_id bigint,
  effective_date date,
  name text,
  workout_type text,
  scheduled_date date,
  day_of_week smallint,
  sort_order integer,
  duration_minutes integer,
  target_distance_m double precision,
  target_pace_sec_per_km double precision,
  target_hr_zone smallint,
  is_completed boolean,
  is_skipped boolean,
  completed_workout_id bigint,
  completed_health_activity_id bigint,
  plan_session_id bigint,
  session_snapshot jsonb,
  steps jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous,
      coalesce(p_start_date, current_date) as start_date,
      least(greatest(coalesce(p_days, 14), 1), 31) as safe_days
  ),
  calendar_days as (
    select generated_day::date as effective_date
    from current_account
    cross join generate_series(
      current_account.start_date,
      current_account.start_date + (current_account.safe_days - 1),
      interval '1 day'
    ) as generated_day
  ),
  owned_plans as (
    select
      planned.*,
      coalesce(planned.scheduled_date, calendar_days.effective_date) as effective_date
    from current_account
    join public.planned_workouts planned
      on planned.user_id = current_account.user_id
    left join calendar_days
      on planned.scheduled_date is null
     and planned.day_of_week is not null
     and planned.day_of_week = extract(dow from calendar_days.effective_date)::smallint
    where current_account.user_id is not null
      and current_account.is_anonymous is false
      and planned.is_current is true
      and (
        (
          planned.scheduled_date is not null
          and planned.scheduled_date >= current_account.start_date
          and planned.scheduled_date < current_account.start_date + current_account.safe_days
        )
        or (
          planned.scheduled_date is null
          and calendar_days.effective_date is not null
          and (
            planned.program_id is null
            or exists (
              select 1
              from public.training_programs program
              where program.id = planned.program_id
                and program.user_id = current_account.user_id
                and program.is_active is true
            )
          )
        )
      )
  )
  select
    owned_plans.id as planned_workout_id,
    owned_plans.effective_date,
    owned_plans.name,
    owned_plans.workout_type,
    owned_plans.scheduled_date,
    owned_plans.day_of_week,
    owned_plans.sort_order,
    owned_plans.duration_minutes,
    owned_plans.target_distance_m,
    owned_plans.target_pace_sec_per_km,
    owned_plans.target_hr_zone,
    owned_plans.is_completed,
    owned_plans.is_skipped,
    owned_plans.completed_workout_id,
    owned_plans.completed_health_activity_id,
    owned_plans.plan_session_id,
    coalesce(owned_plans.session_snapshot, '{}'::jsonb) as session_snapshot,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', step.id,
            'step_order', step.step_order,
            'step_type', step.step_type::text,
            'duration_type', step.duration_type::text,
            'duration_value', step.duration_value,
            'distance_unit', step.distance_unit,
            'target_type', step.target_type::text,
            'target_value', step.target_value,
            'target_low', step.target_low,
            'target_high', step.target_high,
            'repeat_count', step.repeat_count,
            'repeat_group', step.repeat_group,
            'description', step.description,
            'notes', step.notes
          )
          order by step.step_order, step.id
        )
        from public.planned_workout_steps step
        where step.planned_workout_id = owned_plans.id
          and step.user_id = (select user_id from current_account)
      ),
      '[]'::jsonb
    ) as steps
  from owned_plans
  order by owned_plans.effective_date, owned_plans.sort_order, owned_plans.id;
$$;

revoke all on function public.list_saker_planner_window(date, integer) from public, anon;
grant execute on function public.list_saker_planner_window(date, integer) to authenticated;

commit;
