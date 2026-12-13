-- Make FIT imports durable and provide one atomic linking path for every
-- completed activity source used by the desktop Activities and Calendar pages.

begin;

alter table public.health_activities
  add column if not exists source text,
  add column if not exists fit_file_hash text;

create unique index if not exists health_activities_user_fit_file_hash_uniq
  on public.health_activities (user_id, fit_file_hash)
  where fit_file_hash is not null;

create unique index if not exists workouts_planned_workout_uniq
  on public.workouts (planned_workout_id)
  where planned_workout_id is not null;

create index if not exists planned_workouts_user_current_date_idx
  on public.planned_workouts (user_id, scheduled_date, sort_order)
  where is_current = true;

do $constraints$
begin
  if not exists (
    select 1
      from pg_catalog.pg_constraint
     where conrelid = 'public.planned_workouts'::regclass
       and conname = 'planned_workouts_single_direct_activity_check'
  ) then
    alter table public.planned_workouts
      add constraint planned_workouts_single_direct_activity_check
      check (
        num_nonnulls(
          completed_workout_id,
          completed_health_activity_id
        ) <= 1
      )
      not valid;
  end if;
end;
$constraints$;

alter table public.planned_workouts
  validate constraint planned_workouts_single_direct_activity_check;

create or replace function public.link_completed_activity_to_plan(
  p_activity_source text,
  p_activity_id bigint,
  p_planned_workout_id bigint default null,
  p_allow_reassign boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  _caller uuid := auth.uid();
  _source_plan_id bigint;
  _target public.planned_workouts%rowtype;
  _target_session_id bigint;
  _activity_title text;
  _activity_date date;
  _profile_timezone text;
  _conflict_source text;
  _conflict_id bigint;
begin
  if _caller is null then
    raise exception 'Not authenticated.';
  end if;

  if p_activity_source not in (
    'health_activity',
    'logged_workout',
    'saker_workout'
  ) then
    raise exception 'Unsupported activity source.';
  end if;

  select coalesce(nullif(trim(up.timezone), ''), 'UTC')
    into _profile_timezone
    from public.user_profiles up
   where up.id = _caller;
  _profile_timezone := coalesce(_profile_timezone, 'UTC');
  if not exists (
    select 1
      from pg_catalog.pg_timezone_names zones
     where zones.name = _profile_timezone
  ) then
    _profile_timezone := 'UTC';
  end if;

  if p_activity_source = 'health_activity' then
    select coalesce(nullif(trim(ha.name), ''), nullif(trim(ha.activity_type), ''), 'Activity'),
           (ha.start_time at time zone _profile_timezone)::date,
           pw.id
      into _activity_title, _activity_date, _source_plan_id
      from public.health_activities ha
      left join public.planned_workouts pw
        on pw.completed_health_activity_id = ha.id
       and pw.user_id = _caller
     where ha.id = p_activity_id
       and ha.user_id = _caller
     limit 1
     for update of ha;
  elsif p_activity_source = 'logged_workout' then
    select coalesce(nullif(trim(w.name), ''), 'Strength workout'),
           coalesce(
             w.workout_date,
             (w.logged_at at time zone _profile_timezone)::date
           ),
           coalesce(w.planned_workout_id, pw.id)
      into _activity_title, _activity_date, _source_plan_id
      from public.workouts w
      left join public.planned_workouts pw
        on pw.completed_workout_id = w.id
       and pw.user_id = _caller
     where w.id = p_activity_id
       and w.user_id = _caller
     limit 1
     for update of w;
  else
    select coalesce(
             nullif(trim(ws.start_snapshot->'display'->>'name'), ''),
             nullif(trim(ws.session_type_label), ''),
             'Saker workout'
           ),
           (ws.completed_at at time zone _profile_timezone)::date,
           ws.planned_workout_id
      into _activity_title, _activity_date, _source_plan_id
      from public.workout_sessions ws
     where ws.id = p_activity_id
       and ws.user_id = _caller
       and ws.status = 'completed'
     limit 1
     for update of ws;
  end if;

  if _activity_title is null then
    raise exception 'Completed activity not found.';
  end if;

  if p_planned_workout_id is null then
    if p_activity_source = 'health_activity' then
      update public.planned_workouts
         set completed_health_activity_id = null,
             updated_at = now()
       where user_id = _caller
         and completed_health_activity_id = p_activity_id;
    elsif p_activity_source = 'logged_workout' then
      update public.planned_workouts
         set completed_workout_id = null,
             updated_at = now()
       where user_id = _caller
         and completed_workout_id = p_activity_id;
      update public.workouts
         set planned_workout_id = null
       where id = p_activity_id
         and user_id = _caller;
    else
      update public.workout_sessions
         set planned_workout_id = null,
             updated_at = now()
       where id = p_activity_id
         and user_id = _caller;
    end if;

    if _source_plan_id is not null then
      update public.planned_workouts pw
         set is_completed = (
               pw.completed_workout_id is not null
               or pw.completed_health_activity_id is not null
               or exists (
                 select 1
                   from public.workout_sessions ws
                  where ws.planned_workout_id = pw.id
                    and ws.user_id = _caller
                    and ws.status = 'completed'
               )
             ),
             updated_at = now()
       where pw.id = _source_plan_id
         and pw.user_id = _caller;
    end if;

    return jsonb_build_object(
      'linked', false,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'previous_planned_workout_id', _source_plan_id
    );
  end if;

  select *
    into _target
    from public.planned_workouts pw
   where pw.id = p_planned_workout_id
     and pw.user_id = _caller
     and pw.is_current = true
   for update;

  if _target.id is null then
    raise exception 'Planned workout not found.';
  end if;

  if _target.scheduled_date is distinct from _activity_date then
    raise exception 'Activity and planned workout must be on the same day.';
  end if;

  select ws.id
    into _target_session_id
    from public.workout_sessions ws
   where ws.planned_workout_id = _target.id
     and ws.user_id = _caller
     and ws.status = 'completed'
   limit 1
   for update;

  if p_activity_source = 'health_activity'
     and _target.completed_health_activity_id = p_activity_id
     and _target.completed_workout_id is null
     and _target_session_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  elsif p_activity_source = 'logged_workout'
     and _target.completed_workout_id = p_activity_id
     and _target.completed_health_activity_id is null
     and _target_session_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  elsif p_activity_source = 'saker_workout'
     and _target_session_id = p_activity_id
     and _target.completed_workout_id is null
     and _target.completed_health_activity_id is null then
    return jsonb_build_object(
      'linked', true,
      'activity_source', p_activity_source,
      'activity_id', p_activity_id,
      'planned_workout_id', _target.id
    );
  end if;

  if _target.completed_health_activity_id is not null then
    _conflict_source := 'health_activity';
    _conflict_id := _target.completed_health_activity_id;
  elsif _target.completed_workout_id is not null then
    _conflict_source := 'logged_workout';
    _conflict_id := _target.completed_workout_id;
  elsif _target_session_id is not null then
    _conflict_source := 'saker_workout';
    _conflict_id := _target_session_id;
  end if;

  if _conflict_id is not null and not p_allow_reassign then
    return jsonb_build_object(
      'linked', false,
      'requires_confirmation', true,
      'planned_workout_id', _target.id,
      'conflicting_activity_source', _conflict_source,
      'conflicting_activity_id', _conflict_id
    );
  end if;

  -- Clear the target first so unique constraints cannot race the reassignment.
  update public.workouts
     set planned_workout_id = null
   where user_id = _caller
     and planned_workout_id = _target.id;

  update public.workout_sessions
     set planned_workout_id = null,
         updated_at = now()
   where user_id = _caller
     and planned_workout_id = _target.id;

  update public.planned_workouts
     set completed_workout_id = null,
         completed_health_activity_id = null,
         updated_at = now()
   where id = _target.id
     and user_id = _caller;

  -- Detach this activity from its previous plan before attaching the new plan.
  if p_activity_source = 'health_activity' then
    update public.planned_workouts
       set completed_health_activity_id = null,
           updated_at = now()
     where user_id = _caller
       and completed_health_activity_id = p_activity_id;
  elsif p_activity_source = 'logged_workout' then
    update public.planned_workouts
       set completed_workout_id = null,
           updated_at = now()
     where user_id = _caller
       and completed_workout_id = p_activity_id;
    update public.workouts
       set planned_workout_id = null
     where id = p_activity_id
       and user_id = _caller;
  else
    update public.workout_sessions
       set planned_workout_id = null,
           updated_at = now()
     where id = p_activity_id
       and user_id = _caller;
  end if;

  if _source_plan_id is not null and _source_plan_id <> _target.id then
    update public.planned_workouts pw
       set is_completed = (
             pw.completed_workout_id is not null
             or pw.completed_health_activity_id is not null
             or exists (
               select 1
                 from public.workout_sessions ws
                where ws.planned_workout_id = pw.id
                  and ws.user_id = _caller
                  and ws.status = 'completed'
             )
           ),
           updated_at = now()
     where pw.id = _source_plan_id
       and pw.user_id = _caller;
  end if;

  if p_activity_source = 'health_activity' then
    update public.planned_workouts
       set completed_health_activity_id = p_activity_id,
           is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
  elsif p_activity_source = 'logged_workout' then
    update public.planned_workouts
       set completed_workout_id = p_activity_id,
           is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
    update public.workouts
       set planned_workout_id = _target.id
     where id = p_activity_id
       and user_id = _caller;
  else
    update public.workout_sessions
       set planned_workout_id = _target.id,
           updated_at = now()
     where id = p_activity_id
       and user_id = _caller;
    update public.planned_workouts
       set is_completed = true,
           is_skipped = false,
           updated_at = now()
     where id = _target.id
       and user_id = _caller;
  end if;

  return jsonb_build_object(
    'linked', true,
    'activity_source', p_activity_source,
    'activity_id', p_activity_id,
    'planned_workout_id', _target.id,
    'replaced_activity_source', _conflict_source,
    'replaced_activity_id', _conflict_id,
    'previous_planned_workout_id', _source_plan_id
  );
end;
$$;

comment on function public.link_completed_activity_to_plan(text, bigint, bigint, boolean) is
  'Atomically links, reassigns, or unlinks one caller-owned completed activity and one same-day current planned workout.';

revoke all on function public.link_completed_activity_to_plan(text, bigint, bigint, boolean) from public;
revoke all on function public.link_completed_activity_to_plan(text, bigint, bigint, boolean) from anon;
grant execute on function public.link_completed_activity_to_plan(text, bigint, bigint, boolean)
  to authenticated, service_role;

commit;
