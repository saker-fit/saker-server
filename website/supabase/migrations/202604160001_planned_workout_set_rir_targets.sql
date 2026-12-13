alter table public.planned_workout_sets
add column if not exists target_rir numeric;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'planned_workout_sets_target_rir_check'
  ) then
    alter table public.planned_workout_sets
    add constraint planned_workout_sets_target_rir_check
    check (
      target_rir is null
      or (target_rir >= 0 and target_rir <= 10)
    );
  end if;
end
$$;
