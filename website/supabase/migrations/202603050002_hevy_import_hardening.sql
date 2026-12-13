alter table public.workouts
  add column if not exists external_source text not null default 'manual',
  add column if not exists external_id text,
  add column if not exists external_fingerprint text;

create unique index if not exists workouts_user_external_id_uniq
  on public.workouts (user_id, external_source, external_id)
  where external_id is not null;

create unique index if not exists workouts_user_external_fingerprint_uniq
  on public.workouts (user_id, external_source, external_fingerprint)
  where external_id is null and external_fingerprint is not null;

alter table public.user_exercises
  add column if not exists source text,
  add column if not exists normalized_title text;

drop index if exists user_exercises_hevy_unresolved_uniq;
create unique index user_exercises_hevy_unresolved_uniq
  on public.user_exercises (user_id, source, normalized_title, equipment)
  where source = 'hevy_unresolved';

alter table public.user_exercises drop constraint if exists chk_ue_equipment;
alter table public.user_exercises
  add constraint chk_ue_equipment
  check (
    equipment = any (
      array[
        'Barbell'::text,
        'Dumbbell'::text,
        'Cable'::text,
        'Selectorized Machine'::text,
        'Plate-Loaded Machine'::text,
        'Bodyweight'::text,
        'Kettlebell'::text,
        'Smith Machine'::text,
        'Sandbag'::text,
        'Medicine Ball'::text,
        'Trap Bar'::text,
        'EZ Bar'::text,
        'Bands'::text,
        'Cardio Machine'::text,
        'Plate'::text,
        'Suspension'::text,
        'Other'::text
      ]
    )
  );

create or replace function public.hevy_normalize_title(input text)
returns text
language sql
immutable
set search_path = public
as $$
  select lower(
    trim(
      regexp_replace(
        translate(
          normalize(coalesce(input, ''), NFKC),
          '‘’‚‛“”„‟‐‑‒–—―',
          $hevy$''''""""------$hevy$
        ),
        '\s+',
        ' ',
        'g'
      )
    )
  );
$$;

create or replace function public.import_hevy_workout(payload jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_workout_id bigint;
  v_workout_name text := left(coalesce(payload->>'name', 'Workout'), 200);
  v_workout_date date := nullif(payload->>'workout_date', '')::date;
  v_logged_at timestamptz := coalesce((payload->>'logged_at')::timestamptz, now());
  v_duration_seconds integer := greatest(coalesce((payload->>'duration_seconds')::integer, 0), 0);
  v_notes text := left(coalesce(payload->>'notes', ''), 2000);
  v_external_id text := nullif(payload->>'external_id', '');
  v_exercises jsonb := coalesce(payload->'exercises', '[]'::jsonb);
  v_logged_at_utc_second text;
  v_exercise_count integer;
  v_set_count integer;
  v_external_fingerprint text;
  v_inserted boolean := false;
  v_resolved_count integer := 0;
  v_ambiguous_count integer := 0;
  v_gap_count integer := 0;
  v_customs_created_or_reused integer := 0;
  v_sets_inserted integer := 0;
  v_exercise jsonb;
  v_exercise_row_id bigint;
  v_user_exercise_id uuid;
  v_set jsonb;
  v_slug text;
  v_custom jsonb;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select count(*)
    into v_exercise_count
    from jsonb_array_elements(v_exercises);

  select coalesce(sum(jsonb_array_length(coalesce(value->'sets', '[]'::jsonb))), 0)
    into v_set_count
    from jsonb_array_elements(v_exercises);

  select
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'resolved'),
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'ambiguous'),
    count(*) filter (where coalesce(value->>'resolution_status', '') = 'catalog_gap')
    into v_resolved_count, v_ambiguous_count, v_gap_count
    from jsonb_array_elements(v_exercises);

  v_logged_at_utc_second :=
    to_char(
      date_trunc('second', v_logged_at at time zone 'UTC'),
      'YYYY-MM-DD"T"HH24:MI:SS'
    ) || 'Z';

  if v_external_id is null then
    v_external_fingerprint := encode(
      digest(
        v_user_id::text
          || '|hevy|'
          || v_logged_at_utc_second
          || '|'
          || v_duration_seconds::text
          || '|'
          || public.hevy_normalize_title(v_workout_name)
          || '|'
          || v_exercise_count::text
          || '|'
          || v_set_count::text,
        'sha256'
      ),
      'hex'
    );
  end if;

  insert into public.workouts (
    user_id,
    name,
    workout_date,
    duration_seconds,
    notes,
    logged_at,
    external_source,
    external_id,
    external_fingerprint
  )
  values (
    v_user_id,
    v_workout_name,
    v_workout_date,
    v_duration_seconds,
    v_notes,
    v_logged_at,
    'hevy',
    v_external_id,
    v_external_fingerprint
  )
  on conflict do nothing
  returning id into v_workout_id;

  v_inserted := v_workout_id is not null;

  if not v_inserted then
    select w.id
      into v_workout_id
      from public.workouts w
     where w.user_id = v_user_id
       and w.external_source = 'hevy'
       and (
         (v_external_id is not null and w.external_id = v_external_id)
         or (v_external_id is null and w.external_fingerprint = v_external_fingerprint)
       )
     limit 1;

    return jsonb_build_object(
      'status', 'skipped_conflict',
      'workout_id', v_workout_id,
      'resolved_count', v_resolved_count,
      'ambiguous_count', v_ambiguous_count,
      'gap_count', v_gap_count,
      'customs_created_or_reused', 0,
      'sets_inserted', 0
    );
  end if;

  for v_exercise in
    select value
      from jsonb_array_elements(v_exercises)
  loop
    v_user_exercise_id := null;
    v_custom := coalesce(v_exercise->'unresolved_custom', '{}'::jsonb);

    if nullif(v_exercise->>'exercise_id', '') is null then
      if v_custom = '{}'::jsonb then
        raise exception 'Unresolved Hevy exercise is missing unresolved_custom payload';
      end if;

      if nullif(v_custom->>'equipment', '') is null then
        raise exception 'Unresolved Hevy exercise is missing equipment';
      end if;

      v_slug := left(
        regexp_replace(
          lower(
            coalesce(v_custom->>'source', 'hevy_unresolved')
            || '-'
            || coalesce(v_custom->>'normalized_title', '')
            || '-'
            || substr(md5(coalesce(v_custom->>'normalized_title', '') || '|' || coalesce(v_custom->>'equipment', '')), 1, 8)
          ),
          '[^a-z0-9]+',
          '-',
          'g'
        ),
        80
      );
      v_slug := regexp_replace(v_slug, '(^-+|-+$)', '', 'g');

      insert into public.user_exercises (
        user_id,
        slug,
        canonical_name,
        variation,
        position,
        grip,
        equipment,
        logged_metrics,
        primary_muscle,
        secondary_muscles,
        movement_pattern,
        plane_of_motion,
        laterality,
        source,
        normalized_title
      )
      values (
        v_user_id,
        v_slug,
        left(coalesce(v_custom->>'canonical_name', v_exercise->>'exercise_name', 'Hevy Exercise'), 200),
        null,
        null,
        null,
        v_custom->>'equipment',
        coalesce(
          array(
            select jsonb_array_elements_text(coalesce(v_custom->'logged_metrics', '[]'::jsonb))
          ),
          array['weight', 'reps']::text[]
        ),
        coalesce(v_custom->>'primary_muscle', 'Full Body'),
        coalesce(
          array(
            select jsonb_array_elements_text(coalesce(v_custom->'secondary_muscles', '[]'::jsonb))
          ),
          array[]::text[]
        ),
        coalesce(v_custom->>'movement_pattern', 'Isolation'),
        coalesce(v_custom->>'plane_of_motion', 'Sagittal'),
        coalesce(v_custom->>'laterality', 'Bilateral'),
        coalesce(v_custom->>'source', 'hevy_unresolved'),
        public.hevy_normalize_title(coalesce(v_custom->>'normalized_title', v_exercise->>'exercise_name'))
      )
      on conflict (user_id, source, normalized_title, equipment)
      where source = 'hevy_unresolved'
      do update set
        canonical_name = excluded.canonical_name,
        logged_metrics = excluded.logged_metrics,
        primary_muscle = excluded.primary_muscle,
        secondary_muscles = excluded.secondary_muscles,
        movement_pattern = excluded.movement_pattern,
        plane_of_motion = excluded.plane_of_motion,
        laterality = excluded.laterality
      returning id into v_user_exercise_id;

      v_customs_created_or_reused := v_customs_created_or_reused + 1;
    end if;

    insert into public.workout_exercises (
      workout_id,
      user_id,
      exercise_id,
      user_exercise_id,
      order_index,
      notes
    )
    values (
      v_workout_id,
      v_user_id,
      nullif(v_exercise->>'exercise_id', '')::uuid,
      v_user_exercise_id,
      greatest(coalesce((v_exercise->>'order_index')::integer, 0), 0),
      left(coalesce(v_exercise->>'notes', ''), 1000)
    )
    returning id into v_exercise_row_id;

    for v_set in
      select value
        from jsonb_array_elements(coalesce(v_exercise->'sets', '[]'::jsonb))
    loop
      insert into public.exercise_sets (
        workout_exercise_id,
        set_number,
        reps,
        weight_kg,
        entered_weight,
        entered_unit,
        rpe,
        is_completed,
        notes,
        set_type,
        logged_at
      )
      values (
        v_exercise_row_id,
        greatest(coalesce((v_set->>'set_number')::integer, 1), 1),
        greatest(coalesce((v_set->>'reps')::integer, 0), 0),
        greatest(coalesce((v_set->>'weight_kg')::double precision, 0), 0),
        greatest(coalesce((v_set->>'entered_weight')::double precision, 0), 0),
        case coalesce(v_set->>'entered_unit', 'kg')
          when 'lb' then 'lb'
          else 'kg'
        end,
        nullif(v_set->>'rpe', '')::double precision,
        coalesce((v_set->>'is_completed')::boolean, true),
        left(coalesce(v_set->>'notes', ''), 1000),
        nullif(left(coalesce(v_set->>'set_type', ''), 50), ''),
        v_logged_at
      );

      v_sets_inserted := v_sets_inserted + 1;
    end loop;
  end loop;

  return jsonb_build_object(
    'status', 'inserted',
    'workout_id', v_workout_id,
    'resolved_count', v_resolved_count,
    'ambiguous_count', v_ambiguous_count,
    'gap_count', v_gap_count,
    'customs_created_or_reused', v_customs_created_or_reused,
    'sets_inserted', v_sets_inserted
  );
end;
$$;

grant execute on function public.import_hevy_workout(jsonb) to authenticated;
