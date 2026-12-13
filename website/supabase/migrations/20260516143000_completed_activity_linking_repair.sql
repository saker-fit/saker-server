-- Completed activity linking repair across builder, mobile, and Saker Connect.
-- Keeps the public complete_planned_workout(bigint, bigint, bigint) signature stable.

begin;

alter table public.workouts
  add column if not exists planned_workout_id bigint
    references public.planned_workouts(id) on delete set null;

alter table public.planned_workouts
  add column if not exists is_current boolean not null default true,
  add column if not exists superseded_at timestamptz null,
  add column if not exists superseded_by_planned_workout_id bigint
    references public.planned_workouts(id) on delete set null;

create index if not exists idx_workouts_planned_workout_id
  on public.workouts (user_id, planned_workout_id)
  where planned_workout_id is not null;

create unique index if not exists uq_planned_workouts_completed_workout_id
  on public.planned_workouts (completed_workout_id)
  where completed_workout_id is not null;

create unique index if not exists uq_planned_workouts_completed_health_activity_id
  on public.planned_workouts (completed_health_activity_id)
  where completed_health_activity_id is not null;

create unique index if not exists planned_workouts_current_plan_session_uniq
  on public.planned_workouts (plan_session_id)
  where plan_session_id is not null and is_current = true;

drop function if exists public.complete_planned_workout(bigint, bigint, bigint);

create or replace function public.complete_planned_workout(
  p_planned_workout_id bigint,
  p_completed_workout_id bigint default null,
  p_completed_health_activity_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  _caller uuid := auth.uid();
  _requested public.planned_workouts%rowtype;
  _target public.planned_workouts%rowtype;
  _lineage_ids bigint[] := array[]::bigint[];
  _target_id bigint;
  _conflicting_planned_workout_id bigint;
  _completed_workout_planned_id bigint;
begin
  if _caller is null then
    raise exception 'Not authenticated.';
  end if;

  select *
    into _requested
    from public.planned_workouts pw
   where pw.id = p_planned_workout_id
     and pw.user_id = _caller
   for update;

  if _requested.id is null then
    raise exception 'Planned workout not found.';
  end if;

  with recursive lineage as (
    select pw.id,
           pw.superseded_by_planned_workout_id,
           pw.is_current,
           0 as depth
      from public.planned_workouts pw
     where pw.id = _requested.id
       and pw.user_id = _caller
    union all
    select next_pw.id,
           next_pw.superseded_by_planned_workout_id,
           next_pw.is_current,
           lineage.depth + 1
      from public.planned_workouts next_pw
      join lineage
        on next_pw.id = lineage.superseded_by_planned_workout_id
     where next_pw.user_id = _caller
       and lineage.depth < 20
  )
  select coalesce(array_agg(id order by depth), array[]::bigint[]),
         (array_agg(id order by depth desc) filter (where is_current is true))[1]
    into _lineage_ids, _target_id
    from lineage;

  _target_id := coalesce(_target_id, _requested.id);

  select *
    into _target
    from public.planned_workouts pw
   where pw.id = _target_id
     and pw.user_id = _caller
   for update;

  if _target.id is null then
    raise exception 'Planned workout not found.';
  end if;

  if p_completed_workout_id is not null then
    select w.planned_workout_id
      into _completed_workout_planned_id
      from public.workouts w
     where w.id = p_completed_workout_id
       and w.user_id = _caller;
    if not found then
      raise exception 'Completed workout not found.';
    end if;

    if _completed_workout_planned_id is not null
       and _completed_workout_planned_id <> _target.id
       and not (_completed_workout_planned_id = any(_lineage_ids)) then
      raise exception
        'Completed workout % is already attached to planned workout %.',
        p_completed_workout_id,
        _completed_workout_planned_id
        using errcode = '23505';
    end if;

    select pw.id
      into _conflicting_planned_workout_id
      from public.planned_workouts pw
     where pw.completed_workout_id = p_completed_workout_id
       and pw.id <> _target.id
     limit 1
     for update;

    if _conflicting_planned_workout_id is not null
       and not (_conflicting_planned_workout_id = any(_lineage_ids)) then
      raise exception
        'Completed workout % is already linked to planned workout %.',
        p_completed_workout_id,
        _conflicting_planned_workout_id
        using errcode = '23505';
    end if;

    if _target.completed_workout_id is not null
       and _target.completed_workout_id <> p_completed_workout_id then
      raise exception
        'Planned workout % is already linked to workout %.',
        _target.id,
        _target.completed_workout_id
        using errcode = '23505';
    end if;

    if _conflicting_planned_workout_id is not null
       and _conflicting_planned_workout_id <> _target.id then
      update public.planned_workouts
         set completed_workout_id = null,
             updated_at = now()
       where id = _conflicting_planned_workout_id
         and user_id = _caller
         and completed_workout_id = p_completed_workout_id;
    end if;
  end if;

  _conflicting_planned_workout_id := null;

  if p_completed_health_activity_id is not null then
    perform 1
      from public.health_activities ha
     where ha.id = p_completed_health_activity_id
       and ha.user_id = _caller;
    if not found then
      raise exception 'Completed health activity not found.';
    end if;

    select pw.id
      into _conflicting_planned_workout_id
      from public.planned_workouts pw
     where pw.completed_health_activity_id = p_completed_health_activity_id
       and pw.id <> _target.id
     limit 1
     for update;

    if _conflicting_planned_workout_id is not null
       and not (_conflicting_planned_workout_id = any(_lineage_ids)) then
      raise exception
        'Completed health activity % is already linked to planned workout %.',
        p_completed_health_activity_id,
        _conflicting_planned_workout_id
        using errcode = '23505';
    end if;

    if _target.completed_health_activity_id is not null
       and _target.completed_health_activity_id <> p_completed_health_activity_id then
      raise exception
        'Planned workout % is already linked to health activity %.',
        _target.id,
        _target.completed_health_activity_id
        using errcode = '23505';
    end if;

    if _conflicting_planned_workout_id is not null
       and _conflicting_planned_workout_id <> _target.id then
      update public.planned_workouts
         set completed_health_activity_id = null,
             updated_at = now()
       where id = _conflicting_planned_workout_id
         and user_id = _caller
         and completed_health_activity_id = p_completed_health_activity_id;
    end if;
  end if;

  update public.planned_workouts
     set is_completed = true,
         is_skipped = false,
         completed_workout_id = coalesce(
           p_completed_workout_id,
           completed_workout_id
         ),
         completed_health_activity_id = coalesce(
           p_completed_health_activity_id,
           completed_health_activity_id
         ),
         updated_at = now()
   where id = _target.id
     and user_id = _caller
   returning *
    into _target;

  if p_completed_workout_id is not null then
    update public.workouts
       set planned_workout_id = _target.id
     where id = p_completed_workout_id
       and user_id = _caller
       and (
         planned_workout_id is null
         or planned_workout_id = any(_lineage_ids)
       );
  end if;

  return jsonb_build_object(
    'planned_workout_id', _target.id,
    'requested_planned_workout_id', _requested.id,
    'is_completed', _target.is_completed,
    'is_skipped', _target.is_skipped,
    'completed_workout_id', _target.completed_workout_id,
    'completed_health_activity_id', _target.completed_health_activity_id,
    'repaired_from_superseded', _target.id <> _requested.id
  );
end;
$$;

comment on function public.complete_planned_workout(bigint, bigint, bigint) is
  'Completes a caller-owned planned workout and safely repairs same-lineage stale activity links without changing the public RPC signature.';

revoke all on function public.complete_planned_workout(bigint, bigint, bigint) from public;
revoke all on function public.complete_planned_workout(bigint, bigint, bigint) from anon;
grant execute on function public.complete_planned_workout(bigint, bigint, bigint) to authenticated, service_role;

commit;
