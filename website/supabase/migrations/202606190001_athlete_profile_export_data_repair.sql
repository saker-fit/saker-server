begin;

-- Persist athlete profile fields that are required by the export but were
-- previously only represented as null placeholders.
alter table public.user_profiles
  add column if not exists height_cm numeric(5,2),
  add column if not exists manual_goals text,
  add column if not exists manual_injuries_limitations text,
  add column if not exists manual_training_schedule_constraints text,
  add column if not exists manual_equipment_constraints text,
  add column if not exists manual_coach_notes text,
  add column if not exists manual_experience_level text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_profiles'::regclass
      and conname = 'user_profiles_height_cm_check'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_height_cm_check
      check (height_cm is null or (height_cm >= 50 and height_cm <= 260));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_profiles'::regclass
      and conname = 'user_profiles_manual_context_length_check'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_manual_context_length_check
      check (
        (manual_goals is null or char_length(manual_goals) <= 2000)
        and (manual_injuries_limitations is null or char_length(manual_injuries_limitations) <= 2000)
        and (manual_training_schedule_constraints is null or char_length(manual_training_schedule_constraints) <= 2000)
        and (manual_equipment_constraints is null or char_length(manual_equipment_constraints) <= 2000)
        and (manual_coach_notes is null or char_length(manual_coach_notes) <= 2000)
        and (manual_experience_level is null or char_length(manual_experience_level) <= 80)
      );
  end if;
end $$;

alter table public.user_settings
  add column if not exists preferred_effort_mode text not null default 'none';

update public.user_settings
set preferred_effort_mode = coalesce(preferred_effort_mode, 'none');

alter table public.user_settings
  alter column preferred_effort_mode set default 'none',
  alter column preferred_effort_mode set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_settings'::regclass
      and conname = 'user_settings_preferred_effort_mode_check'
  ) then
    alter table public.user_settings
      add constraint user_settings_preferred_effort_mode_check
      check (preferred_effort_mode in ('none', 'rpe', 'rir'));
  end if;
end $$;

-- Keep Health Connect rows editable and preserve richer sync payloads/manual
-- overrides so future exports can recover heart-rate and summary fields.
alter table public.health_activities
  add column if not exists summary jsonb not null default '{}'::jsonb,
  add column if not exists manual_overrides jsonb not null default '{}'::jsonb,
  add column if not exists updated_at timestamptz not null default now();

update public.health_activities
set
  summary = coalesce(summary, '{}'::jsonb),
  manual_overrides = coalesce(manual_overrides, '{}'::jsonb),
  updated_at = coalesce(updated_at, now());

alter table public.health_activities
  alter column summary set default '{}'::jsonb,
  alter column summary set not null,
  alter column manual_overrides set default '{}'::jsonb,
  alter column manual_overrides set not null,
  alter column updated_at set default now(),
  alter column updated_at set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.health_activities'::regclass
      and conname = 'health_activities_summary_object_check'
  ) then
    alter table public.health_activities
      add constraint health_activities_summary_object_check
      check (
        jsonb_typeof(summary) = 'object'
        and jsonb_typeof(manual_overrides) = 'object'
      );
  end if;
end $$;

drop trigger if exists health_activities_set_updated_at on public.health_activities;
create trigger health_activities_set_updated_at
before update on public.health_activities
for each row execute function public.set_updated_at();

commit;
