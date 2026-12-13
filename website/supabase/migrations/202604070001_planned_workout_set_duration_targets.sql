alter table public.planned_workout_sets
add column if not exists target_duration_seconds integer;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workout_sets_target_duration_seconds_check'
  ) then
    alter table public.planned_workout_sets
    add constraint planned_workout_sets_target_duration_seconds_check
    check (
      target_duration_seconds is null
      or target_duration_seconds >= 0
    );
  end if;
end
$$;
