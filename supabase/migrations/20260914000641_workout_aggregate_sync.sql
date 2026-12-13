-- LF-P8: whole-workout/routine/custom-definition synchronization.
-- Forward-only over the P5/P6 contract. Production/staging deployment remains
-- separately gated; legacy bigint IDs, RLS and caller-scoped RPCs are preserved.
-- One API command commits all aggregate rows and one revision. Legacy row
-- mutations continue to publish canonical changes into the same owner stream.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF public.saker_sync_contract_version() <> 1 THEN
    RAISE EXCEPTION 'P8 requires the current P5 contract.';
  END IF;
END
$preflight$;

ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check,
  ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workout'));
ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check,
  ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workout'));
ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check,
  ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workout'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check,
  ADD CONSTRAINT sync_entities_domain_type_check CHECK (
    (domain='weight' AND entity_type='weight_entry') OR
    (domain='water' AND entity_type='water_entry') OR
    (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')));
ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check,
  ADD CONSTRAINT sync_changes_domain_type_check CHECK (
    (domain='weight' AND entity_type='weight_entry') OR
    (domain='water' AND entity_type='water_entry') OR
    (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')));
ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check,
  ADD CONSTRAINT sync_receipts_domain_type_check CHECK (
    (domain='weight' AND entity_type='weight_entry') OR
    (domain='water' AND entity_type='water_entry') OR
    (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')));
ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check,
  ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK (
    (domain='weight' AND entity_type='weight_entry') OR
    (domain='water' AND entity_type='water_entry') OR
    (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')));

-- Only the internal aggregate writer can install this context. It exists inside
-- the write subtransaction and is removed before its one final captured change.
-- An exception rolls it back together with the domain writes. A legacy client
-- cannot set a GUC or forge an RPC payload to suppress change capture.
CREATE TABLE private.workout_sync_write_context (
  transaction_id xid8 PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN ('workout','routine','custom_exercise')),
  entity_id uuid NOT NULL
);
ALTER TABLE private.workout_sync_write_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.workout_sync_write_context FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.workout_sync_write_context IS
  'Internal transaction-scoped suppression of intermediate capture for one atomic P8 aggregate command. Must be empty outside its writer.';

-- Legacy bigint keys remain intact. Every child has its own stable sync key.
-- Existing UUID custom definitions keep their existing id as their sync identity.
ALTER TABLE public.workouts ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.workouts ADD CONSTRAINT workouts_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.workout_exercises ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.workout_exercises ADD CONSTRAINT workout_exercises_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.exercise_sets ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.exercise_sets ADD CONSTRAINT exercise_sets_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.routines ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.routines ADD CONSTRAINT routines_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.routine_exercises ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.routine_exercises ADD CONSTRAINT routine_exercises_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.routine_sets ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.routine_sets ADD CONSTRAINT routine_sets_sync_id_key UNIQUE(sync_id);

CREATE OR REPLACE FUNCTION private.saker_sync_allocate_cursor(
  p_user_id uuid,
  p_domain text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
BEGIN
  IF p_domain NOT IN ('weight', 'water', 'workout') THEN
    RAISE EXCEPTION 'Unknown sync domain.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (p_user_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  -- The row update is deliberately held until transaction end. A competing
  -- writer for the same account/domain cannot allocate its cursor until this
  -- transaction commits (or rolls back), so cursor order is commit order and
  -- rolled-back writes leave no gap.
  UPDATE private.sync_streams AS stream
  SET
    current_cursor = stream.current_cursor + 1,
    updated_at = pg_catalog.clock_timestamp()
  WHERE stream.user_id = p_user_id
    AND stream.domain = p_domain
    AND stream.current_cursor < 9007199254740991
  RETURNING stream.current_cursor INTO allocated_cursor;

  IF allocated_cursor IS NULL THEN
    RAISE EXCEPTION 'The sync cursor is exhausted.'
      USING ERRCODE = '22003';
  END IF;

  RETURN allocated_cursor;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_record_change(
  p_user_id uuid,
  p_domain text,
  p_entity_type text,
  p_entity_id uuid,
  p_server_version bigint,
  p_change_type text,
  p_record jsonb,
  p_changed_at timestamp with time zone,
  p_require_absent boolean
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
  affected_rows bigint;
BEGIN
  IF NOT (
    (p_domain = 'weight' AND p_entity_type = 'weight_entry')
    OR (p_domain = 'water' AND p_entity_type = 'water_entry') OR (p_domain = 'workout' AND p_entity_type IN ('workout','routine','custom_exercise'))
  ) THEN
    RAISE EXCEPTION 'Entity type does not match sync domain.'
      USING ERRCODE = '22023';
  END IF;

  IF p_server_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid server revision.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (
      p_change_type = 'upsert'
      AND p_record IS NOT NULL
      AND pg_catalog.jsonb_typeof(p_record) = 'object'
    )
    OR (p_change_type = 'delete' AND p_record IS NULL)
  ) THEN
    RAISE EXCEPTION 'Invalid canonical change.'
      USING ERRCODE = '22023';
  END IF;

  allocated_cursor := private.saker_sync_allocate_cursor(
    p_user_id,
    p_domain
  );

  IF p_require_absent THEN
    INSERT INTO private.sync_entities (
      user_id,
      domain,
      entity_type,
      entity_id,
      server_version,
      change_type,
      record,
      changed_at,
      deleted_at
    )
    VALUES (
      p_user_id,
      p_domain,
      p_entity_type,
      p_entity_id,
      p_server_version,
      p_change_type,
      p_record,
      p_changed_at,
      CASE WHEN p_change_type = 'delete' THEN p_changed_at END
    )
    ON CONFLICT (user_id, domain, entity_id) DO NOTHING;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION 'A sync entity cannot be recreated with the same UUID.'
        USING ERRCODE = '23505';
    END IF;
  ELSE
    UPDATE private.sync_entities AS entity
    SET
      entity_type = p_entity_type,
      server_version = p_server_version,
      change_type = p_change_type,
      record = p_record,
      changed_at = p_changed_at,
      deleted_at = CASE
        WHEN p_change_type = 'delete' THEN p_changed_at
      END
    WHERE entity.user_id = p_user_id
      AND entity.domain = p_domain
      AND entity.entity_id = p_entity_id
      AND entity.entity_type = p_entity_type
      AND entity.server_version < p_server_version;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION
        'A captured sync revision is missing or non-monotonic.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  INSERT INTO private.sync_changes (
    user_id,
    domain,
    cursor,
    entity_type,
    entity_id,
    change_type,
    server_version,
    record,
    changed_at
  )
  VALUES (
    p_user_id,
    p_domain,
    allocated_cursor,
    p_entity_type,
    p_entity_id,
    p_change_type,
    p_server_version,
    p_record,
    p_changed_at
  );

  RETURN allocated_cursor;
END;
$function$;



-- Preserve presentation evidence absent from the legacy relational schema.
ALTER TABLE public.workout_exercises ADD COLUMN sync_display jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(sync_display) = 'object');
ALTER TABLE public.routine_exercises ADD COLUMN sync_display jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(sync_display) = 'object');
ALTER TABLE public.exercise_sets ADD COLUMN sync_position integer CHECK (sync_position >= 0);
ALTER TABLE public.routine_sets ADD COLUMN sync_position integer CHECK (sync_position >= 0);

-- Validate existing ownership instead of deleting or reassigning drifted rows.
ALTER TABLE public.workouts ADD CONSTRAINT workouts_sync_owner_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.routines ADD CONSTRAINT routines_sync_owner_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.user_exercises ADD CONSTRAINT user_exercises_sync_owner_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public.workouts ADD CONSTRAINT workouts_sync_owner_id_key UNIQUE (id, user_id);
ALTER TABLE public.routines ADD CONSTRAINT routines_sync_owner_id_key UNIQUE (id, user_id);
ALTER TABLE public.user_exercises ADD CONSTRAINT user_exercises_sync_owner_id_key UNIQUE (id, user_id);
ALTER TABLE public.workout_exercises DROP CONSTRAINT workout_exercises_workout_id_fkey;
ALTER TABLE public.workout_exercises ADD CONSTRAINT workout_exercises_workout_id_fkey
  FOREIGN KEY (workout_id, user_id) REFERENCES public.workouts(id, user_id) ON DELETE CASCADE;
ALTER TABLE public.routine_exercises DROP CONSTRAINT routine_exercises_routine_id_fkey;
ALTER TABLE public.routine_exercises ADD CONSTRAINT routine_exercises_routine_id_fkey
  FOREIGN KEY (routine_id, user_id) REFERENCES public.routines(id, user_id) ON DELETE CASCADE;
ALTER TABLE public.workout_exercises DROP CONSTRAINT fk_we_user_exercise;
ALTER TABLE public.workout_exercises ADD CONSTRAINT fk_we_user_exercise
  FOREIGN KEY (user_exercise_id, user_id) REFERENCES public.user_exercises(id, user_id);
ALTER TABLE public.routine_exercises DROP CONSTRAINT fk_re_user_exercise;
ALTER TABLE public.routine_exercises ADD CONSTRAINT fk_re_user_exercise
  FOREIGN KEY (user_exercise_id, user_id) REFERENCES public.user_exercises(id, user_id);

CREATE FUNCTION private.saker_workout_display(p_global uuid, p_custom uuid, p_user uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT jsonb_build_object(
    'exercise_name', e.canonical_name, 'equipment', e.equipment,
    'variation', coalesce(e.variation, ''), 'position', coalesce(e.position, ''),
    'grip', coalesce(e.grip, ''), 'exercise_key', NULL)
  FROM (
    SELECT canonical_name, equipment, variation, position, grip FROM public.exercises
    WHERE id = p_global AND p_custom IS NULL
    UNION ALL
    SELECT canonical_name, equipment, variation, position, grip FROM public.user_exercises
    WHERE id = p_custom AND user_id = p_user AND p_global IS NULL
  ) e;
$function$;

UPDATE public.workout_exercises e SET sync_display = coalesce(
  private.saker_workout_display(e.exercise_id, e.user_exercise_id, e.user_id), '{}'::jsonb);
UPDATE public.routine_exercises e SET sync_display = jsonb_build_object(
  'equipment', coalesce(private.saker_workout_display(e.exercise_id, e.user_exercise_id, e.user_id)->>'equipment', ''));

CREATE FUNCTION private.saker_workout_canonical(p_user uuid, p_type text, p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE result jsonb;
BEGIN
  IF p_type = 'custom_exercise' THEN
    SELECT jsonb_build_object(
      'id', e.id, 'slug', e.slug, 'canonical_name', e.canonical_name,
      'variation', e.variation, 'position', e.position, 'grip', e.grip,
      'equipment', e.equipment, 'logged_metrics', e.logged_metrics,
      'primary_muscle', e.primary_muscle, 'secondary_muscles', e.secondary_muscles,
      'movement_pattern', e.movement_pattern, 'plane_of_motion', e.plane_of_motion,
      'laterality', e.laterality, 'created_at', e.created_at, 'source', e.source,
      'normalized_title', e.normalized_title, 'archived_at', e.archived_at,
      'performance_tags', e.performance_tags)
    INTO result FROM public.user_exercises e WHERE e.user_id = p_user AND e.id = p_id;
  ELSIF p_type = 'workout' THEN
    SELECT jsonb_build_object(
      'id', w.sync_id, 'legacy_id', w.id, 'name', w.name, 'workout_date', w.workout_date,
      'duration_seconds', w.duration_seconds, 'notes', w.notes, 'logged_at', w.logged_at,
      'created_at', w.created_at, 'average_hr', w.average_hr, 'max_hr', w.max_hr,
      'external_source', w.external_source, 'external_id', w.external_id,
      'external_fingerprint', w.external_fingerprint, 'planned_workout_id', w.planned_workout_id,
      'completion_status', w.completion_status, 'metrics_sync_state', w.metrics_sync_state,
      'hr_sample_count', w.hr_sample_count, 'hr_source', w.hr_source,
      'hr_source_id', w.hr_source_id, 'hr_source_name', w.hr_source_name,
      'hr_source_metadata', w.hr_source_metadata, 'hr_last_reconcile_at', w.hr_last_reconcile_at,
      'exercises', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', e.sync_id, 'legacy_id', e.id, 'exercise_id', e.exercise_id,
        'user_exercise_id', e.user_exercise_id, 'local_custom_exercise_id', e.user_exercise_id,
        'exercise_name', coalesce(e.sync_display->>'exercise_name', ''),
        'equipment', coalesce(e.sync_display->>'equipment', ''),
        'variation', coalesce(e.sync_display->>'variation', ''),
        'position', coalesce(e.sync_display->>'position', ''),
        'grip', coalesce(e.sync_display->>'grip', ''),
        'exercise_key', e.sync_display->>'exercise_key',
        'notes', e.notes, 'equipment_brand_id', e.equipment_brand_id,
        'sets', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', s.sync_id, 'legacy_id', s.id, 'set_number', s.set_number,
          'reps', s.reps, 'weight_kg', s.weight_kg, 'entered_weight', s.entered_weight,
          'entered_unit', s.entered_unit, 'rpe', s.rpe, 'is_completed', s.is_completed,
          'notes', s.notes, 'set_type', s.set_type, 'logged_at', s.logged_at,
          'time_seconds', s.time_seconds, 'distance_meters', s.distance_meters, 'calories', s.calories,
          'equipment_instance_id', s.equipment_instance_id, 'equipment_model_id', s.equipment_model_id,
          'entry_mode', s.entry_mode, 'entered_value_kg', s.entered_value_kg,
          'added_total_resistance_kg', s.added_total_resistance_kg,
          'effective_total_resistance_kg', s.effective_total_resistance_kg,
          'base_resistance_snapshot_kg', s.base_resistance_snapshot_kg,
          'calculator_version', s.calculator_version, 'equipment_snapshot', s.equipment_snapshot,
          'calculation_snapshot', s.calculation_snapshot)
          ORDER BY coalesce(s.sync_position, s.set_number), s.id)
          FROM public.exercise_sets s WHERE s.workout_exercise_id = e.id), '[]'::jsonb))
        ORDER BY e.order_index, e.id)
        FROM public.workout_exercises e WHERE e.workout_id = w.id AND e.user_id = p_user), '[]'::jsonb))
    INTO result FROM public.workouts w WHERE w.user_id = p_user AND w.sync_id = p_id;
  ELSIF p_type = 'routine' THEN
    SELECT jsonb_build_object(
      'id', r.sync_id, 'legacy_id', r.id, 'name', r.name, 'folder', r.folder,
      'sort_order', r.sort_order, 'created_at', r.created_at, 'updated_at', r.updated_at,
      'is_shared', r.is_shared,
      'exercises', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', e.sync_id, 'legacy_id', e.id, 'exercise_id', e.exercise_id,
        'user_exercise_id', e.user_exercise_id, 'local_custom_exercise_id', e.user_exercise_id,
        'exercise_name', e.exercise_name, 'equipment', coalesce(e.sync_display->>'equipment', ''),
        'order', e.order_index, 'rest_timer_seconds', e.rest_timer_seconds,
        'warmup_rest_timer_seconds', e.warmup_rest_timer_seconds, 'target_sets', e.target_sets,
        'target_reps', e.target_reps, 'notes', e.notes,
        'sets', coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id', s.sync_id, 'legacy_id', s.id, 'set_number', s.set_number,
          'target_reps', s.target_reps, 'target_weight_kg', s.target_weight_kg,
          'target_rpe', s.target_rpe, 'set_type', s.set_type)
          ORDER BY coalesce(s.sync_position, s.set_number), s.id)
          FROM public.routine_sets s WHERE s.routine_exercise_id = e.id), '[]'::jsonb))
        ORDER BY e.order_index, e.id)
        FROM public.routine_exercises e WHERE e.routine_id = r.id AND e.user_id = p_user), '[]'::jsonb))
    INTO result FROM public.routines r WHERE r.user_id = p_user AND r.sync_id = p_id;
  ELSE
    RAISE EXCEPTION 'Unsupported workout entity type.' USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$function$;

CREATE FUNCTION private.saker_workout_fields(p_value jsonb, p_rules jsonb, p_required text[])
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE item record; rule text; scalar text; n numeric;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'object' OR NOT p_value ?& p_required THEN
    RAISE EXCEPTION 'Workout payload fields are incomplete.' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT key, value FROM jsonb_each(p_value) LOOP
    rule := p_rules->>item.key;
    IF rule IS NULL THEN RAISE EXCEPTION 'Unsupported workout field.' USING ERRCODE = '22023'; END IF;
    IF right(rule,1) = '?' THEN
      IF item.value = 'null'::jsonb THEN CONTINUE; END IF;
      rule := left(rule,length(rule)-1);
    END IF;
    scalar := item.value #>> '{}';
    IF rule IN ('string','object','array','boolean','number') THEN
      IF jsonb_typeof(item.value) <> rule THEN RAISE EXCEPTION 'Invalid workout field type.' USING ERRCODE = '22023'; END IF;
    ELSIF rule IN ('integer','positive','nonnegative') THEN
      IF jsonb_typeof(item.value) <> 'number' THEN RAISE EXCEPTION 'Expected workout integer.' USING ERRCODE = '22023'; END IF;
      n := scalar::numeric;
      IF n <> trunc(n) OR abs(n) > 9007199254740991
        OR (rule = 'positive' AND n <= 0) OR (rule = 'nonnegative' AND n < 0) THEN RAISE EXCEPTION 'Invalid workout integer.' USING ERRCODE = '22023'; END IF;
    ELSIF rule = 'uuid' THEN
      IF jsonb_typeof(item.value) <> 'string' OR scalar !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Invalid workout UUID.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'timestamp' THEN
      IF jsonb_typeof(item.value) <> 'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(scalar),false) THEN
        RAISE EXCEPTION 'Invalid workout timestamp.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'date' THEN
      IF jsonb_typeof(item.value) <> 'string' OR scalar !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR NOT coalesce(private.saker_sync_is_offset_timestamp(scalar || 'T00:00:00Z'),false) THEN
        RAISE EXCEPTION 'Invalid workout local date.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'strings' THEN
      IF jsonb_typeof(item.value) <> 'array' THEN RAISE EXCEPTION 'Expected workout string array.' USING ERRCODE = '22023'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(item.value) v WHERE jsonb_typeof(v) <> 'string') THEN
        RAISE EXCEPTION 'Invalid workout string array.' USING ERRCODE = '22023';
      END IF;
    ELSE RAISE EXCEPTION 'Unknown internal field rule.' USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$function$;

-- Validate the actual canonical representation before publishing it. This
-- protects both the populated upgrade and later legacy writes; a rejected
-- transaction retains its previous rows and checkpoint instead of poisoning
-- every replica's pull. Rules mirror WorkoutSyncRecordCodec payload version 1.
CREATE FUNCTION private.saker_workout_validate_canonical(p_type text, p_id uuid, p_data jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE rules jsonb; exercise_rules jsonb; set_rules jsonb; e jsonb; s jsonb;
  ids text[] := ARRAY[p_id::text]; exercise_ids text[] := '{}'; set_ids text[] := '{}';
BEGIN
  IF p_type NOT IN ('workout','routine','custom_exercise') OR p_data->>'id' IS DISTINCT FROM p_id::text THEN
    RAISE EXCEPTION 'Invalid canonical workout identity.' USING ERRCODE='22023';
  END IF;
  -- The canonical envelope is depth zero, so its data object begins at one.
  -- Cap recursion itself before checking nested historical evidence.
  IF EXISTS (
    WITH RECURSIVE nodes(value, depth) AS (
      SELECT p_data, 1
      UNION ALL
      SELECT child.value, nodes.depth + 1 FROM nodes
      CROSS JOIN LATERAL (
        SELECT value FROM jsonb_each(CASE WHEN jsonb_typeof(nodes.value)='object' THEN nodes.value ELSE '{}'::jsonb END)
        UNION ALL
        SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(nodes.value)='array' THEN nodes.value ELSE '[]'::jsonb END)
      ) child WHERE nodes.depth < 65
    ) SELECT 1 FROM nodes WHERE depth > 64
      OR CASE WHEN jsonb_typeof(value)='number' THEN abs((value #>> '{}')::numeric) > 1.7976931348623157e308::numeric ELSE false END
  ) THEN
    RAISE EXCEPTION 'Canonical workout evidence exceeds client JSON limits.' USING ERRCODE='22023';
  END IF;
  rules := CASE p_type WHEN 'workout' THEN '{"id":"uuid","legacy_id":"positive","name":"string","workout_date":"date?","duration_seconds":"nonnegative","notes":"string","logged_at":"timestamp","created_at":"timestamp","average_hr":"nonnegative?","max_hr":"nonnegative?","external_source":"string","external_id":"string?","external_fingerprint":"string?","planned_workout_id":"positive?","completion_status":"string","metrics_sync_state":"string","hr_sample_count":"nonnegative","hr_source":"string?","hr_source_id":"string?","hr_source_name":"string?","hr_source_metadata":"object?","hr_last_reconcile_at":"timestamp?","exercises":"array"}'::jsonb
    WHEN 'routine' THEN '{"id":"uuid","legacy_id":"positive","name":"string","folder":"string?","sort_order":"integer","created_at":"timestamp","updated_at":"timestamp","is_shared":"boolean","exercises":"array"}'::jsonb
    ELSE '{"id":"uuid","slug":"string","canonical_name":"string","variation":"string?","position":"string?","grip":"string?","equipment":"string","logged_metrics":"strings","primary_muscle":"string","secondary_muscles":"strings","movement_pattern":"string","plane_of_motion":"string","laterality":"string","created_at":"timestamp","source":"string?","normalized_title":"string?","archived_at":"timestamp?","performance_tags":"strings"}'::jsonb END;
  PERFORM private.saker_workout_fields(p_data, rules, ARRAY(SELECT jsonb_object_keys(rules)));
  IF p_type='custom_exercise' THEN RETURN; END IF;
  exercise_rules := CASE p_type WHEN 'workout' THEN '{"id":"uuid","legacy_id":"positive","exercise_id":"uuid?","user_exercise_id":"uuid?","local_custom_exercise_id":"uuid?","exercise_name":"string","equipment":"string","notes":"string","sets":"array","variation":"string","position":"string","grip":"string","exercise_key":"string?","equipment_brand_id":"positive?"}'::jsonb
    ELSE '{"id":"uuid","legacy_id":"positive","exercise_id":"uuid?","user_exercise_id":"uuid?","local_custom_exercise_id":"uuid?","exercise_name":"string","equipment":"string","notes":"string","sets":"array","order":"nonnegative","rest_timer_seconds":"nonnegative","warmup_rest_timer_seconds":"nonnegative","target_sets":"nonnegative","target_reps":"nonnegative"}'::jsonb END;
  set_rules := CASE p_type WHEN 'workout' THEN '{"id":"uuid","legacy_id":"positive","set_number":"positive","reps":"nonnegative","weight_kg":"number","entered_weight":"number","entered_unit":"string","rpe":"number?","is_completed":"boolean","notes":"string","set_type":"string?","logged_at":"timestamp","time_seconds":"nonnegative?","distance_meters":"number?","calories":"number?","equipment_instance_id":"uuid?","equipment_model_id":"uuid?","entry_mode":"string?","entered_value_kg":"number?","added_total_resistance_kg":"number?","effective_total_resistance_kg":"number?","base_resistance_snapshot_kg":"number?","calculator_version":"positive","equipment_snapshot":"object?","calculation_snapshot":"object?"}'::jsonb
    ELSE '{"id":"uuid","legacy_id":"positive","set_number":"positive","target_reps":"nonnegative","target_weight_kg":"number","target_rpe":"number?","set_type":"string?"}'::jsonb END;
  FOR e IN SELECT value FROM jsonb_array_elements(p_data->'exercises') LOOP
    PERFORM private.saker_workout_fields(e, exercise_rules, ARRAY(SELECT jsonb_object_keys(exercise_rules)));
    IF e->>'id'=ANY(ids) OR e->>'legacy_id'=ANY(exercise_ids)
      OR e->'user_exercise_id' IS DISTINCT FROM e->'local_custom_exercise_id'
      OR (e->>'exercise_id' IS NOT NULL AND e->>'user_exercise_id' IS NOT NULL) THEN
      RAISE EXCEPTION 'Ambiguous canonical exercise identity or reference.' USING ERRCODE='22023';
    END IF;
    ids := array_append(ids,e->>'id'); exercise_ids := array_append(exercise_ids,e->>'legacy_id');
    FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
      PERFORM private.saker_workout_fields(s, set_rules, ARRAY(SELECT jsonb_object_keys(set_rules)));
      IF s->>'id'=ANY(ids) OR s->>'legacy_id'=ANY(set_ids) THEN
        RAISE EXCEPTION 'Duplicate canonical set identity.' USING ERRCODE='22023';
      END IF;
      ids := array_append(ids,s->>'id'); set_ids := array_append(set_ids,s->>'legacy_id');
    END LOOP;
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_workout_validate_canonical(text,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.saker_workout_capture(p_user uuid, p_type text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE current_entity private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint;
BEGIN
  -- Account erasure removes the whole stream. FK cascades must not recreate it.
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM private.workout_sync_write_context c
    WHERE c.transaction_id = pg_current_xact_id() AND c.user_id = p_user
      AND c.entity_type = p_type AND c.entity_id = p_id) THEN RETURN; END IF;

  INSERT INTO private.sync_streams(user_id, domain) VALUES (p_user, 'workout')
  ON CONFLICT (user_id, domain) DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id = p_user AND domain = 'workout' FOR UPDATE;
  SELECT * INTO current_entity FROM private.sync_entities
  WHERE user_id = p_user AND domain = 'workout' AND entity_id = p_id;
  IF FOUND AND current_entity.entity_type <> p_type THEN
    RAISE EXCEPTION 'Workout entity UUID is already assigned.' USING ERRCODE = '23505';
  END IF;
  data := private.saker_workout_canonical(p_user, p_type, p_id);
  -- A cascading child delete can run after the parent is invisible. Only the
  -- first such observation emits the aggregate tombstone.
  IF data IS NULL AND (current_entity.entity_id IS NULL OR current_entity.change_type = 'delete') THEN RETURN; END IF;
  IF data IS NOT NULL AND current_entity.change_type = 'delete' THEN
    RAISE EXCEPTION 'A deleted sync UUID cannot be recreated.' USING ERRCODE = '23505';
  END IF;
  next_version := coalesce(current_entity.server_version, 0) + 1;
  IF data IS NOT NULL THEN
    canonical := jsonb_build_object('sync_id', p_id, 'server_version', next_version,
      'payload_version', 1, 'entity_type', p_type, 'data', data);
    IF octet_length(canonical::text)+512 > 786432 THEN
      RAISE EXCEPTION 'Workout data exceeds the supported sync representation; no data was changed.' USING ERRCODE='55000';
    END IF;
    PERFORM private.saker_workout_validate_canonical(p_type,p_id,data);
  END IF;
  PERFORM private.saker_sync_record_change(p_user, 'workout', p_type, p_id, next_version,
    CASE WHEN data IS NULL THEN 'delete' ELSE 'upsert' END,
    canonical,
    clock_timestamp(), current_entity.entity_id IS NULL);
END;
$function$;

CREATE FUNCTION private.saker_workout_prepare_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE old_row jsonb; new_row jsonb; parent_key text;
BEGIN
  new_row := to_jsonb(NEW);
  IF TG_OP = 'UPDATE' THEN
    old_row := to_jsonb(OLD);
    parent_key := CASE TG_TABLE_NAME WHEN 'workout_exercises' THEN 'workout_id'
      WHEN 'exercise_sets' THEN 'workout_exercise_id' WHEN 'routine_exercises' THEN 'routine_id'
      WHEN 'routine_sets' THEN 'routine_exercise_id' END;
    IF new_row->'id' IS DISTINCT FROM old_row->'id'
      OR new_row->'sync_id' IS DISTINCT FROM old_row->'sync_id'
      OR new_row->'user_id' IS DISTINCT FROM old_row->'user_id'
      OR (parent_key IS NOT NULL AND new_row->parent_key IS DISTINCT FROM old_row->parent_key) THEN
      RAISE EXCEPTION 'Workout ownership, identity and parent are immutable.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('workout_exercises', 'routine_exercises') THEN
    IF NEW.exercise_id IS NOT NULL AND NEW.user_exercise_id IS NOT NULL THEN
      RAISE EXCEPTION 'An exercise reference is ambiguous.' USING ERRCODE = '23514';
    END IF;
    IF NEW.sync_display = '{}'::jsonb OR (TG_OP = 'UPDATE' AND
      (NEW.exercise_id IS DISTINCT FROM OLD.exercise_id OR NEW.user_exercise_id IS DISTINCT FROM OLD.user_exercise_id)
      AND NEW.sync_display IS NOT DISTINCT FROM OLD.sync_display) THEN
      NEW.sync_display := coalesce(private.saker_workout_display(NEW.exercise_id, NEW.user_exercise_id, NEW.user_id), '{}'::jsonb);
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_workout_capture_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE row_data jsonb; owner_id uuid; entity_id uuid; entity_type text;
BEGIN
  row_data := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  IF TG_TABLE_NAME IN ('workouts', 'routines', 'user_exercises') THEN
    owner_id := (row_data->>'user_id')::uuid;
    entity_id := (CASE WHEN TG_TABLE_NAME = 'user_exercises' THEN row_data->>'id' ELSE row_data->>'sync_id' END)::uuid;
    entity_type := CASE TG_TABLE_NAME WHEN 'workouts' THEN 'workout' WHEN 'routines' THEN 'routine' ELSE 'custom_exercise' END;
  ELSIF TG_TABLE_NAME IN ('workout_exercises', 'exercise_sets') THEN
    entity_type := 'workout';
    IF TG_TABLE_NAME = 'workout_exercises' THEN
      SELECT user_id, sync_id INTO owner_id, entity_id FROM public.workouts WHERE id = (row_data->>'workout_id')::bigint;
    ELSE
      SELECT w.user_id, w.sync_id INTO owner_id, entity_id FROM public.workouts w
        JOIN public.workout_exercises e ON e.workout_id = w.id WHERE e.id = (row_data->>'workout_exercise_id')::bigint;
    END IF;
  ELSE
    entity_type := 'routine';
    IF TG_TABLE_NAME = 'routine_exercises' THEN
      SELECT user_id, sync_id INTO owner_id, entity_id FROM public.routines WHERE id = (row_data->>'routine_id')::bigint;
    ELSE
      SELECT r.user_id, r.sync_id INTO owner_id, entity_id FROM public.routines r
        JOIN public.routine_exercises e ON e.routine_id = r.id WHERE e.id = (row_data->>'routine_exercise_id')::bigint;
    END IF;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_workout_capture(owner_id, entity_type, entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE FUNCTION private.saker_workout_context_must_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM private.workout_sync_write_context WHERE transaction_id = NEW.transaction_id) THEN
    RAISE EXCEPTION 'A workout command did not finalize its canonical revision.' USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER workout_sync_context_must_close AFTER INSERT ON private.workout_sync_write_context
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_workout_context_must_close();

-- Seed one complete aggregate before enabling legacy capture.
DO $seed$ DECLARE row record; BEGIN
  FOR row IN SELECT user_id, 'custom_exercise'::text AS kind, id AS identity FROM public.user_exercises
    UNION ALL SELECT user_id, 'routine', sync_id FROM public.routines
    UNION ALL SELECT user_id, 'workout', sync_id FROM public.workouts
    ORDER BY user_id, kind, identity LOOP
    PERFORM private.saker_workout_capture(row.user_id, row.kind, row.identity);
  END LOOP;
END; $seed$;

DO $triggers$ DECLARE tbl text; BEGIN
  FOREACH tbl IN ARRAY ARRAY['workouts','workout_exercises','exercise_sets','routines','routine_exercises','routine_sets','user_exercises'] LOOP
    EXECUTE format('CREATE TRIGGER zz_saker_workout_prepare BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_workout_prepare_row()', tbl);
    EXECUTE format('CREATE TRIGGER zz_saker_workout_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_workout_capture_row()', tbl);
  END LOOP;
END; $triggers$;

REVOKE ALL ON FUNCTION private.saker_workout_display(uuid,uuid,uuid),
  private.saker_workout_canonical(uuid,text,uuid), private.saker_workout_capture(uuid,text,uuid),
  private.saker_workout_prepare_row(), private.saker_workout_capture_row(), private.saker_workout_context_must_close()
  FROM PUBLIC, anon, authenticated, service_role;



CREATE FUNCTION private.saker_workout_validate(p_type text, p_command text, p_id uuid, p_data jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE e jsonb; s jsonb; ids text[] := ARRAY[p_id::text]; node jsonb; pending jsonb[] := ARRAY[p_data]; k text;
BEGIN
  IF jsonb_typeof(p_data) <> 'object' OR p_data->>'id' IS DISTINCT FROM p_id::text THEN
    RAISE EXCEPTION 'Workout command identity does not match.' USING ERRCODE = '22023';
  END IF;
  IF octet_length(p_data::text) > 65536 THEN RAISE EXCEPTION 'Workout command exceeds 64 KiB.' USING ERRCODE = '22023'; END IF;
  -- Nested evidence is private domain content, never authority over an account.
  WHILE cardinality(pending) > 0 LOOP
    node := pending[1]; pending := pending[2:];
    IF jsonb_typeof(node) = 'object' THEN
      FOR k IN SELECT jsonb_object_keys(node) LOOP
        IF k = ANY(ARRAY['owner_id','ownerId','user_id','userId','account_id','accountId','profile_id','profileId','local_profile_id','localProfileId','data_space_id','dataSpaceId','remote_user_id','remoteUserId']) THEN
          RAISE EXCEPTION 'Workout ownership is auth-derived.' USING ERRCODE = '22023';
        END IF;
        IF jsonb_typeof(node->k) IN ('object','array') THEN pending := array_append(pending,node->k); END IF;
      END LOOP;
    ELSIF jsonb_typeof(node) = 'array' THEN
      FOR e IN SELECT value FROM jsonb_array_elements(node) LOOP
        IF jsonb_typeof(e) IN ('object','array') THEN pending := array_append(pending,e); END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF p_command = 'delete_' || p_type THEN
    PERFORM private.saker_workout_fields(p_data, '{"id":"uuid"}', ARRAY['id']); RETURN;
  END IF;
  IF p_type = 'custom_exercise' THEN
    PERFORM private.saker_workout_fields(p_data,
      '{"id":"uuid","slug":"string","canonical_name":"string","variation":"string?","position":"string?","grip":"string?","equipment":"string","logged_metrics":"strings","primary_muscle":"string","secondary_muscles":"strings","movement_pattern":"string","plane_of_motion":"string","laterality":"string"}',
      ARRAY['id','slug','canonical_name','variation','position','grip','equipment','logged_metrics','primary_muscle','secondary_muscles','movement_pattern','plane_of_motion','laterality']); RETURN;
  ELSIF p_type = 'workout' THEN
    PERFORM private.saker_workout_fields(p_data,
      '{"id":"uuid","name":"string","workout_date":"date","logged_at":"timestamp","planned_workout_id":"integer?","duration_seconds":"integer","average_hr":"integer?","max_hr":"integer?","completion_status":"string","metrics_sync_state":"string","hr_sample_count":"integer","hr_source":"string?","hr_source_id":"string?","hr_source_name":"string?","hr_source_metadata":"object?","hr_last_reconcile_at":"timestamp?","notes":"string","exercises":"array"}',
      ARRAY['id','name','workout_date','logged_at','duration_seconds','completion_status','metrics_sync_state','hr_sample_count','notes','exercises']);
  ELSE
    PERFORM private.saker_workout_fields(p_data,
      '{"id":"uuid","name":"string","folder":"string?","sort_order":"integer","exercises":"array"}',
      ARRAY['id','name','folder','sort_order','exercises']);
  END IF;
  FOR e IN SELECT value FROM jsonb_array_elements(p_data->'exercises') LOOP
    IF p_type = 'workout' THEN
      PERFORM private.saker_workout_fields(e,
        '{"id":"uuid","exercise_id":"uuid?","user_exercise_id":"uuid?","local_custom_exercise_id":"uuid?","exercise_name":"string","equipment":"string","notes":"string","sets":"array","exercise_key":"string?","variation":"string","position":"string","grip":"string","equipment_brand_id":"integer?"}',
        ARRAY['id','exercise_name','equipment','variation','position','grip','notes','sets']);
    ELSE
      PERFORM private.saker_workout_fields(e,
        '{"id":"uuid","exercise_id":"uuid?","user_exercise_id":"uuid?","local_custom_exercise_id":"uuid?","exercise_name":"string","equipment":"string","notes":"string","sets":"array","order":"integer","rest_timer_seconds":"integer","warmup_rest_timer_seconds":"integer","target_sets":"integer","target_reps":"integer"}',
        ARRAY['id','exercise_name','equipment','order','rest_timer_seconds','warmup_rest_timer_seconds','target_sets','target_reps','notes','sets']);
    END IF;
    IF e->>'id' = ANY(ids) THEN RAISE EXCEPTION 'Duplicate workout child identity.' USING ERRCODE = '22023'; END IF;
    ids := array_append(ids,e->>'id');
    IF e->>'exercise_id' IS NOT NULL AND coalesce(e->>'user_exercise_id',e->>'local_custom_exercise_id') IS NOT NULL
      OR (e->>'user_exercise_id' IS NOT NULL AND e->>'local_custom_exercise_id' IS NOT NULL
        AND e->>'user_exercise_id' <> e->>'local_custom_exercise_id') THEN
      RAISE EXCEPTION 'Ambiguous exercise reference.' USING ERRCODE = '22023';
    END IF;
    FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
      IF p_type = 'workout' THEN
        PERFORM private.saker_workout_fields(s,
          '{"id":"uuid","set_number":"integer","reps":"integer","weight_kg":"number","entered_weight":"number","entered_unit":"string","rpe":"number?","is_completed":"boolean","notes":"string","set_type":"string?","logged_at":"timestamp?","time_seconds":"integer?","distance_meters":"number?","calories":"number?","equipment_instance_id":"uuid?","equipment_model_id":"uuid?","entry_mode":"string?","entered_value_kg":"number?","added_total_resistance_kg":"number?","effective_total_resistance_kg":"number?","base_resistance_snapshot_kg":"number?","calculator_version":"integer","equipment_snapshot":"object?","calculation_snapshot":"object?"}',
          ARRAY['id','set_number','reps','weight_kg','entered_weight','entered_unit','is_completed','notes']);
      ELSE
        PERFORM private.saker_workout_fields(s,
          '{"id":"uuid","set_number":"integer","target_reps":"integer","target_weight_kg":"number","target_rpe":"number?","set_type":"string?"}',
          ARRAY['id','set_number','target_reps','target_weight_kg']);
      END IF;
      IF s->>'id' = ANY(ids) THEN RAISE EXCEPTION 'Duplicate workout set identity.' USING ERRCODE = '22023'; END IF;
      ids := array_append(ids,s->>'id');
    END LOOP;
  END LOOP;
END;
$function$;

CREATE FUNCTION private.saker_workout_write(p_user uuid, p_type text, p_command text, p_id uuid, p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE head_id bigint; child_id bigint; plan_id bigint; e jsonb; s jsonb; exercise_index integer := 0; set_index integer;
  custom_id uuid; global_id uuid; child_uuid uuid; set_uuid uuid; old_set public.exercise_sets%ROWTYPE;
  deleted boolean := p_command = 'delete_' || p_type; creating boolean := p_command = 'create_' || p_type;
BEGIN
  INSERT INTO private.workout_sync_write_context(transaction_id,user_id,entity_type,entity_id)
  VALUES (pg_current_xact_id(),p_user,p_type,p_id);
  IF deleted THEN
    IF p_type = 'workout' THEN
      FOR plan_id IN SELECT p.id FROM public.planned_workouts p
        JOIN public.workouts w ON w.id=p.completed_workout_id AND w.user_id=p.user_id
        WHERE w.user_id=p_user AND w.sync_id=p_id ORDER BY p.id
      LOOP
        PERFORM public.clear_planned_workout_completion(plan_id);
      END LOOP;
      DELETE FROM public.workouts WHERE user_id=p_user AND sync_id=p_id;
    ELSIF p_type = 'routine' THEN DELETE FROM public.routines WHERE user_id=p_user AND sync_id=p_id;
    ELSE DELETE FROM public.user_exercises WHERE user_id=p_user AND id=p_id; END IF;
  ELSIF p_type = 'custom_exercise' THEN
    IF btrim(p_data->>'canonical_name') = '' OR cardinality(ARRAY(SELECT jsonb_array_elements_text(p_data->'logged_metrics'))) = 0 THEN
      RAISE EXCEPTION 'Invalid custom exercise value.' USING ERRCODE = '23514';
    END IF;
    IF creating THEN
      INSERT INTO public.user_exercises(id,user_id,slug,canonical_name,variation,position,grip,equipment,
        logged_metrics,primary_muscle,secondary_muscles,movement_pattern,plane_of_motion,laterality)
      VALUES (p_id,p_user,p_data->>'slug',p_data->>'canonical_name',p_data->>'variation',p_data->>'position',
        p_data->>'grip',p_data->>'equipment',ARRAY(SELECT jsonb_array_elements_text(p_data->'logged_metrics')),
        p_data->>'primary_muscle',ARRAY(SELECT jsonb_array_elements_text(p_data->'secondary_muscles')),
        p_data->>'movement_pattern',p_data->>'plane_of_motion',p_data->>'laterality');
    ELSE
      UPDATE public.user_exercises SET slug=p_data->>'slug', canonical_name=p_data->>'canonical_name',
        variation=p_data->>'variation', position=p_data->>'position', grip=p_data->>'grip', equipment=p_data->>'equipment',
        logged_metrics=ARRAY(SELECT jsonb_array_elements_text(p_data->'logged_metrics')),
        primary_muscle=p_data->>'primary_muscle',secondary_muscles=ARRAY(SELECT jsonb_array_elements_text(p_data->'secondary_muscles')),
        movement_pattern=p_data->>'movement_pattern',plane_of_motion=p_data->>'plane_of_motion',laterality=p_data->>'laterality'
      WHERE id=p_id AND user_id=p_user;
    END IF;
  ELSE
    IF btrim(p_data->>'name') = '' THEN RAISE EXCEPTION 'An aggregate name is required.' USING ERRCODE = '23514'; END IF;
    IF p_type = 'workout' THEN
      IF (p_data->>'duration_seconds')::bigint < 0 OR (p_data->>'hr_sample_count')::bigint < 0
        OR (p_data->>'average_hr')::bigint < 0 OR (p_data->>'max_hr')::bigint < 0 THEN
        RAISE EXCEPTION 'Invalid workout metrics.' USING ERRCODE = '23514';
      END IF;
      IF p_data->>'planned_workout_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.planned_workouts
        WHERE id=(p_data->>'planned_workout_id')::bigint AND user_id=p_user) THEN
        RAISE EXCEPTION 'Unavailable planned workout reference.' USING ERRCODE = '42501';
      END IF;
      IF creating THEN
        INSERT INTO public.workouts(user_id,sync_id,name) VALUES(p_user,p_id,p_data->>'name') RETURNING id INTO head_id;
      ELSE SELECT id INTO STRICT head_id FROM public.workouts WHERE user_id=p_user AND sync_id=p_id; END IF;
      IF EXISTS (SELECT 1 FROM public.workouts WHERE id=head_id AND user_id=p_user
        AND planned_workout_id IS DISTINCT FROM (p_data->>'planned_workout_id')::bigint) THEN
        FOR plan_id IN SELECT id FROM public.planned_workouts WHERE user_id=p_user
          AND completed_workout_id=head_id ORDER BY id
        LOOP
          PERFORM public.clear_planned_workout_completion(plan_id);
        END LOOP;
      END IF;
      UPDATE public.workouts SET name=p_data->>'name', workout_date=(p_data->>'workout_date')::date,
        logged_at=(p_data->>'logged_at')::timestamptz, planned_workout_id=(p_data->>'planned_workout_id')::bigint,
        duration_seconds=(p_data->>'duration_seconds')::integer, average_hr=(p_data->>'average_hr')::integer,
        max_hr=(p_data->>'max_hr')::integer,completion_status=p_data->>'completion_status',metrics_sync_state=p_data->>'metrics_sync_state',
        hr_sample_count=(p_data->>'hr_sample_count')::integer,hr_source=p_data->>'hr_source',hr_source_id=p_data->>'hr_source_id',
        hr_source_name=p_data->>'hr_source_name',hr_source_metadata=nullif(p_data->'hr_source_metadata','null'::jsonb),
        hr_last_reconcile_at=(p_data->>'hr_last_reconcile_at')::timestamptz, notes=p_data->>'notes'
      WHERE id=head_id AND user_id=p_user;
    ELSE
      IF creating THEN
        INSERT INTO public.routines(user_id,sync_id,name) VALUES(p_user,p_id,p_data->>'name') RETURNING id INTO head_id;
      ELSE SELECT id INTO STRICT head_id FROM public.routines WHERE user_id=p_user AND sync_id=p_id; END IF;
      UPDATE public.routines SET name=p_data->>'name',folder=p_data->>'folder',sort_order=(p_data->>'sort_order')::integer,
        updated_at=clock_timestamp() WHERE id=head_id AND user_id=p_user;
    END IF;

    FOR e IN SELECT value FROM jsonb_array_elements(p_data->'exercises') LOOP
      child_uuid := (e->>'id')::uuid; global_id := (e->>'exercise_id')::uuid;
      custom_id := coalesce(e->>'user_exercise_id',e->>'local_custom_exercise_id')::uuid;
      IF custom_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.user_exercises WHERE id=custom_id AND user_id=p_user)
        OR global_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.exercises WHERE id=global_id) THEN
        RAISE EXCEPTION 'Unavailable exercise reference.' USING ERRCODE = '42501';
      END IF;
      IF p_type = 'workout' THEN
        SELECT id INTO child_id FROM public.workout_exercises WHERE sync_id=child_uuid AND workout_id=head_id AND user_id=p_user;
      ELSE
        SELECT id INTO child_id FROM public.routine_exercises WHERE sync_id=child_uuid AND routine_id=head_id AND user_id=p_user;
      END IF;
      IF child_id IS NULL AND NOT private.saker_sync_is_uuid_v7(child_uuid) THEN
        RAISE EXCEPTION 'New child identities require UUIDv7.' USING ERRCODE = '23514';
      END IF;
      IF p_type = 'workout' THEN
        IF child_id IS NULL THEN
          INSERT INTO public.workout_exercises(sync_id,workout_id,user_id,exercise_id,user_exercise_id)
          VALUES(child_uuid,head_id,p_user,global_id,custom_id) RETURNING id INTO child_id;
        END IF;
        UPDATE public.workout_exercises SET exercise_id=global_id,user_exercise_id=custom_id,order_index=exercise_index,
          notes=e->>'notes',equipment_brand_id=(e->>'equipment_brand_id')::smallint,
          sync_display=jsonb_build_object('exercise_name',e->>'exercise_name','equipment',e->>'equipment',
            'variation',e->>'variation','position',e->>'position','grip',e->>'grip','exercise_key',e->>'exercise_key')
        WHERE id=child_id AND workout_id=head_id AND user_id=p_user;
      ELSE
        IF (e->>'rest_timer_seconds')::bigint < 0 OR (e->>'warmup_rest_timer_seconds')::bigint < 0
          OR (e->>'target_sets')::bigint < 0 OR (e->>'target_reps')::bigint < 0 THEN
          RAISE EXCEPTION 'Invalid routine exercise targets.' USING ERRCODE = '23514';
        END IF;
        IF child_id IS NULL THEN
          INSERT INTO public.routine_exercises(sync_id,routine_id,user_id) VALUES(child_uuid,head_id,p_user) RETURNING id INTO child_id;
        END IF;
        UPDATE public.routine_exercises SET exercise_id=global_id,user_exercise_id=custom_id,order_index=exercise_index,
          exercise_name=e->>'exercise_name', notes=e->>'notes',rest_timer_seconds=(e->>'rest_timer_seconds')::integer,
          warmup_rest_timer_seconds=(e->>'warmup_rest_timer_seconds')::integer,target_sets=(e->>'target_sets')::integer,
          target_reps=(e->>'target_reps')::integer,sync_display=jsonb_build_object('equipment',e->>'equipment')
        WHERE id=child_id AND routine_id=head_id AND user_id=p_user;
      END IF;
      set_index := 0;
      FOR s IN SELECT value FROM jsonb_array_elements(e->'sets') LOOP
        set_uuid := (s->>'id')::uuid;
        IF (s->>'set_number')::bigint <= 0 THEN RAISE EXCEPTION 'Set numbers must be positive.' USING ERRCODE = '23514'; END IF;
        IF p_type = 'workout' THEN
          SELECT * INTO old_set FROM public.exercise_sets WHERE sync_id=set_uuid AND workout_exercise_id=child_id;
          IF NOT FOUND THEN
            IF NOT private.saker_sync_is_uuid_v7(set_uuid) THEN RAISE EXCEPTION 'New set identities require UUIDv7.' USING ERRCODE = '23514'; END IF;
            INSERT INTO public.exercise_sets(sync_id,workout_exercise_id) VALUES(set_uuid,child_id);
          END IF;
          IF (s->>'reps')::bigint < 0 OR (s->>'weight_kg')::numeric < 0 OR (s->>'entered_weight')::numeric < 0
            OR (s->>'time_seconds')::bigint < 0 OR (s->>'distance_meters')::numeric < 0 OR (s->>'calories')::numeric < 0
            OR (s->>'rpe')::numeric NOT BETWEEN 0 AND 10 OR (s->>'calculator_version')::bigint < 1 THEN
            RAISE EXCEPTION 'Invalid workout set values.' USING ERRCODE = '23514';
          END IF;
          IF s->>'equipment_instance_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.equipment_instances
            WHERE id=(s->>'equipment_instance_id')::uuid AND scope='user' AND owner_user_id=p_user) THEN
            RAISE EXCEPTION 'Unavailable equipment reference.' USING ERRCODE = '42501';
          END IF;
          IF s->>'equipment_model_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.equipment_models
            WHERE id=(s->>'equipment_model_id')::uuid AND (is_active OR id=old_set.equipment_model_id)) THEN
            RAISE EXCEPTION 'Unavailable equipment model.' USING ERRCODE = '42501';
          END IF;
          UPDATE public.exercise_sets SET set_number=(s->>'set_number')::integer,sync_position=set_index,
            reps=(s->>'reps')::integer,weight_kg=(s->>'weight_kg')::double precision,entered_weight=(s->>'entered_weight')::double precision,
            entered_unit=s->>'entered_unit',rpe=(s->>'rpe')::double precision,is_completed=(s->>'is_completed')::boolean,
            notes=s->>'notes',set_type=s->>'set_type',logged_at=coalesce((s->>'logged_at')::timestamptz,(p_data->>'logged_at')::timestamptz),
            time_seconds=(s->>'time_seconds')::integer,distance_meters=(s->>'distance_meters')::double precision,calories=(s->>'calories')::double precision,
            equipment_instance_id=(s->>'equipment_instance_id')::uuid,equipment_model_id=(s->>'equipment_model_id')::uuid,
            entry_mode=s->>'entry_mode',entered_value_kg=(s->>'entered_value_kg')::numeric,
            added_total_resistance_kg=(s->>'added_total_resistance_kg')::numeric,
            effective_total_resistance_kg=(s->>'effective_total_resistance_kg')::numeric,
            base_resistance_snapshot_kg=(s->>'base_resistance_snapshot_kg')::numeric,
            calculator_version=coalesce((s->>'calculator_version')::integer,1),
            equipment_snapshot=nullif(s->'equipment_snapshot','null'::jsonb),calculation_snapshot=nullif(s->'calculation_snapshot','null'::jsonb)
          WHERE sync_id=set_uuid AND workout_exercise_id=child_id;
        ELSE
          IF NOT EXISTS(SELECT 1 FROM public.routine_sets WHERE sync_id=set_uuid AND routine_exercise_id=child_id) THEN
            IF NOT private.saker_sync_is_uuid_v7(set_uuid) THEN RAISE EXCEPTION 'New set identities require UUIDv7.' USING ERRCODE = '23514'; END IF;
            INSERT INTO public.routine_sets(sync_id,routine_exercise_id) VALUES(set_uuid,child_id);
          END IF;
          IF (s->>'target_reps')::bigint < 0 OR (s->>'target_weight_kg')::numeric < 0 OR (s->>'target_rpe')::numeric NOT BETWEEN 0 AND 10 THEN
            RAISE EXCEPTION 'Invalid routine set targets.' USING ERRCODE = '23514';
          END IF;
          UPDATE public.routine_sets SET set_number=(s->>'set_number')::integer,sync_position=set_index,
            target_reps=(s->>'target_reps')::integer,target_weight_kg=(s->>'target_weight_kg')::double precision,
            target_rpe=(s->>'target_rpe')::double precision,set_type=s->>'set_type'
          WHERE sync_id=set_uuid AND routine_exercise_id=child_id;
        END IF;
        set_index := set_index + 1;
      END LOOP;
      IF p_type = 'workout' THEN
        DELETE FROM public.exercise_sets WHERE workout_exercise_id=child_id AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(e->'sets'));
      ELSE
        DELETE FROM public.routine_sets WHERE routine_exercise_id=child_id AND sync_id NOT IN (SELECT (value->>'id')::uuid FROM jsonb_array_elements(e->'sets'));
      END IF;
      exercise_index := exercise_index + 1;
    END LOOP;
    IF p_type = 'workout' THEN
      DELETE FROM public.workout_exercises WHERE workout_id=head_id AND user_id=p_user AND sync_id NOT IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_data->'exercises'));
    ELSE
      DELETE FROM public.routine_exercises WHERE routine_id=head_id AND user_id=p_user AND sync_id NOT IN(SELECT (value->>'id')::uuid FROM jsonb_array_elements(p_data->'exercises'));
    END IF;
  END IF;
  DELETE FROM private.workout_sync_write_context WHERE transaction_id=pg_current_xact_id();
  PERFORM private.saker_workout_capture(p_user,p_type,p_id);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_workout_fields(jsonb,jsonb,text[]), private.saker_workout_validate(text,text,uuid,jsonb),
  private.saker_workout_write(uuid,text,text,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.saker_sync_apply_operation(
  p_user_id uuid,
  p_request_id uuid,
  p_client_version bigint,
  p_operation jsonb,
  p_server_time timestamp with time zone
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_operation_id uuid;
  v_device_id uuid;
  v_entity_id uuid;
  v_entity_type text;
  v_command_name text;
  v_domain_name text;
  v_base_version bigint;
  v_payload_version integer;
  v_operation_created_at timestamp with time zone;
  v_payload jsonb;
  v_request_digest bytea;
  v_prior_receipt private.sync_receipts%ROWTYPE;
  v_operation_result jsonb;
  v_current_version bigint;
  v_row_exists boolean;
  v_canonical_record jsonb;
  v_weight_value double precision;
  v_water_numeric numeric;
  v_water_value bigint;
  v_logged_time timestamp with time zone;
  v_deleted_time timestamp with time zone;
  v_source_value text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_operation,
    ARRAY[
      'operation_id',
      'device_id',
      'entity_type',
      'entity_id',
      'command',
      'base_version',
      'payload_version',
      'created_at',
      'payload'
    ]::text[]
  ), false) THEN
    RAISE EXCEPTION 'A sync operation has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  v_operation_id := (p_operation ->> 'operation_id')::uuid;
  v_device_id := (p_operation ->> 'device_id')::uuid;
  v_entity_id := (p_operation ->> 'entity_id')::uuid;
  v_entity_type := p_operation ->> 'entity_type';
  v_command_name := p_operation ->> 'command';
  v_base_version := (p_operation ->> 'base_version')::bigint;
  v_payload_version := (p_operation ->> 'payload_version')::integer;
  v_operation_created_at := (p_operation ->> 'created_at')::timestamptz;
  v_payload := p_operation -> 'payload';

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(v_operation_id),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_uuid_v7(v_device_id),
      false
    ) THEN
    RAISE EXCEPTION 'Operation and device IDs must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF v_base_version NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'base_version is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF v_payload_version <> 1 THEN
    RAISE EXCEPTION 'payload_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  v_domain_name := CASE v_entity_type
    WHEN 'weight_entry' THEN 'weight'
    WHEN 'water_entry' THEN 'water'
    WHEN 'workout' THEN 'workout'
    WHEN 'routine' THEN 'workout'
    WHEN 'custom_exercise' THEN 'workout'
  END;
  IF v_domain_name IS NULL THEN
    RAISE EXCEPTION 'entity_type is unsupported.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (v_domain_name = 'workout' AND v_command_name IN (
      'create_' || v_entity_type, 'update_' || v_entity_type, 'delete_' || v_entity_type))
    OR (v_entity_type = 'weight_entry' AND v_command_name IN (
      'create_weight_entry',
      'update_weight_entry',
      'delete_weight_entry'
    ))
    OR (v_entity_type = 'water_entry' AND v_command_name IN (
      'create_water_entry',
      'update_water_entry',
      'delete_water_entry'
    ))
  ) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_require_device(
    p_user_id,
    v_device_id,
    p_client_version
  );

  v_request_digest := private.saker_sync_token_digest(p_operation::text);

  SELECT receipt.*
  INTO v_prior_receipt
  FROM private.sync_receipts AS receipt
  WHERE receipt.user_id = p_user_id
    AND receipt.operation_id = v_operation_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_prior_receipt.request_digest <> v_request_digest THEN
      RETURN private.saker_sync_rejected_result(
        v_operation_id,
        'operation_id_reused',
        'The operation ID was already used for different input.'
      );
    END IF;

    IF v_prior_receipt.operation_result ->> 'operation_status' = 'applied' THEN
      RETURN v_prior_receipt.operation_result
        || pg_catalog.jsonb_build_object('operation_status', 'duplicate');
    END IF;
    RETURN v_prior_receipt.operation_result;
  END IF;

  IF v_operation_created_at > p_server_time + interval '5 minutes' THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'operation_created_in_future',
      'The operation timestamp is too far in the future.'
    );
  ELSIF v_operation_created_at < p_server_time - interval '365 days' THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'operation_receipt_expired',
      'The operation is outside the idempotency-retention window.'
    );
  ELSIF v_command_name LIKE 'create\_%' ESCAPE '\'
    AND NOT private.saker_sync_is_uuid_v7(v_entity_id) THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_entity_id',
      'New synchronized entities require a UUIDv7 identity.'
    );
  END IF;

  IF v_operation_result IS NOT NULL THEN
    PERFORM private.saker_sync_store_receipt(
      p_user_id,
      v_operation_id,
      v_device_id,
      p_request_id,
      v_request_digest,
      v_domain_name,
      v_entity_type,
      v_entity_id,
      v_command_name,
      v_operation_result,
      p_server_time
    );
    RETURN v_operation_result;
  END IF;

  -- Structural payload mistakes are request-level errors. Semantic domain
  -- values are per-operation rejections and receive durable receipts.
  IF v_domain_name = 'workout' THEN
    PERFORM private.saker_workout_validate(v_entity_type, v_command_name, v_entity_id, v_payload);
  ELSIF v_command_name IN ('create_weight_entry', 'update_weight_entry') THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['weight_kg', 'logged_at', 'log_source']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'weight_kg') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'logged_at') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'log_source') <> 'string' THEN
      RAISE EXCEPTION 'Weight payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'logged_at'),
      false
    ) THEN
      RAISE EXCEPTION 'Weight logged_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    -- JSON numeric accepts a wider exponent range than float8. Convert inside
    -- a guarded block so non-representable values follow the stable semantic
    -- rejection path instead of escaping as numeric_value_out_of_range.
    BEGIN
      v_weight_value := (v_payload ->> 'weight_kg')::double precision;
    EXCEPTION WHEN numeric_value_out_of_range THEN
      v_weight_value := NULL;
    END;
    v_logged_time := (v_payload ->> 'logged_at')::timestamptz;
    v_source_value := pg_catalog.lower(
      pg_catalog.btrim(v_payload ->> 'log_source')
    );
    IF v_weight_value IS NULL OR NOT (
      v_weight_value > 0::double precision
      AND v_weight_value < 'Infinity'::double precision
    ) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_weight_kg',
        'weight_kg must be finite and positive.'
      );
    ELSIF pg_catalog.char_length(v_source_value) NOT BETWEEN 1 AND 64 THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_log_source',
        'log_source must contain 1 through 64 characters.'
      );
    END IF;
  ELSIF v_command_name = 'create_water_entry' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['amount_ml', 'logged_at']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'amount_ml') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'logged_at') <> 'string' THEN
      RAISE EXCEPTION 'Water create payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'logged_at'),
      false
    ) THEN
      RAISE EXCEPTION 'Water logged_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    v_water_numeric := (v_payload ->> 'amount_ml')::numeric;
    v_logged_time := (v_payload ->> 'logged_at')::timestamptz;
    IF v_water_numeric NOT BETWEEN 1 AND 2147483647
      OR v_water_numeric <> pg_catalog.trunc(v_water_numeric) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_amount_ml',
        'amount_ml must be a positive signed 32-bit integer.'
      );
    ELSE
      v_water_value := v_water_numeric::bigint;
    END IF;
  ELSIF v_command_name = 'update_water_entry' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['amount_ml']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'amount_ml') <> 'number' THEN
      RAISE EXCEPTION 'Water update payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    v_water_numeric := (v_payload ->> 'amount_ml')::numeric;
    IF v_water_numeric NOT BETWEEN 1 AND 2147483647
      OR v_water_numeric <> pg_catalog.trunc(v_water_numeric) THEN
      v_operation_result := private.saker_sync_rejected_result(
        v_operation_id,
        'invalid_amount_ml',
        'amount_ml must be a positive signed 32-bit integer.'
      );
    ELSE
      v_water_value := v_water_numeric::bigint;
    END IF;
  ELSE
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      v_payload,
      ARRAY['deleted_at']::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'deleted_at') <> 'string' THEN
      RAISE EXCEPTION 'Delete payload has an invalid shape.'
        USING ERRCODE = '22023';
    END IF;
    IF NOT coalesce(
      private.saker_sync_is_offset_timestamp(v_payload ->> 'deleted_at'),
      false
    ) THEN
      RAISE EXCEPTION 'deleted_at must be an offset timestamp.'
        USING ERRCODE = '22023';
    END IF;
    v_deleted_time := (v_payload ->> 'deleted_at')::timestamptz;
  END IF;

  IF v_operation_result IS NOT NULL THEN
    PERFORM private.saker_sync_store_receipt(
      p_user_id,
      v_operation_id,
      v_device_id,
      p_request_id,
      v_request_digest,
      v_domain_name,
      v_entity_type,
      v_entity_id,
      v_command_name,
      v_operation_result,
      p_server_time
    );
    RETURN v_operation_result;
  END IF;

  IF v_command_name LIKE 'create\_%' ESCAPE '\' AND v_base_version <> 0 THEN
    v_operation_result := private.saker_sync_rejected_result(
      v_operation_id,
      'invalid_base_version',
      'Create operations require base_version 0.'
    );
  END IF;

  IF v_operation_result IS NULL AND v_domain_name = 'workout' THEN
    SELECT server_version INTO v_current_version FROM private.sync_entities
    WHERE user_id=p_user_id AND domain='workout' AND entity_id=v_entity_id AND entity_type=v_entity_type;
    v_row_exists := FOUND;
    IF (v_command_name = 'create_' || v_entity_type AND v_row_exists)
      OR (v_command_name <> 'create_' || v_entity_type AND
        (NOT v_row_exists OR v_current_version <> v_base_version OR EXISTS(
          SELECT 1 FROM private.sync_entities WHERE user_id=p_user_id AND domain='workout'
            AND entity_id=v_entity_id AND change_type='delete'))) THEN
      v_operation_result := private.saker_sync_conflict_result(p_user_id,v_operation_id,
        v_domain_name,v_entity_type,v_entity_id,v_base_version);
    ELSE
      BEGIN
        PERFORM private.saker_workout_write(p_user_id,v_entity_type,v_command_name,v_entity_id,v_payload);
      EXCEPTION
        WHEN insufficient_privilege THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'invalid_reference','A referenced record is unavailable.');
        WHEN foreign_key_violation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,
            CASE WHEN v_command_name='delete_custom_exercise' THEN 'exercise_in_use' ELSE 'invalid_reference' END,
            CASE WHEN v_command_name='delete_custom_exercise' THEN 'Remove this exercise from saved workouts and routines before deleting it.' ELSE 'A referenced record is unavailable.' END);
        WHEN unique_violation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'duplicate_workout_identity','An identity or unique value is already in use.');
        WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation THEN
          v_operation_result := private.saker_sync_rejected_result(v_operation_id,'invalid_workout_value','The workout command contains an unsupported value.');
      END;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'create_weight_entry' THEN
    BEGIN
      INSERT INTO public.weight_logs (
        user_id,
        sync_id,
        weight_kg,
        logged_at,
        log_source
      )
      VALUES (
        p_user_id,
        v_entity_id,
        v_weight_value,
        v_logged_time,
        v_source_value
      );
    EXCEPTION WHEN unique_violation THEN
      IF EXISTS (
        SELECT 1
        FROM private.sync_entities AS entity
        WHERE entity.user_id = p_user_id
          AND entity.domain = v_domain_name
          AND entity.entity_id = v_entity_id
      ) THEN
        v_operation_result := private.saker_sync_conflict_result(
          p_user_id,
          v_operation_id,
          v_domain_name,
          v_entity_type,
          v_entity_id,
          v_base_version
        );
      ELSE
        v_operation_result := private.saker_sync_rejected_result(
          v_operation_id,
          'duplicate_weight_entry',
          'The Weight entry conflicts with an existing unique record.'
        );
      END IF;
    END;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'create_water_entry' THEN
    BEGIN
      INSERT INTO public.water_logs (
        user_id,
        sync_id,
        amount_ml,
        logged_at
      )
      VALUES (
        p_user_id,
        v_entity_id,
        v_water_value::integer,
        v_logged_time
      );
    EXCEPTION WHEN unique_violation THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    END;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'update_weight_entry' THEN
    SELECT weight.server_version
    INTO v_current_version
    FROM public.weight_logs AS weight
    WHERE weight.user_id = p_user_id
      AND weight.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      BEGIN
        UPDATE public.weight_logs AS weight
        SET
          weight_kg = v_weight_value,
          logged_at = v_logged_time,
          log_source = v_source_value
        WHERE weight.user_id = p_user_id
          AND weight.sync_id = v_entity_id;
      EXCEPTION WHEN unique_violation THEN
        v_operation_result := private.saker_sync_rejected_result(
          v_operation_id,
          'duplicate_weight_entry',
          'The Weight entry conflicts with an existing unique record.'
        );
      END;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'update_water_entry' THEN
    SELECT water.server_version
    INTO v_current_version
    FROM public.water_logs AS water
    WHERE water.user_id = p_user_id
      AND water.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      UPDATE public.water_logs AS water
      SET amount_ml = v_water_value::integer
      WHERE water.user_id = p_user_id
        AND water.sync_id = v_entity_id;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'delete_weight_entry' THEN
    SELECT weight.server_version
    INTO v_current_version
    FROM public.weight_logs AS weight
    WHERE weight.user_id = p_user_id
      AND weight.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      DELETE FROM public.weight_logs AS weight
      WHERE weight.user_id = p_user_id
        AND weight.sync_id = v_entity_id;
    END IF;
  ELSIF v_operation_result IS NULL
    AND v_command_name = 'delete_water_entry' THEN
    SELECT water.server_version
    INTO v_current_version
    FROM public.water_logs AS water
    WHERE water.user_id = p_user_id
      AND water.sync_id = v_entity_id
    FOR UPDATE;
    v_row_exists := FOUND;

    IF NOT v_row_exists OR v_current_version <> v_base_version THEN
      v_operation_result := private.saker_sync_conflict_result(
        p_user_id,
        v_operation_id,
        v_domain_name,
        v_entity_type,
        v_entity_id,
        v_base_version
      );
    ELSE
      DELETE FROM public.water_logs AS water
      WHERE water.user_id = p_user_id
        AND water.sync_id = v_entity_id;
    END IF;
  END IF;

  IF v_operation_result IS NULL THEN
    SELECT entity.record, entity.server_version
    INTO v_canonical_record, v_current_version
    FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id
      AND entity.domain = v_domain_name
      AND entity.entity_id = v_entity_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Applied operation did not produce a canonical entity.'
        USING ERRCODE = '55000';
    END IF;

    v_operation_result := pg_catalog.jsonb_build_object(
      'operation_id', v_operation_id,
      'operation_status', 'applied',
      'server_version', v_current_version,
      'server_record', coalesce(v_canonical_record, '{}'::jsonb)
    );
  END IF;

  PERFORM private.saker_sync_store_receipt(
    p_user_id,
    v_operation_id,
    v_device_id,
    p_request_id,
    v_request_digest,
    v_domain_name,
    v_entity_type,
    v_entity_id,
    v_command_name,
    v_operation_result,
    p_server_time
  );
  RETURN v_operation_result;
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_push_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  request_id uuid;
  protocol_version integer;
  client_version bigint;
  sent_time timestamp with time zone;
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  commands jsonb;
  operation jsonb;
  operation_results jsonb := '[]'::jsonb;
  operation_count integer;
  first_device uuid;
  lock_domain text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_request,
    ARRAY[
      'request_id',
      'protocol_version',
      'client_version',
      'sent_at',
      'commands'
    ]::text[]
  ), false) THEN
    RAISE EXCEPTION 'Push request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'request_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'sent_at') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'commands') <> 'array' THEN
    RAISE EXCEPTION 'Push request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'request_id'),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_offset_timestamp(p_request ->> 'sent_at'),
      false
    )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric) THEN
    RAISE EXCEPTION 'Push request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  request_id := (p_request ->> 'request_id')::uuid;
  protocol_version := (p_request ->> 'protocol_version')::integer;
  client_version := (p_request ->> 'client_version')::bigint;
  sent_time := (p_request ->> 'sent_at')::timestamptz;
  commands := p_request -> 'commands';

  operation_count := pg_catalog.jsonb_array_length(commands);
  IF operation_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A push must contain 1 through 100 operations.'
      USING ERRCODE = '22023';
  END IF;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  LOOP
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      operation,
      ARRAY[
        'operation_id',
        'device_id',
        'entity_type',
        'entity_id',
        'command',
        'base_version',
        'payload_version',
        'created_at',
        'payload'
      ]::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(operation -> 'operation_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'device_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_type') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'command') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'base_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'payload_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'created_at') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'payload') <> 'object' THEN
      RAISE EXCEPTION 'A sync operation has invalid JSON field types.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT coalesce(
      private.saker_sync_is_uuid_v7_text(operation ->> 'operation_id'),
      false
    )
      OR NOT coalesce(
        private.saker_sync_is_uuid_v7_text(operation ->> 'device_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_uuid_text(operation ->> 'entity_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_offset_timestamp(operation ->> 'created_at'),
        false
      )
      OR (operation ->> 'base_version')::numeric < 0
      OR (operation ->> 'base_version')::numeric > 9007199254740991
      OR (operation ->> 'base_version')::numeric <>
        pg_catalog.trunc((operation ->> 'base_version')::numeric)
      OR (operation ->> 'payload_version')::numeric <> 1 THEN
      RAISE EXCEPTION 'A sync operation has invalid scalar values.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT item ->> 'operation_id'
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate operation IDs.'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT (item ->> 'entity_type') || ':' || (item ->> 'entity_id')
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate entity aggregates.'
      USING ERRCODE = '22023';
  END IF;

  SELECT (item ->> 'device_id')::uuid
  INTO first_device
  FROM pg_catalog.jsonb_array_elements(commands) AS item
  LIMIT 1;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE (item ->> 'device_id')::uuid <> first_device
  ) THEN
    RAISE EXCEPTION 'Every operation must use the same device.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'routine', 'custom_exercise')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  -- P5 must coexist with legacy clients that write these public tables
  -- directly and acquire a stream lock only from their row trigger. Acquire
  -- the per-domain table barriers before any stream lock or domain mutation,
  -- always Weight then Water. This lets in-flight legacy writes finish and
  -- prevents new legacy writes from producing the inverse domain->stream
  -- lock order while this push owns stream rows. SHARE ROW EXCLUSIVE leaves
  -- reads available but intentionally serializes all writers per requested
  -- pilot domain; a later minimum-client cutover can replace this temporary
  -- compatibility cost with a narrower protocol-owned write path.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'weight_entry'
  ) THEN
    LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'water_entry'
  ) THEN
    LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Whole aggregates coexist with legacy row writes. Take every workout table
  -- barrier before device/stream locks, in the same order for every batch.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) item
    WHERE item->>'entity_type' IN ('workout','routine','custom_exercise')) THEN
    -- Planner completion locks a plan row before updating its workout. Block
    -- new SELECT FOR UPDATE operations before taking the workout barriers;
    -- existing planner transactions can finish first. Plain reads stay open.
    LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
    LOCK TABLE public.user_exercises, public.workouts, public.workout_exercises,
      public.exercise_sets, public.routines, public.routine_exercises, public.routine_sets
      IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Device validation follows the domain barriers. Supported account deletion
  -- mutates Weight/Water before deleting auth.users (which cascades devices),
  -- so taking the device row first would recreate a table->device / device->
  -- table cycle. Pull and snapshot do not acquire public-domain table locks;
  -- their device->stream order therefore remains independent of this barrier.
  PERFORM private.saker_sync_require_device(
    caller_id,
    first_device,
    client_version
  );

  -- Acquire idempotency locks in stable order before domain work so concurrent
  -- overlapping batches cannot deadlock by presenting operation IDs in a
  -- different order.
  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    ORDER BY item ->> 'operation_id'
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        caller_id::text || ':' || (operation ->> 'operation_id'),
        53414
      )
    );
  END LOOP;

  -- A mixed-domain batch still returns operation results in caller order, but
  -- it acquires every needed stream row in one global order first. Reversed
  -- Weight/Water batches therefore cannot deadlock on the per-domain cursor
  -- allocator.
  FOR lock_domain IN
    SELECT requested.domain
    FROM (
      SELECT DISTINCT CASE item ->> 'entity_type'
        WHEN 'weight_entry' THEN 'weight'
        WHEN 'water_entry' THEN 'water'
        WHEN 'workout' THEN 'workout'
        WHEN 'routine' THEN 'workout'
        WHEN 'custom_exercise' THEN 'workout'
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
    ) AS requested
    ORDER BY requested.domain
  LOOP
    INSERT INTO private.sync_streams (user_id, domain)
    VALUES (caller_id, lock_domain)
    ON CONFLICT (user_id, domain) DO NOTHING;

    PERFORM 1
    FROM private.sync_streams AS stream
    WHERE stream.user_id = caller_id
      AND stream.domain = lock_domain
    FOR UPDATE;
  END LOOP;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) WITH ORDINALITY
      AS ordered_item(item, ordinal)
    ORDER BY ordinal
  LOOP
    operation_results := operation_results || pg_catalog.jsonb_build_array(
      private.saker_sync_apply_operation(
        caller_id,
        request_id,
        client_version,
        operation,
        server_time
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', request_id,
    'request_status', 'accepted',
    'server_time', server_time,
    'operation_results', operation_results
  );
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_pull_impl(
  p_device_id uuid,
  p_domain text,
  p_protocol_version integer,
  p_client_version bigint,
  p_after_cursor bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  high_water_cursor bigint;
  retention_floor bigint;
  next_cursor bigint;
  has_more boolean;
  page_records jsonb;
BEGIN
  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(p_device_id),
    false
  ) THEN
    RAISE EXCEPTION 'device_id must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workout') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_protocol_version IS NULL OR p_protocol_version <> 1 THEN
    RAISE EXCEPTION 'protocol_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_client_version IS NULL
    OR p_client_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'client_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_after_cursor IS NULL
    OR p_after_cursor NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'after_cursor is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'limit is invalid.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  PERFORM private.saker_sync_require_device(
    caller_id,
    p_device_id,
    p_client_version
  );

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (caller_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  SELECT stream.current_cursor, stream.retention_floor_cursor
  INTO high_water_cursor, retention_floor
  FROM private.sync_streams AS stream
  WHERE stream.user_id = caller_id
    AND stream.domain = p_domain
  FOR UPDATE;

  IF p_after_cursor > high_water_cursor THEN
    RAISE EXCEPTION 'after_cursor is ahead of the server stream.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_checkpoints (
    user_id,
    device_id,
    domain,
    acknowledged_cursor,
    created_at,
    updated_at
  )
  VALUES (
    caller_id,
    p_device_id,
    p_domain,
    p_after_cursor,
    server_time,
    server_time
  )
  ON CONFLICT (user_id, device_id, domain) DO UPDATE
  SET
    acknowledged_cursor = greatest(
      private.sync_checkpoints.acknowledged_cursor,
      EXCLUDED.acknowledged_cursor
    ),
    updated_at = EXCLUDED.updated_at;

  IF p_after_cursor < retention_floor THEN
    RETURN private.saker_sync_create_snapshot(
      caller_id,
      p_device_id,
      p_domain,
      server_time
    );
  END IF;

  WITH bounded_changes AS (
    SELECT
      change.cursor,
      change.entity_type,
      change.entity_id,
      change.change_type,
      change.server_version,
      change.record,
      change.changed_at,
      pg_catalog.row_number() OVER (ORDER BY change.cursor) AS page_ordinal,
      sum(octet_length(coalesce(change.record::text,'')) + 512) OVER (ORDER BY change.cursor) AS page_bytes
    FROM private.sync_changes AS change
    WHERE change.user_id = caller_id
      AND change.domain = p_domain
      AND change.cursor > p_after_cursor
      AND change.cursor <= high_water_cursor
    ORDER BY change.cursor
    LIMIT p_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        (pg_catalog.jsonb_build_object(
          'cursor', page.cursor, 'entity_type', page.entity_type,
          'entity_id', page.entity_id, 'change_type', page.change_type,
          'version', page.server_version, 'changed_at', page.changed_at)
          || CASE WHEN page.change_type = 'upsert' THEN jsonb_build_object('record', page.record)
            ELSE '{}'::jsonb END) ORDER BY page.cursor
      ) FILTER (WHERE page.page_ordinal <= p_limit AND page.page_bytes <= 786432),
      '[]'::jsonb
    ),
    coalesce(
      pg_catalog.max(page.cursor) FILTER (
        WHERE page.page_ordinal <= p_limit AND page.page_bytes <= 786432
      ),
      p_after_cursor
    ),
    pg_catalog.count(*) > count(*) FILTER (WHERE page.page_ordinal <= p_limit AND page.page_bytes <= 786432)
  INTO page_records, next_cursor, has_more
  FROM bounded_changes AS page;

  IF has_more AND jsonb_array_length(page_records) = 0 THEN
    RAISE EXCEPTION 'A canonical aggregate exceeds the response budget.' USING ERRCODE = '22023';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'changes',
    'domain', p_domain,
    'from_cursor', p_after_cursor,
    'next_cursor', next_cursor,
    'has_more', has_more,
    'server_time', server_time,
    'changes', page_records
  );
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_snapshot_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_id uuid := private.saker_sync_require_caller();
  v_server_time timestamp with time zone := pg_catalog.clock_timestamp();
  v_device_id uuid;
  v_domain_name text;
  v_protocol_version integer;
  v_client_version bigint;
  v_snapshot_cursor bigint;
  v_plaintext_token text;
  v_requested_limit integer;
  v_supplied_page_token text;
  v_session_row private.sync_snapshot_sessions%ROWTYPE;
  v_start_ordinal bigint := 0;
  v_has_more boolean;
  v_page_records jsonb;
  v_next_token text;
BEGIN
  IF NOT (
    coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'limit'
      ]::text[]
    ), false)
    OR coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'page_token',
        'limit'
      ]::text[]
    ), false)
  ) THEN
    RAISE EXCEPTION 'Snapshot request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'device_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'domain') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'snapshot_cursor') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'resync_token') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'limit') <> 'number'
    OR (
      p_request ? 'page_token'
      AND pg_catalog.jsonb_typeof(p_request -> 'page_token') <> 'string'
    ) THEN
    RAISE EXCEPTION 'Snapshot request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'device_id'),
    false
  )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric)
    OR (p_request ->> 'snapshot_cursor')::numeric < 0
    OR (p_request ->> 'snapshot_cursor')::numeric > 9007199254740991
    OR (p_request ->> 'snapshot_cursor')::numeric <>
      pg_catalog.trunc((p_request ->> 'snapshot_cursor')::numeric)
    OR (p_request ->> 'limit')::numeric < 1
    OR (p_request ->> 'limit')::numeric > 1000
    OR (p_request ->> 'limit')::numeric <>
      pg_catalog.trunc((p_request ->> 'limit')::numeric) THEN
    RAISE EXCEPTION 'Snapshot request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  v_device_id := (p_request ->> 'device_id')::uuid;
  v_domain_name := p_request ->> 'domain';
  v_protocol_version := (p_request ->> 'protocol_version')::integer;
  v_client_version := (p_request ->> 'client_version')::bigint;
  v_snapshot_cursor := (p_request ->> 'snapshot_cursor')::bigint;
  v_plaintext_token := p_request ->> 'resync_token';
  v_requested_limit := (p_request ->> 'limit')::integer;

  IF v_domain_name NOT IN ('weight', 'water', 'workout') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF v_plaintext_token IS NULL
    OR pg_catalog.char_length(v_plaintext_token) NOT BETWEEN 1 AND 4096
    OR v_plaintext_token ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'resync_token is invalid.'
      USING ERRCODE = '22023';
  END IF;

  IF p_request ? 'page_token' THEN
    v_supplied_page_token := p_request ->> 'page_token';
    IF pg_catalog.char_length(v_supplied_page_token) NOT BETWEEN 1 AND 4096
      OR v_supplied_page_token ~ '[[:space:][:cntrl:]]' THEN
      RAISE EXCEPTION 'page_token is invalid.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM private.saker_sync_lock_account(v_caller_id);

  PERFORM private.saker_sync_require_device(
    v_caller_id,
    v_device_id,
    v_client_version
  );

  SELECT session.*
  INTO v_session_row
  FROM private.sync_snapshot_sessions AS session
  WHERE session.user_id = v_caller_id
    AND session.device_id = v_device_id
    AND session.domain = v_domain_name
    AND session.snapshot_cursor = v_snapshot_cursor
    AND session.token_digest = private.saker_sync_token_digest(
      v_plaintext_token
    )
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The resync token is invalid for this replica.'
      USING ERRCODE = '22023';
  END IF;
  IF v_session_row.expires_at <= v_server_time THEN
    RAISE EXCEPTION 'The resync token has expired.'
      USING ERRCODE = '22023';
  END IF;

  IF v_supplied_page_token IS NOT NULL THEN
    SELECT snapshot_record.ordinal
    INTO v_start_ordinal
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.page_token = v_supplied_page_token;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'page_token is invalid for this snapshot.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  WITH bounded_records AS (
    SELECT
      snapshot_record.ordinal,
      snapshot_record.page_token,
      snapshot_record.entity_type,
      snapshot_record.entity_id,
      snapshot_record.server_version,
      snapshot_record.changed_at,
      snapshot_record.record,
      pg_catalog.row_number() OVER (
        ORDER BY snapshot_record.ordinal
      ) AS page_ordinal,
      sum(octet_length(snapshot_record.record::text) + 512) OVER (ORDER BY snapshot_record.ordinal) AS page_bytes
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.ordinal > v_start_ordinal
    ORDER BY snapshot_record.ordinal
    LIMIT v_requested_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', 'upsert',
          'version', page.server_version,
          'changed_at', page.changed_at,
          'record', page.record
        ) ORDER BY page.ordinal
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit AND page.page_bytes <= 786432),
      '[]'::jsonb
    ),
    pg_catalog.count(*) > count(*) FILTER (WHERE page.page_ordinal <= v_requested_limit AND page.page_bytes <= 786432),
    (
      pg_catalog.array_agg(
        page.page_token ORDER BY page.ordinal DESC
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit AND page.page_bytes <= 786432)
    )[1]::text
  INTO v_page_records, v_has_more, v_next_token
  FROM bounded_records AS page;

  IF v_has_more AND jsonb_array_length(v_page_records) = 0 THEN
    RAISE EXCEPTION 'A canonical aggregate exceeds the response budget.' USING ERRCODE = '22023';
  END IF;
  IF NOT v_has_more THEN
    UPDATE private.sync_snapshot_sessions AS session
    SET completed_at = coalesce(
      session.completed_at,
      v_server_time
    )
    WHERE session.session_id = v_session_row.session_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'domain', v_domain_name, 'snapshot_cursor', v_snapshot_cursor,
    'has_more', v_has_more, 'server_time', v_server_time, 'records', v_page_records)
    || CASE WHEN v_has_more THEN jsonb_build_object('next_page_token', v_next_token) ELSE '{}'::jsonb END;
END;
$function$;

-- Populated seeding above uses the same canonical validator as every later
-- legacy or API capture; any unrepresentable row aborts this whole migration.


ALTER TABLE private.workout_sync_write_context OWNER TO postgres;
DO $owners$ DECLARE signature regprocedure; BEGIN
  FOR signature IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.proname IN ('saker_workout_display','saker_workout_canonical','saker_workout_capture',
      'saker_workout_prepare_row','saker_workout_capture_row','saker_workout_context_must_close','saker_workout_fields',
      'saker_workout_validate','saker_workout_validate_canonical','saker_workout_write') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',signature);
  END LOOP;
END; $owners$;

-- Reconcile a planner link only from an acknowledged whole-workout revision.
-- Undo must clear both sides of the completed-workout link. Otherwise a
-- delayed post-acknowledgement projector could silently complete it again.
CREATE OR REPLACE FUNCTION public.clear_planned_workout_completion(p_planned_workout_id bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE caller_id uuid := auth.uid(); planned public.planned_workouts%ROWTYPE;
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Not authenticated.'; END IF;
  SELECT * INTO planned FROM public.planned_workouts
    WHERE id=p_planned_workout_id AND user_id=caller_id FOR UPDATE;
  IF planned.id IS NULL THEN RAISE EXCEPTION 'Planned workout not found.'; END IF;
  UPDATE public.workouts SET planned_workout_id=NULL
    WHERE id=planned.completed_workout_id AND user_id=caller_id
      AND planned_workout_id=p_planned_workout_id;
  UPDATE public.planned_workouts SET is_completed=false,completed_workout_id=NULL,
    completed_health_activity_id=NULL,updated_at=now()
    WHERE id=p_planned_workout_id AND user_id=caller_id RETURNING * INTO planned;
  RETURN jsonb_build_object('planned_workout_id',planned.id,'is_completed',planned.is_completed,
    'is_skipped',planned.is_skipped,'completed_workout_id',planned.completed_workout_id,
    'completed_health_activity_id',planned.completed_health_activity_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.clear_planned_workout_completion(bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.clear_planned_workout_completion(bigint) TO authenticated;
COMMENT ON FUNCTION public.clear_planned_workout_completion(bigint) IS
  'Owner-only undo clears planner completion and its matching workout backlink; sync captures the newer workout revision.';

-- Reconcile a planner link only from an acknowledged whole-workout revision.
-- The existing planner RPC retains lineage, ownership and conflict behavior.
CREATE FUNCTION private.saker_sync_reconcile_workout_plan_impl(
  p_workout_sync_id uuid, p_server_version bigint
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE caller_id uuid := private.saker_sync_require_caller(); workout public.workouts%ROWTYPE;
  version bigint; result jsonb;
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id=caller_id AND NOT coalesce(is_anonymous,false)
  ) THEN RAISE EXCEPTION 'Authentication required.' USING ERRCODE='42501'; END IF;
  IF p_workout_sync_id IS NULL OR p_server_version IS NULL OR p_server_version < 1 THEN
    RAISE EXCEPTION 'Invalid acknowledged workout revision.' USING ERRCODE='22023';
  END IF;
  -- Same table-before-stream order as workout pushes and legacy completion.
  LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
  LOCK TABLE public.user_exercises, public.workouts, public.workout_exercises,
    public.exercise_sets, public.routines, public.routine_exercises, public.routine_sets
    IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO workout FROM public.workouts WHERE user_id=caller_id AND sync_id=p_workout_sync_id;
  SELECT server_version INTO version FROM private.sync_entities
    WHERE user_id=caller_id AND domain='workout' AND entity_type='workout' AND entity_id=p_workout_sync_id;
  IF workout.id IS NULL OR version IS DISTINCT FROM p_server_version THEN
    RETURN jsonb_build_object('status','stale');
  END IF;
  IF workout.planned_workout_id IS NULL THEN
    RETURN jsonb_build_object('status','not_applicable');
  END IF;
  IF EXISTS (SELECT 1 FROM public.planned_workouts WHERE id=workout.planned_workout_id
    AND user_id=caller_id AND is_completed AND completed_workout_id=workout.id) THEN
    RETURN jsonb_build_object('status','complete');
  END IF;
  BEGIN
    result := public.complete_planned_workout(workout.planned_workout_id, workout.id, NULL);
  EXCEPTION WHEN raise_exception OR unique_violation THEN
    -- Business conflicts never undo an already acknowledged workout. The
    -- caller shows a planner action item; unexpected database failures escape.
    RETURN jsonb_build_object('status','blocked');
  END;
  IF result->>'is_completed' IS DISTINCT FROM 'true'
    OR (result->>'completed_workout_id')::bigint IS DISTINCT FROM workout.id THEN
    RAISE EXCEPTION 'Planner completion returned inconsistent state.' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('status','complete');
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_sync_reconcile_workout_plan_impl(uuid,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION public.saker_sync_reconcile_workout_plan(p_workout_sync_id uuid,p_server_version bigint)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
  SELECT private.saker_sync_reconcile_workout_plan_impl(p_workout_sync_id,p_server_version);
$function$;
REVOKE ALL ON FUNCTION public.saker_sync_reconcile_workout_plan(uuid,bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_reconcile_workout_plan(uuid,bigint) TO authenticated;
COMMENT ON FUNCTION public.saker_sync_reconcile_workout_plan(uuid,bigint) IS
  'Owner-only, revision-checked planner projection after workout acknowledgement. Never replaces a newer edit.';

CREATE OR REPLACE FUNCTION public.saker_sync_contract_version()
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $function$
  SELECT 2::integer;
$function$;
ALTER FUNCTION public.saker_sync_contract_version() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.saker_sync_contract_version() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_contract_version() TO anon,authenticated,service_role;
COMMENT ON FUNCTION public.saker_sync_contract_version() IS
  'Installed Saker sync database contract: v2 adds whole workout/routine/custom-definition aggregates to v1 Weight/Water.';
NOTIFY pgrst, 'reload schema';
COMMIT;
