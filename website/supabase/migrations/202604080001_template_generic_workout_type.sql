alter table public.template_versions
  add column if not exists generic_workout_type text;

begin;

drop trigger if exists template_versions_no_mutation on public.template_versions;

update public.template_versions
set generic_workout_type = case
  when lower(session_type_label) like '%bike%' then 'bike'
  when lower(session_type_label) like '%swim%' then 'swim'
  when lower(session_type_label) like '%run%' then 'run'
  when lower(session_type_label) like '%ruck%' then 'ruck'
  when lower(session_type_label) like '%walk%' then 'walk'
  when lower(session_type_label) like '%mobility%' then 'mobility'
  when lower(session_type_label) like '%functional%' then 'functional'
  when lower(session_type_label) like 'strength:%' or lower(session_type_label) = 'strength' then 'strength'
  when lower(session_type_label) like 'recovery:%' or lower(session_type_label) = 'rest' then 'rest'
  else null
end
where generic_workout_type is null;

do $$
begin
  if exists (
    select 1
    from public.template_versions
    where generic_workout_type is null
  ) then
    raise exception 'Unmapped template_versions.session_type_label values remain';
  end if;
end
$$;

alter table public.template_versions
  drop constraint if exists template_versions_generic_workout_type_check;

alter table public.template_versions
  add constraint template_versions_generic_workout_type_check
  check (
    generic_workout_type is not null
    and generic_workout_type in (
      'strength',
      'run',
      'bike',
      'swim',
      'ruck',
      'walk',
      'mobility',
      'rest',
      'functional'
    )
  ) not valid;

alter table public.template_versions
  validate constraint template_versions_generic_workout_type_check;

alter table public.template_versions
  alter column generic_workout_type set not null;

create trigger template_versions_no_mutation
before update or delete on public.template_versions
for each row execute function public.prevent_template_version_mutation();

commit;
