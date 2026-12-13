-- LF-P9B: planner/recovery compounds on the accepted receipt/cursor engine.
-- Forward-only. Production/staging deployment and rollout remain separately gated.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $preflight$ BEGIN
  IF public.saker_sync_contract_version() <> 3 THEN
    RAISE EXCEPTION 'P9B requires the accepted nutrition/workout sync contract.';
  END IF;
END; $preflight$;


ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check, ADD CONSTRAINT sync_streams_domain_check CHECK(domain IN ('weight','water','workout','nutrition','planner'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check, ADD CONSTRAINT sync_checkpoints_domain_check CHECK(domain IN ('weight','water','workout','nutrition','planner'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check, ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK(domain IN ('weight','water','workout','nutrition','planner'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check, ADD CONSTRAINT sync_entities_domain_type_check CHECK((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check, ADD CONSTRAINT sync_changes_domain_type_check CHECK((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check, ADD CONSTRAINT sync_receipts_domain_type_check CHECK((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check, ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')));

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
  IF p_domain NOT IN ('weight','water','workout','nutrition','planner') THEN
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
    OR (p_domain = 'water' AND p_entity_type = 'water_entry') OR (p_domain = 'workout' AND p_entity_type IN ('workout','routine','custom_exercise')) OR (p_domain='nutrition' AND p_entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision'))
    OR (p_domain='planner' AND p_entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))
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

CREATE TABLE private.planner_sync_write_context (
  transaction_id xid8 PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  touched jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(touched)='array')
);
ALTER TABLE private.planner_sync_write_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.planner_sync_write_context FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON TABLE private.planner_sync_write_context IS
  'Internal transaction-scoped planner/workout capture set; must be empty at commit.';


ALTER TABLE public.training_programs ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.training_programs ADD CONSTRAINT training_programs_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.planned_workouts ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_workouts ADD CONSTRAINT planned_workouts_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.planned_recovery_sessions ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_recovery_sessions ADD CONSTRAINT planned_recovery_sessions_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.planned_workout_steps ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_workout_steps ADD CONSTRAINT planned_workout_steps_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.planned_workout_exercises ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_workout_exercises ADD CONSTRAINT planned_workout_exercises_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.planned_workout_sets ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.planned_workout_sets ADD CONSTRAINT planned_workout_sets_sync_id_key UNIQUE(sync_id);

CREATE FUNCTION private.saker_planner_rules(p_type text)
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
 SELECT CASE p_type

 WHEN 'training_program' THEN '{"id":"uuid","legacy_id":"positive","name":"string","description":"string?","is_active":"boolean","created_at":"timestamp","updated_at":"timestamp","start_date":"date?","current_phase":"string?","phase_schedule":"json?"}'::jsonb

 WHEN 'planned_workout' THEN '{"id":"uuid","legacy_id":"positive","program_id":"uuid?","name":"string","workout_type":"string","scheduled_date":"date?","day_of_week":"integer?","sort_order":"integer","duration_minutes":"integer?","notes":"string?","target_distance_m":"number?","target_pace_sec_per_km":"number?","target_hr_zone":"integer?","is_completed":"boolean","completed_workout_id":"uuid?","created_at":"timestamp","updated_at":"timestamp","is_skipped":"boolean","completed_health_activity_id":"positive?","plan_session_id":"positive?","builder_session_type_key":"string?","builder_session_type_label":"string?","source_template_id":"uuid?","source_template_version_id":"uuid?","session_snapshot":"json?","materialization_hash":"string?","is_current":"boolean","superseded_at":"timestamp?","superseded_by_planned_workout_id":"uuid?","planned_workout_steps":"array","planned_workout_exercises":"array"}'::jsonb

 WHEN 'planned_recovery' THEN '{"id":"uuid","legacy_id":"positive","program_id":"uuid?","scheduled_date":"date?","day_of_week":"integer?","sort_order":"integer","recovery_type":"string","duration_minutes":"integer","notes":"string?","is_completed":"boolean","created_at":"timestamp","updated_at":"timestamp"}'::jsonb

 WHEN 'recovery_session' THEN '{"id":"uuid","legacy_id":"uuid","recovery_type":"string","started_at":"timestamp","ended_at":"timestamp","duration_seconds":"integer","source":"string","planned_recovery_session_id":"uuid?","notes":"string?","temperature_celsius":"number?","created_at":"timestamp","updated_at":"timestamp"}'::jsonb

 WHEN 'planned_step' THEN '{"id":"uuid","legacy_id":"positive","planned_workout_id":"uuid","step_order":"integer","step_type":"string","duration_type":"string","duration_value":"number?","target_type":"string","target_value":"number?","target_low":"number?","target_high":"number?","repeat_count":"integer?","repeat_group":"integer?","description":"string?","notes":"string?","created_at":"timestamp","distance_unit":"string?"}'::jsonb

 WHEN 'planned_exercise' THEN '{"id":"uuid","legacy_id":"positive","planned_workout_id":"uuid","exercise_id":"uuid?","user_exercise_id":"uuid?","exercise_name":"string","order_index":"integer","rest_timer_seconds":"integer?","warmup_rest_timer_seconds":"integer?","target_sets":"integer?","target_reps":"integer?","notes":"string?","planned_workout_sets":"array"}'::jsonb

 WHEN 'planned_set' THEN '{"id":"uuid","legacy_id":"positive","planned_workout_exercise_id":"uuid","set_number":"integer","target_reps":"integer","target_weight_kg":"number?","target_rpe":"number?","set_type":"string?","target_duration_seconds":"integer?"}'::jsonb

 END;
$function$;


CREATE FUNCTION private.saker_planner_canonical(p_user uuid,p_type text,p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb;
BEGIN
  CASE p_type

  WHEN 'training_program' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id) INTO data FROM public.training_programs t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_workout' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user),'completed_workout_id',(SELECT r.sync_id FROM public.workouts r WHERE r.id=t.completed_workout_id AND r.user_id=p_user),'superseded_by_planned_workout_id',(SELECT r.sync_id FROM public.planned_workouts r WHERE r.id=t.superseded_by_planned_workout_id AND r.user_id=p_user),'planned_workout_steps',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_id',t.sync_id) ORDER BY s.step_order,s.id) FROM public.planned_workout_steps s WHERE s.planned_workout_id=t.id),'[]'::jsonb),'planned_workout_exercises',coalesce((SELECT jsonb_agg((to_jsonb(e)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',e.sync_id,'legacy_id',e.id,'planned_workout_id',t.sync_id,'planned_workout_sets',coalesce((SELECT jsonb_agg((to_jsonb(s)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',s.sync_id,'legacy_id',s.id,'planned_workout_exercise_id',e.sync_id) ORDER BY s.set_number,s.id) FROM public.planned_workout_sets s WHERE s.planned_workout_exercise_id=e.id),'[]'::jsonb)) ORDER BY e.order_index,e.id) FROM public.planned_workout_exercises e WHERE e.planned_workout_id=t.id),'[]'::jsonb)) INTO data FROM public.planned_workouts t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'planned_recovery' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.sync_id,'legacy_id',t.id,'program_id',(SELECT r.sync_id FROM public.training_programs r WHERE r.id=t.program_id AND r.user_id=p_user)) INTO data FROM public.planned_recovery_sessions t WHERE t.user_id=p_user AND t.sync_id=p_id;

  WHEN 'recovery_session' THEN SELECT (to_jsonb(t)-ARRAY['id','user_id','sync_id'])||jsonb_build_object('id',t.id,'legacy_id',t.id,'planned_recovery_session_id',(SELECT r.sync_id FROM public.planned_recovery_sessions r WHERE r.id=t.planned_recovery_session_id AND r.user_id=p_user)) INTO data FROM public.recovery_sessions t WHERE t.user_id=p_user AND t.id=p_id;

  ELSE RAISE EXCEPTION 'Unknown planner aggregate.' USING ERRCODE='22023';
  END CASE;
  RETURN data;
END;
$function$;

CREATE FUNCTION private.saker_planner_fields(p_type text,p_data jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE rules jsonb:=private.saker_planner_rules(p_type); metadata text[]; required text[];
BEGIN
  IF rules IS NULL OR jsonb_typeof(p_data) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid planner record type.' USING ERRCODE='22023';
  END IF;
  SELECT coalesce(array_agg(key),'{}'::text[]) INTO metadata FROM jsonb_each_text(rules) WHERE value LIKE 'json%';
  IF NOT p_data ?& metadata THEN RAISE EXCEPTION 'Missing planner provenance.' USING ERRCODE='22023'; END IF;
  SELECT coalesce(array_agg(key),'{}'::text[]) INTO required FROM jsonb_each(rules-metadata);
  -- Reuse the accepted strict scalar, date and offset/microsecond validators.
  -- PostgreSQL already parses retained metadata as JSON; no client patch edits it.
  PERFORM private.saker_nutrition_fields(p_data-metadata,rules-metadata,required);
END;
$function$;

CREATE FUNCTION private.saker_planner_validate_canonical(p_type text,p_id uuid,p_data jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE child jsonb; item jsonb; ids uuid[]:=ARRAY[p_id]; legacy_steps bigint[]:='{}';
  legacy_exercises bigint[]:='{}'; legacy_sets bigint[]:='{}'; child_id uuid; legacy_id bigint;
BEGIN
  PERFORM private.saker_planner_fields(p_type,p_data);
  IF (p_data->>'id')::uuid IS DISTINCT FROM p_id THEN
    RAISE EXCEPTION 'Planner canonical identity changed.' USING ERRCODE='22023';
  END IF;
  IF p_type='training_program' AND jsonb_typeof(p_data->'phase_schedule')='array' AND EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_data->'phase_schedule') x WHERE jsonb_typeof(x)<>'object') THEN
    RAISE EXCEPTION 'Unsupported planner phase schedule.' USING ERRCODE='22023';
  END IF;
  IF p_type IN ('planned_workout','planned_recovery') AND p_data->>'day_of_week' IS NOT NULL
    AND (p_data->>'day_of_week')::integer NOT BETWEEN 0 AND 6 THEN
    RAISE EXCEPTION 'Invalid recurring planner day.' USING ERRCODE='22023';
  END IF;
  IF p_type='planned_workout' THEN
    IF (p_data->>'source_template_id' IS NULL)<>(p_data->>'source_template_version_id' IS NULL)
      OR (p_data->>'superseded_at' IS NOT NULL AND (p_data->>'is_current')::boolean)
      OR (p_data->>'completed_workout_id' IS NOT NULL AND p_data->>'completed_health_activity_id' IS NOT NULL)
      OR ((p_data->>'completed_workout_id' IS NOT NULL OR p_data->>'completed_health_activity_id' IS NOT NULL)
          AND (NOT (p_data->>'is_completed')::boolean OR (p_data->>'is_skipped')::boolean)) THEN
      RAISE EXCEPTION 'Inconsistent planner lifecycle.' USING ERRCODE='22023';
    END IF;
    FOR child IN SELECT value FROM jsonb_array_elements(p_data->'planned_workout_steps') LOOP
      PERFORM private.saker_planner_fields('planned_step',child);
      child_id:=(child->>'id')::uuid; legacy_id:=(child->>'legacy_id')::bigint;
      IF child_id=ANY(ids) OR legacy_id=ANY(legacy_steps) OR (child->>'planned_workout_id')::uuid<>p_id THEN
        RAISE EXCEPTION 'Invalid planner step identity or parent.' USING ERRCODE='22023';
      END IF;
      ids:=array_append(ids,child_id); legacy_steps:=array_append(legacy_steps,legacy_id);
    END LOOP;
    FOR child IN SELECT value FROM jsonb_array_elements(p_data->'planned_workout_exercises') LOOP
      PERFORM private.saker_planner_fields('planned_exercise',child);
      child_id:=(child->>'id')::uuid; legacy_id:=(child->>'legacy_id')::bigint;
      IF child_id=ANY(ids) OR legacy_id=ANY(legacy_exercises) OR (child->>'planned_workout_id')::uuid<>p_id
        OR (child->>'exercise_id' IS NULL)=(child->>'user_exercise_id' IS NULL) THEN
        RAISE EXCEPTION 'Invalid planned exercise identity or source.' USING ERRCODE='22023';
      END IF;
      ids:=array_append(ids,child_id); legacy_exercises:=array_append(legacy_exercises,legacy_id);
      FOR item IN SELECT value FROM jsonb_array_elements(child->'planned_workout_sets') LOOP
        PERFORM private.saker_planner_fields('planned_set',item);
        child_id:=(item->>'id')::uuid; legacy_id:=(item->>'legacy_id')::bigint;
        IF child_id=ANY(ids) OR legacy_id=ANY(legacy_sets)
          OR item->>'planned_workout_exercise_id'<>child->>'id'
          OR (item->>'target_duration_seconds' IS NOT NULL AND (item->>'target_duration_seconds')::bigint<0) THEN
          RAISE EXCEPTION 'Invalid planned set identity or duration.' USING ERRCODE='22023';
        END IF;
        ids:=array_append(ids,child_id); legacy_sets:=array_append(legacy_sets,legacy_id);
      END LOOP;
    END LOOP;
  ELSIF p_type='recovery_session' THEN
    IF (p_data->>'legacy_id')::uuid<>p_id OR (p_data->>'duration_seconds')::bigint<=0
      OR (p_data->>'ended_at')::timestamptz<=(p_data->>'started_at')::timestamptz
      OR p_data->>'recovery_type' NOT IN ('stretch','foam_roll','sauna','cold_plunge','massage','yoga')
      OR p_data->>'source' NOT IN ('timer_planned','timer_manual','manual_planned','manual_unscheduled') THEN
      RAISE EXCEPTION 'Invalid recovery interval or provenance.' USING ERRCODE='22023';
    END IF;
  END IF;
END;
$function$;


CREATE FUNCTION private.saker_planner_capture(p_user uuid,p_type text,p_id uuid,p_force boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE head private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user) THEN RETURN NULL; END IF;
  UPDATE private.planner_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN NULL; END IF;
  INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,'planner') ON CONFLICT(user_id,domain) DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain='planner' FOR UPDATE;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=p_id;
  IF FOUND AND head.entity_type<>p_type THEN RAISE EXCEPTION 'Planner UUID already assigned.' USING ERRCODE='23505'; END IF;
  data:=private.saker_planner_canonical(p_user,p_type,p_id);
  IF data IS NULL AND (head.entity_id IS NULL OR head.change_type='delete') THEN RETURN NULL; END IF;
  IF data IS NOT NULL AND head.change_type='delete' THEN
    RAISE EXCEPTION 'A deleted planner identity cannot be recreated.' USING ERRCODE='23505';
  END IF;
  IF NOT p_force AND data IS NOT NULL AND head.change_type='upsert' AND head.record->'data'=data THEN RETURN NULL; END IF;
  next_version:=coalesce(head.server_version,0)+1;
  IF data IS NOT NULL THEN
    PERFORM private.saker_planner_validate_canonical(p_type,p_id,data);
    canonical:=jsonb_build_object('sync_id',p_id,'server_version',next_version,'payload_version',1,'entity_type',p_type,'data',data);
    IF octet_length(canonical::text)+512>786432 THEN
      RAISE EXCEPTION 'Planner aggregate exceeds the sync response limit.' USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN private.saker_sync_record_change(p_user,'planner',p_type,p_id,next_version,
    CASE WHEN data IS NULL THEN 'delete' ELSE 'upsert' END,canonical,clock_timestamp(),head.entity_id IS NULL);
END;
$function$;

CREATE FUNCTION private.saker_planner_prepare_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE n jsonb:=to_jsonb(NEW); o jsonb; owner_id uuid; parent_key text; parent_owner uuid;
BEGIN
  IF TG_TABLE_NAME='planned_workout_sets' THEN
    SELECT user_id INTO owner_id FROM public.planned_workout_exercises WHERE id=(n->>'planned_workout_exercise_id')::bigint;
  ELSE owner_id:=(n->>'user_id')::uuid; END IF;
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Planner owner is required.' USING ERRCODE='42501'; END IF;
  parent_key:=CASE TG_TABLE_NAME WHEN 'planned_workout_steps' THEN 'planned_workout_id'
    WHEN 'planned_workout_exercises' THEN 'planned_workout_id' WHEN 'planned_workout_sets' THEN 'planned_workout_exercise_id' END;
  IF TG_OP='UPDATE' THEN
    o:=to_jsonb(OLD);
    IF n->'id' IS DISTINCT FROM o->'id' OR n->'user_id' IS DISTINCT FROM o->'user_id'
      OR n->'sync_id' IS DISTINCT FROM o->'sync_id'
      OR (parent_key IS NOT NULL AND n->parent_key IS DISTINCT FROM o->parent_key) THEN
      RAISE EXCEPTION 'Planner ownership, identity and child parent are immutable.' USING ERRCODE='42501';
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('planned_workout_steps','planned_workout_exercises') AND NOT EXISTS(
    SELECT 1 FROM public.planned_workouts WHERE id=(n->>'planned_workout_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Planner parent is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME IN ('planned_workouts','planned_recovery_sessions') AND n->>'program_id' IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.training_programs WHERE id=(n->>'program_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Training program is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='planned_workouts' THEN
    IF n->>'completed_workout_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.workouts
      WHERE id=(n->>'completed_workout_id')::bigint AND user_id=owner_id) THEN
      RAISE EXCEPTION 'Completed workout is not owned.' USING ERRCODE='42501';
    END IF;
    IF n->>'completed_health_activity_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.health_activities
      WHERE id=(n->>'completed_health_activity_id')::bigint AND user_id=owner_id) THEN
      RAISE EXCEPTION 'Completed health activity is not owned.' USING ERRCODE='42501';
    END IF;
    IF n->>'superseded_by_planned_workout_id' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.planned_workouts
      WHERE id=(n->>'superseded_by_planned_workout_id')::bigint AND user_id=owner_id) THEN
      RAISE EXCEPTION 'Replacement plan is not owned.' USING ERRCODE='42501';
    END IF;
  END IF;
  IF TG_TABLE_NAME='planned_workout_exercises' AND n->>'user_exercise_id' IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.user_exercises WHERE id=(n->>'user_exercise_id')::uuid AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Custom exercise is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='recovery_sessions' AND n->>'planned_recovery_session_id' IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.planned_recovery_sessions WHERE id=(n->>'planned_recovery_session_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Recovery plan is not owned.' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_planner_capture_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  owner_id uuid; entity_id uuid; kind text:=TG_ARGV[0];
BEGIN
  IF TG_TABLE_NAME IN ('planned_workout_steps','planned_workout_exercises') THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.planned_workouts WHERE id=(data->>'planned_workout_id')::bigint;
  ELSIF TG_TABLE_NAME='planned_workout_sets' THEN
    SELECT p.user_id,p.sync_id INTO owner_id,entity_id FROM public.planned_workouts p
      JOIN public.planned_workout_exercises e ON e.planned_workout_id=p.id WHERE e.id=(data->>'planned_workout_exercise_id')::bigint;
  ELSE
    owner_id:=(data->>'user_id')::uuid;
    entity_id:=(CASE kind WHEN 'recovery_session' THEN data->>'id' ELSE data->>'sync_id' END)::uuid;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_planner_capture(owner_id,kind,entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE FUNCTION private.saker_planner_context_must_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM private.planner_sync_write_context WHERE transaction_id=NEW.transaction_id) THEN
    RAISE EXCEPTION 'Planner command did not finalize canonical effects.' USING ERRCODE='55000';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER planner_sync_context_must_close AFTER INSERT ON private.planner_sync_write_context
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_planner_context_must_close();


CREATE OR REPLACE FUNCTION private.saker_workout_capture(p_user uuid, p_type text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE current_entity private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint;
BEGIN
  -- Account erasure removes the whole stream. FK cascades must not recreate it.
  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM private.workout_sync_write_context c
    WHERE c.transaction_id = pg_current_xact_id() AND c.user_id = p_user
      AND c.entity_type = p_type AND c.entity_id = p_id) THEN RETURN; END IF;

  UPDATE private.planner_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN; END IF;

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


CREATE FUNCTION private.saker_planner_validate(p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE command text:=p_operation->>'command'; kind text:=p_operation->>'entity_type';
  identity text:=p_operation->>'entity_id'; payload jsonb:=p_operation->'payload';
  effects jsonb:=payload->'expected_effects'; item jsonb; session jsonb; rules jsonb;
  primary_type text; primary_id text; ids text[]; exact_ids boolean:=false;
BEGIN
  IF p_operation->'payload_version' IS DISTINCT FROM '1'::jsonb OR jsonb_typeof(effects) IS DISTINCT FROM 'array'
    OR jsonb_array_length(effects) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Planner requires bounded version-1 effects.' USING ERRCODE='22023';
  END IF;
  FOR item IN SELECT e FROM jsonb_array_elements(effects) e LOOP
    PERFORM private.saker_nutrition_fields(item,'{"entity_type":"string","entity_id":"uuid","base_version":"base","change_type":"string"}',ARRAY['entity_type','entity_id','base_version','change_type']);
    IF item->>'entity_type' NOT IN ('planned_workout','planned_recovery','recovery_session','workout')
      OR item->>'change_type' NOT IN ('upsert','delete')
      OR (item->>'entity_type'='workout' AND (item->>'change_type'<>'upsert' OR (item->>'base_version')::bigint=0)) THEN
      RAISE EXCEPTION 'Invalid planner effect.' USING ERRCODE='22023';
    END IF;
  END LOOP;
  IF kind NOT IN ('planned_workout','planned_recovery','recovery_session')
    OR (SELECT count(*)<>count(DISTINCT (e->>'entity_type',e->>'entity_id')) FROM jsonb_array_elements(effects) e)
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'=kind AND e->>'entity_id'=identity AND e->'base_version'=p_operation->'base_version') THEN
    RAISE EXCEPTION 'Planner effect identity mismatch.' USING ERRCODE='22023';
  END IF;
  CASE command
  WHEN 'move_planned_workouts' THEN
    rules:='{"ids":"array","target_date":"date"}'; primary_type:='planned_workout';primary_id:=identity;exact_ids:=true;
  WHEN 'delete_planned_workouts' THEN
    rules:='{"ids":"array"}';primary_type:='planned_workout';primary_id:=identity;
  WHEN 'swap_planned_workouts' THEN
    rules:='{"id_a":"uuid","id_b":"uuid","permanent":"boolean","date_a":"date?","date_b":"date?"}';
    primary_type:='planned_workout';primary_id:=payload->>'id_a';
  WHEN 'set_planned_workout_skipped' THEN
    rules:='{"id":"uuid","skipped":"boolean"}';primary_type:='planned_workout';primary_id:=payload->>'id';
  WHEN 'clear_planned_workout_completion' THEN
    rules:='{"id":"uuid"}';primary_type:='planned_workout';primary_id:=payload->>'id';
  WHEN 'complete_planned_workout' THEN
    rules:='{"requested_id":"uuid","completed_workout_id":"uuid?","health_activity_id":"positive?"}';
    primary_type:='planned_workout';primary_id:=identity;
  WHEN 'set_planned_recovery_completed' THEN
    rules:='{"id":"uuid","completed":"boolean"}';primary_type:='planned_recovery';primary_id:=payload->>'id';
  WHEN 'log_recovery_session' THEN
    rules:='{"session":"object?","planned_recovery_session_id":"uuid?"}';session:=payload->'session';
    IF session='null'::jsonb THEN primary_type:='planned_recovery';primary_id:=payload->>'planned_recovery_session_id';
    ELSE primary_type:='recovery_session';primary_id:=session->>'id'; END IF;
  WHEN 'update_recovery_session' THEN
    rules:='{"id":"uuid","started_at":"timestamp","ended_at":"timestamp","notes":"string?","temperature_celsius":"number?"}';
    primary_type:='recovery_session';primary_id:=payload->>'id';
  WHEN 'delete_recovery_session' THEN
    rules:='{"id":"uuid"}';primary_type:='recovery_session';primary_id:=payload->>'id';
  ELSE RAISE EXCEPTION 'Unsupported planner command.' USING ERRCODE='22023';
  END CASE;
  rules:=rules||'{"expected_effects":"array"}'::jsonb;
  PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules)));
  IF primary_type IS DISTINCT FROM kind OR primary_id IS DISTINCT FROM identity THEN
    RAISE EXCEPTION 'Planner primary does not match its command.' USING ERRCODE='22023';
  END IF;
  IF payload ? 'ids' THEN
    IF jsonb_array_length(payload->'ids') NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid planner target list.' USING ERRCODE='22023'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(payload->'ids') LOOP
      PERFORM private.saker_nutrition_fields(jsonb_build_object('id',item),'{"id":"uuid"}',ARRAY['id']);
    END LOOP;
    ids:=ARRAY(SELECT jsonb_array_elements_text(payload->'ids'));
    IF cardinality(ids)<>(SELECT count(DISTINCT value) FROM unnest(ids) value) OR NOT identity=ANY(ids)
      OR EXISTS(SELECT 1 FROM unnest(ids) target WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e
        WHERE e->>'entity_type'='planned_workout' AND e->>'entity_id'=target
          AND e->>'change_type'=CASE WHEN command='delete_planned_workouts' THEN 'delete' ELSE 'upsert' END))
      OR (exact_ids AND jsonb_array_length(effects)<>cardinality(ids)) THEN
      RAISE EXCEPTION 'Planner targets and effects differ.' USING ERRCODE='22023';
    END IF;
    IF command='delete_planned_workouts' AND EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e
      WHERE e->>'entity_type' NOT IN ('planned_workout','workout')
        OR (e->>'entity_type'='planned_workout' AND (e->>'change_type'='delete')<>(e->>'entity_id'=ANY(ids)))) THEN
      RAISE EXCEPTION 'Invalid planner deletion effects.' USING ERRCODE='22023';
    END IF;
  ELSIF command='swap_planned_workouts' THEN
    IF payload->>'id_a'=payload->>'id_b' OR (NOT (payload->>'permanent')::boolean AND (payload->>'date_a' IS NULL OR payload->>'date_b' IS NULL))
      OR jsonb_array_length(effects)<>2 OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE
        e->>'entity_type'<>'planned_workout' OR e->>'entity_id' NOT IN (payload->>'id_a',payload->>'id_b') OR e->>'change_type'<>'upsert') THEN
      RAISE EXCEPTION 'Invalid planner swap effects.' USING ERRCODE='22023';
    END IF;
  ELSIF command IN ('clear_planned_workout_completion','set_planned_workout_skipped','complete_planned_workout') THEN
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type' NOT IN ('planned_workout','workout') OR e->>'change_type'<>'upsert') THEN
      RAISE EXCEPTION 'Invalid planner completion effects.' USING ERRCODE='22023';
    END IF;
    IF command='complete_planned_workout' THEN
      IF (payload->>'completed_workout_id' IS NOT NULL AND payload->>'health_activity_id' IS NOT NULL)
        OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout')<>
          (CASE WHEN payload->>'completed_workout_id' IS NULL THEN 0 ELSE 1 END)
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout' AND e->>'entity_id' IS DISTINCT FROM payload->>'completed_workout_id') THEN
        RAISE EXCEPTION 'Invalid completion activity.' USING ERRCODE='22023';
      END IF;
    ELSIF (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='planned_workout')<>1
      OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='workout')>1
      OR (command='set_planned_workout_skipped' AND payload->'skipped'='false'::jsonb AND jsonb_array_length(effects)<>1) THEN
      RAISE EXCEPTION 'Invalid completion effect count.' USING ERRCODE='22023';
    END IF;
  ELSIF command='set_planned_recovery_completed' OR (command='log_recovery_session' AND session='null'::jsonb) THEN
    IF jsonb_array_length(effects)<>1 OR effects->0->>'change_type'<>'upsert' THEN
      RAISE EXCEPTION 'Invalid recovery plan effect.' USING ERRCODE='22023';
    END IF;
  ELSIF command='log_recovery_session' THEN
    rules:='{"id":"uuid","recovery_type":"string","started_at":"timestamp","ended_at":"timestamp","source":"string","notes":"string?","temperature_celsius":"number?"}';
    PERFORM private.saker_nutrition_fields(session,rules,ARRAY(SELECT jsonb_object_keys(rules)));
    IF NOT private.saker_sync_is_uuid_v7((session->>'id')::uuid)
      OR (session->>'ended_at')::timestamptz<=(session->>'started_at')::timestamptz
      OR session->>'recovery_type' NOT IN ('stretch','foam_roll','sauna','cold_plunge','massage','yoga')
      OR session->>'source' NOT IN ('timer_planned','timer_manual','manual_planned','manual_unscheduled')
      OR jsonb_array_length(effects)<>(CASE WHEN payload->>'planned_recovery_session_id' IS NULL THEN 1 ELSE 2 END)
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'change_type'<>'upsert' OR NOT (
        (e->>'entity_type'='recovery_session' AND e->>'entity_id'=identity AND e->'base_version'='0'::jsonb)
        OR (e->>'entity_type'='planned_recovery' AND e->>'entity_id'=payload->>'planned_recovery_session_id'))) THEN
      RAISE EXCEPTION 'Invalid recovery creation effects.' USING ERRCODE='22023';
    END IF;
  ELSE
    IF command='update_recovery_session' AND (payload->>'ended_at')::timestamptz<=(payload->>'started_at')::timestamptz THEN
      RAISE EXCEPTION 'Recovery interval must be positive.' USING ERRCODE='22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='recovery_session')<>1
      OR (SELECT count(*) FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='planned_recovery')>1
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type' NOT IN ('recovery_session','planned_recovery')
        OR e->>'change_type'<>CASE WHEN e->>'entity_type'='recovery_session' AND command='delete_recovery_session' THEN 'delete' ELSE 'upsert' END) THEN
      RAISE EXCEPTION 'Invalid recovery edit effects.' USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN effects;
END;
$function$;


CREATE FUNCTION private.saker_planner_legacy_id(p_user uuid,p_type text,p_id uuid)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE result bigint;
BEGIN
  CASE p_type
    WHEN 'planned_workout' THEN SELECT id INTO result FROM public.planned_workouts WHERE user_id=p_user AND sync_id=p_id;
    WHEN 'planned_recovery' THEN SELECT id INTO result FROM public.planned_recovery_sessions WHERE user_id=p_user AND sync_id=p_id;
    WHEN 'workout' THEN SELECT id INTO result FROM public.workouts WHERE user_id=p_user AND sync_id=p_id;
    ELSE RAISE EXCEPTION 'Unsupported planner reference.' USING ERRCODE='22023';
  END CASE;
  IF result IS NULL THEN RAISE EXCEPTION 'Planner reference is unavailable.' USING ERRCODE='42501'; END IF;
  RETURN result;
END;
$function$;

CREATE FUNCTION private.saker_planner_write(p_user uuid,p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; command text:=p_operation->>'command';
  identity uuid:=(p_operation->>'entity_id')::uuid; ids bigint[]; legacy_id bigint; second_id bigint;
  workout_id bigint; plan_id bigint; session jsonb:=payload->'session'; reply jsonb;
  planned public.planned_recovery_sessions%ROWTYPE; touched jsonb; effect jsonb; data jsonb;
BEGIN
  IF auth.uid() IS DISTINCT FROM p_user THEN RAISE EXCEPTION 'Planner caller mismatch.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user);
  CASE command
  WHEN 'move_planned_workouts','delete_planned_workouts' THEN
    SELECT array_agg(private.saker_planner_legacy_id(p_user,'planned_workout',value::uuid)) INTO ids
      FROM jsonb_array_elements_text(payload->'ids');
    IF command='move_planned_workouts' THEN
      PERFORM public.move_planned_workouts_to_date(ids,(payload->>'target_date')::date);
    ELSE
      -- FK actions clear every workout backlink and surviving lineage reference.
      DELETE FROM public.planned_workouts WHERE user_id=p_user AND id=ANY(ids);
    END IF;
  WHEN 'swap_planned_workouts' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_a')::uuid);
    second_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'id_b')::uuid);
    PERFORM public.swap_planned_workouts(legacy_id,second_id,(payload->>'permanent')::boolean,(payload->>'date_a')::date,(payload->>'date_b')::date);
  WHEN 'clear_planned_workout_completion','set_planned_workout_skipped' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',identity);
    IF command='clear_planned_workout_completion' OR (payload->>'skipped')::boolean THEN
      PERFORM public.clear_planned_workout_completion(legacy_id);
    END IF;
    IF command='set_planned_workout_skipped' THEN
      UPDATE public.planned_workouts SET is_skipped=(payload->>'skipped')::boolean,updated_at=now()
        WHERE id=legacy_id AND user_id=p_user;
    END IF;
  WHEN 'complete_planned_workout' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_workout',(payload->>'requested_id')::uuid);
    IF payload->>'completed_workout_id' IS NOT NULL THEN
      workout_id:=private.saker_planner_legacy_id(p_user,'workout',(payload->>'completed_workout_id')::uuid);
    END IF;
    reply:=public.complete_planned_workout(legacy_id,workout_id,(payload->>'health_activity_id')::bigint);
    IF (reply->>'planned_workout_id')::bigint<>private.saker_planner_legacy_id(p_user,'planned_workout',identity) THEN
      RAISE EXCEPTION 'Planner replacement target changed.' USING ERRCODE='P9B01';
    END IF;
  WHEN 'set_planned_recovery_completed' THEN
    legacy_id:=private.saker_planner_legacy_id(p_user,'planned_recovery',identity);
    UPDATE public.planned_recovery_sessions SET is_completed=(payload->>'completed')::boolean,updated_at=now()
      WHERE id=legacy_id AND user_id=p_user;
  WHEN 'log_recovery_session' THEN
    IF payload->>'planned_recovery_session_id' IS NOT NULL THEN
      plan_id:=private.saker_planner_legacy_id(p_user,'planned_recovery',(payload->>'planned_recovery_session_id')::uuid);
      SELECT * INTO planned FROM public.planned_recovery_sessions WHERE id=plan_id AND user_id=p_user;
    END IF;
    IF session='null'::jsonb THEN
      IF plan_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.recovery_sessions WHERE user_id=p_user AND planned_recovery_session_id=plan_id) THEN
        RAISE EXCEPTION 'Previously logged recovery changed.' USING ERRCODE='P9B01';
      END IF;
    ELSE
      IF plan_id IS NOT NULL AND (planned.recovery_type IS DISTINCT FROM session->>'recovery_type'
        OR EXISTS(SELECT 1 FROM public.recovery_sessions WHERE user_id=p_user AND planned_recovery_session_id=plan_id)) THEN
        RAISE EXCEPTION 'Recovery plan or prior session changed.' USING ERRCODE='P9B01';
      END IF;
      INSERT INTO public.recovery_sessions(id,user_id,recovery_type,started_at,ended_at,duration_seconds,source,
        planned_recovery_session_id,notes,temperature_celsius)
      VALUES(identity,p_user,session->>'recovery_type',(session->>'started_at')::timestamptz,(session->>'ended_at')::timestamptz,
        greatest(round(extract(epoch FROM ((session->>'ended_at')::timestamptz-(session->>'started_at')::timestamptz)))::integer,1),
        session->>'source',plan_id,nullif(btrim(coalesce(session->>'notes','')),''),(session->>'temperature_celsius')::double precision);
    END IF;
    IF plan_id IS NOT NULL THEN UPDATE public.planned_recovery_sessions SET is_completed=true,updated_at=now()
      WHERE id=plan_id AND user_id=p_user; END IF;
  WHEN 'update_recovery_session' THEN
    PERFORM public.update_recovery_session(identity,(payload->>'started_at')::timestamptz,(payload->>'ended_at')::timestamptz,
      payload->>'notes',(payload->>'temperature_celsius')::double precision);
  WHEN 'delete_recovery_session' THEN
    PERFORM public.delete_recovery_session(identity);
  ELSE RAISE EXCEPTION 'Unsupported planner command.' USING ERRCODE='22023';
  END CASE;
  DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id()
    RETURNING planner_sync_write_context.touched INTO touched;
  -- Match both directions: a command may neither modify an undeclared record
  -- nor manufacture a revision for an unrelated declared record.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(touched) t WHERE NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(payload->'expected_effects') e
      WHERE e->>'entity_type'=t->>'entity_type' AND e->>'entity_id'=t->>'entity_id'))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'expected_effects') e WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(touched) t
        WHERE e->>'entity_type'=t->>'entity_type' AND e->>'entity_id'=t->>'entity_id')) THEN
    RAISE EXCEPTION 'Planner dependency membership changed.' USING ERRCODE='P9B01';
  END IF;
  FOR effect IN SELECT e FROM jsonb_array_elements(payload->'expected_effects') e
    ORDER BY CASE e->>'entity_type' WHEN 'planned_workout' THEN 0 WHEN 'planned_recovery' THEN 1
      WHEN 'recovery_session' THEN 2 ELSE 3 END,e->>'entity_id'
  LOOP
    IF effect->>'entity_type'='workout' THEN
      data:=private.saker_workout_canonical(p_user,'workout',(effect->>'entity_id')::uuid);
    ELSE data:=private.saker_planner_canonical(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid); END IF;
    IF (data IS NULL) IS DISTINCT FROM (effect->>'change_type'='delete') THEN
      RAISE EXCEPTION 'Planner effect did not produce its declared state.' USING ERRCODE='23514';
    END IF;
    IF effect->>'entity_type'='workout' THEN
      PERFORM private.saker_workout_capture(p_user,'workout',(effect->>'entity_id')::uuid);
    ELSE PERFORM private.saker_planner_capture(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid,true); END IF;
  END LOOP;
END;
$function$;


CREATE FUNCTION private.saker_planner_apply_operation(p_user uuid,p_request uuid,p_client bigint,
  p_operation jsonb,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
  device_id uuid:=(p_operation->>'device_id')::uuid; identity uuid:=(p_operation->>'entity_id')::uuid;
  kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
  digest bytea:=private.saker_sync_token_digest(p_operation::text);
  prior_receipt private.sync_receipts%ROWTYPE; head private.sync_entities%ROWTYPE;
  effects jsonb; effect jsonb; conflicts jsonb:='[]'; result jsonb; changes jsonb;
  created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict jsonb;
  expects_new boolean; allows_create boolean; conflict_needed boolean; effect_domain text;
BEGIN
  PERFORM private.saker_sync_require_device(p_user,device_id,p_client);
  SELECT * INTO prior_receipt FROM private.sync_receipts WHERE user_id=p_user AND sync_receipts.operation_id=v_operation_id FOR UPDATE;
  IF FOUND THEN
    IF prior_receipt.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(v_operation_id,'operation_id_reused','The operation ID was already used for different input.'); END IF;
    RETURN prior_receipt.operation_result||CASE WHEN prior_receipt.operation_result->>'operation_status'='applied'
      THEN '{"operation_status":"duplicate"}'::jsonb ELSE '{}'::jsonb END;
  END IF;
  effects:=private.saker_planner_validate(p_operation);
  IF created>p_now+interval '5 minutes' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_created_in_future','The operation timestamp is too far in the future.');
  ELSIF created<p_now-interval '365 days' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
  END IF;
  IF result IS NULL THEN
    FOR effect IN SELECT e FROM jsonb_array_elements(effects) e LOOP
      effect_domain:=CASE WHEN effect->>'entity_type'='workout' THEN 'workout' ELSE 'planner' END;
      SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain=effect_domain AND entity_id=(effect->>'entity_id')::uuid;
      IF FOUND AND head.entity_type<>effect->>'entity_type' THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_planner_identity','An identity is already in use.'); EXIT;
      END IF;
      expects_new:=command='log_recovery_session' AND effect->>'entity_type'='recovery_session';
      allows_create:=expects_new;
      conflict_needed:=CASE WHEN head.entity_id IS NULL THEN (effect->>'base_version')::bigint<>0 OR NOT allows_create
        ELSE expects_new OR head.server_version<>(effect->>'base_version')::bigint OR head.change_type='delete' END;
      IF conflict_needed THEN
        IF head.entity_id IS NULL THEN
          conflict:=jsonb_build_object('code','entity_not_found','entity_type',effect->>'entity_type','entity_id',effect->>'entity_id',
            'base_version',effect->'base_version','server_version',NULL);
        ELSE
          conflict:=private.saker_sync_conflict_result(p_user,v_operation_id,effect_domain,head.entity_type,head.entity_id,(effect->>'base_version')::bigint)->'conflict';
        END IF;
        conflicts:=conflicts||jsonb_build_array(conflict);
      ELSIF head.entity_id IS NULL AND NOT private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid) THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'invalid_entity_id','New synchronized entities require a UUIDv7 identity.'); EXIT;
      END IF;
    END LOOP;
  END IF;
  IF result IS NULL AND jsonb_array_length(conflicts)>0 THEN
    result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','conflict','effect_conflicts',conflicts);
    IF octet_length(result::text)+4096>2097152 THEN
      result:=private.saker_sync_rejected_result(v_operation_id,'planner_conflict_too_large','Refresh the complete planner snapshot before reviewing this change.');
    END IF;
  END IF;
  IF result IS NULL THEN
    BEGIN
      PERFORM private.saker_planner_write(p_user,p_operation);
      SELECT jsonb_agg(jsonb_build_object('cursor',c.cursor,'entity_type',c.entity_type,'entity_id',c.entity_id,
        'version',c.server_version,'change_type',c.change_type,'changed_at',c.changed_at)
        || CASE WHEN c.change_type='upsert' THEN jsonb_build_object('record',c.record) ELSE '{}'::jsonb END ORDER BY c.domain,c.cursor)
        INTO changes FROM private.sync_changes c JOIN jsonb_array_elements(effects) e
          ON c.entity_id=(e->>'entity_id')::uuid AND c.entity_type=e->>'entity_type'
          AND c.server_version=(e->>'base_version')::bigint+1
        WHERE c.user_id=p_user AND c.domain=CASE WHEN e->>'entity_type'='workout' THEN 'workout' ELSE 'planner' END;
      IF jsonb_array_length(changes) IS DISTINCT FROM jsonb_array_length(effects) THEN
        RAISE EXCEPTION 'Planner write failed to publish every effect exactly once.' USING ERRCODE='55000';
      END IF;
      SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=identity;
      result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','applied','server_version',head.server_version,
        'server_record',coalesce(head.record,'{}'::jsonb),'effects',changes);
      IF octet_length(result::text)+4096>2097152 THEN
        RAISE EXCEPTION 'Planner compound acknowledgement exceeds response limit.' USING ERRCODE='22023';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'P9B01' THEN result:=private.saker_sync_rejected_result(v_operation_id,'planner_dependencies_changed','Dependent planner records changed. Refresh and review this complete action.');
      WHEN insufficient_privilege OR foreign_key_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'invalid_reference','A referenced planner record is unavailable.');
      WHEN raise_exception THEN result:=private.saker_sync_rejected_result(v_operation_id,'planner_rule_blocked','The planner action is blocked by an existing domain rule.');
      WHEN unique_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_planner_identity','A planner identity or unique value is already in use.');
      WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation OR invalid_parameter_value THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'invalid_planner_value','The planner command cannot be applied to these records.');
    END;
  END IF;
  PERFORM private.saker_sync_store_receipt(p_user,v_operation_id,device_id,p_request,digest,'planner',kind,identity,command,result,p_now);
  RETURN result;
END;
$function$;


CREATE FUNCTION private.saker_planner_lock_tables()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.health_activities,public.planned_workouts IN EXCLUSIVE MODE;
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions,
    public.planned_workout_steps,public.planned_workout_exercises,public.planned_workout_sets,
    public.user_exercises,public.workouts,public.workout_exercises,public.exercise_sets,
    public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_operation->>'entity_type' IN ('planned_workout','planned_recovery','recovery_session') THEN
    RETURN private.saker_planner_apply_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
  END IF;
  IF p_operation->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision') THEN
    RETURN private.saker_nutrition_apply_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
  END IF;
  RETURN private.saker_sync_apply_measurement_workout_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'routine', 'custom_exercise','food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision','planned_workout','planned_recovery','recovery_session')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  IF octet_length(p_request::text)>1048576 OR EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE octet_length((c->'payload')::text)>65536) THEN
    RAISE EXCEPTION 'Sync request exceeds the payload budget.' USING ERRCODE='22023';
  END IF;
  IF operation_count<>1 AND EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c
    WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision','planned_workout','planned_recovery','recovery_session')) THEN
    RAISE EXCEPTION 'Compound commands require a single-command push.' USING ERRCODE='22023';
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

  -- Legacy planner/workout rows and compound writes share the same public
  -- tables. Take their barriers before any device or stream lock.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(commands) item WHERE item->>'entity_type'
    IN ('workout','routine','custom_exercise','planned_workout','planned_recovery','recovery_session')) THEN
    PERFORM private.saker_planner_lock_tables();
  END IF;

  -- Legacy recipe/custom-food/goal cascades acquire their parents before
  -- dependent rows. Acquire these barriers before the stream/device lock.
  -- Plain reads remain available. The single-command nutrition request cannot
  -- invert these barriers with another sync domain.
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) THEN
    LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
      public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
      public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
      public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;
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
        WHEN 'planned_workout' THEN 'planner'
        WHEN 'planned_recovery' THEN 'planner'
        WHEN 'recovery_session' THEN 'planner'
        ELSE 'nutrition'
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
      UNION
      SELECT paired.domain FROM (VALUES ('planner'),('workout')) paired(domain)
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type'
        IN ('workout','routine','custom_exercise','planned_workout','planned_recovery','recovery_session'))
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workout', 'nutrition', 'planner') THEN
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

  IF v_domain_name NOT IN ('weight', 'water', 'workout', 'nutrition', 'planner') THEN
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

CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Preserve the existing account-lifetime barrier and idempotent missing-user
  -- cleanup. Sync for this account finishes before deletion can start.
  PERFORM 1 FROM auth.users AS account WHERE account.id = p_user_id FOR UPDATE;

  LOCK TABLE public.weight_logs,public.water_logs IN SHARE ROW EXCLUSIVE MODE;
  PERFORM private.saker_planner_lock_tables();

  -- Different accounts still share relation locks. The legacy core deletes
  -- fasting before food/custom-food, whereas legacy parent cascades require
  -- nutrition pushes to lock the parents first. Pre-acquire exactly the push
  -- barriers before entering the core so neither path can hold the other's
  -- later relation lock. Plain reads remain available.
  LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
    public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
    public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
    public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;

  RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END;
$function$;


CREATE OR REPLACE FUNCTION public.log_recovery_session(p_recovery_type text, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_source text, p_planned_recovery_session_id bigint DEFAULT NULL::bigint, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _planned public.planned_recovery_sessions%ROWTYPE;
  _existing public.recovery_sessions%ROWTYPE;
  _session public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  IF p_recovery_type IS NULL OR btrim(p_recovery_type) = '' THEN
    RAISE EXCEPTION 'A recovery type is required.';
  END IF;

  IF p_recovery_type NOT IN (
    'stretch',
    'foam_roll',
    'sauna',
    'cold_plunge',
    'massage',
    'yoga'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery type.';
  END IF;

  IF p_source IS NULL OR btrim(p_source) = '' THEN
    RAISE EXCEPTION 'A recovery source is required.';
  END IF;

  IF p_source NOT IN (
    'timer_planned',
    'timer_manual',
    'manual_planned',
    'manual_unscheduled'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery source.';
  END IF;

  IF p_started_at IS NULL OR p_ended_at IS NULL THEN
    RAISE EXCEPTION 'Recovery session start and end times are required.';
  END IF;

  IF p_ended_at <= p_started_at THEN
    RAISE EXCEPTION 'Recovery session end time must be after the start time.';
  END IF;

  _duration_seconds := GREATEST(
    ROUND(EXTRACT(EPOCH FROM (p_ended_at - p_started_at)))::INT,
    1
  );

  IF p_planned_recovery_session_id IS NOT NULL THEN
    SELECT *
      INTO _planned
      FROM public.planned_recovery_sessions prs
     WHERE prs.id = p_planned_recovery_session_id
       AND prs.user_id = _caller
     LIMIT 1;

    IF _planned.id IS NULL THEN
      RAISE EXCEPTION 'Planned recovery session not found.';
    END IF;

    IF _planned.recovery_type IS DISTINCT FROM p_recovery_type THEN
      RAISE EXCEPTION 'Planned recovery type does not match the logged session.';
    END IF;

    SELECT *
      INTO _existing
      FROM public.recovery_sessions rs
     WHERE rs.planned_recovery_session_id = p_planned_recovery_session_id
       AND rs.user_id = _caller
     LIMIT 1;

    IF _existing.id IS NOT NULL THEN
      UPDATE public.planned_recovery_sessions
         SET is_completed = true,
             updated_at = now()
       WHERE id = _planned.id;

      RETURN to_jsonb(_existing);
    END IF;
  END IF;

  INSERT INTO public.recovery_sessions (
    user_id,
    recovery_type,
    started_at,
    ended_at,
    duration_seconds,
    source,
    planned_recovery_session_id,
    notes,
    temperature_celsius
  ) VALUES (
    _caller,
    p_recovery_type,
    p_started_at,
    p_ended_at,
    _duration_seconds,
    p_source,
    p_planned_recovery_session_id,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    p_temperature_celsius
  )
  RETURNING * INTO _session;

  IF p_planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = true,
           updated_at = now()
     WHERE id = p_planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_session);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_recovery_session(p_recovery_session_id uuid, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _session public.recovery_sessions%ROWTYPE;
  _updated public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  SELECT *
    INTO _session
    FROM public.recovery_sessions rs
   WHERE rs.id = p_recovery_session_id
     AND rs.user_id = _caller
   LIMIT 1;

  IF _session.id IS NULL THEN
    RAISE EXCEPTION 'Recovery session not found.';
  END IF;

  IF p_started_at IS NULL OR p_ended_at IS NULL THEN
    RAISE EXCEPTION 'Recovery session start and end times are required.';
  END IF;

  IF p_ended_at <= p_started_at THEN
    RAISE EXCEPTION 'Recovery session end time must be after the start time.';
  END IF;

  _duration_seconds := GREATEST(
    ROUND(EXTRACT(EPOCH FROM (p_ended_at - p_started_at)))::INT,
    1
  );

  UPDATE public.recovery_sessions
     SET started_at = p_started_at,
         ended_at = p_ended_at,
         duration_seconds = _duration_seconds,
         notes = NULLIF(btrim(COALESCE(p_notes, '')), ''),
         temperature_celsius = p_temperature_celsius
   WHERE id = _session.id
     AND user_id = _caller
  RETURNING * INTO _updated;

  IF _updated.planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = true,
           updated_at = now()
     WHERE id = _updated.planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_updated);
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_recovery_session(p_recovery_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _deleted public.recovery_sessions%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  DELETE
    FROM public.recovery_sessions rs
   WHERE rs.id = p_recovery_session_id
     AND rs.user_id = _caller
  RETURNING * INTO _deleted;

  IF _deleted.id IS NULL THEN
    RAISE EXCEPTION 'Recovery session not found.';
  END IF;

  IF _deleted.planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = false,
           updated_at = now()
     WHERE id = _deleted.planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_deleted);
END;
$function$;


-- Fail before publishing a baseline if legacy relationships would disappear
-- from an owner-scoped canonical projection. Never repair ownership silently.
DO $ownership$ BEGIN
  IF EXISTS(SELECT 1 FROM public.planned_workouts c LEFT JOIN public.training_programs p ON p.id=c.program_id
      WHERE c.program_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_recovery_sessions c LEFT JOIN public.training_programs p ON p.id=c.program_id
      WHERE c.program_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workout_steps c LEFT JOIN public.planned_workouts p ON p.id=c.planned_workout_id WHERE c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workout_exercises c LEFT JOIN public.planned_workouts p ON p.id=c.planned_workout_id WHERE c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workout_exercises c LEFT JOIN public.user_exercises p ON p.id=c.user_exercise_id
      WHERE c.user_exercise_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workout_sets c LEFT JOIN public.planned_workout_exercises p ON p.id=c.planned_workout_exercise_id WHERE p.id IS NULL)
    OR EXISTS(SELECT 1 FROM public.recovery_sessions c LEFT JOIN public.planned_recovery_sessions p ON p.id=c.planned_recovery_session_id
      WHERE c.planned_recovery_session_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workouts c LEFT JOIN public.workouts p ON p.id=c.completed_workout_id
      WHERE c.completed_workout_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workouts c LEFT JOIN public.health_activities p ON p.id=c.completed_health_activity_id
      WHERE c.completed_health_activity_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.planned_workouts c LEFT JOIN public.planned_workouts p ON p.id=c.superseded_by_planned_workout_id
      WHERE c.superseded_by_planned_workout_id IS NOT NULL AND c.user_id IS DISTINCT FROM p.user_id) THEN
    RAISE EXCEPTION 'Planner has invalid legacy ownership; migration requires explicit remediation.' USING ERRCODE='23514';
  END IF;
END; $ownership$;

DO $install$ DECLARE item record; root record; identity_column text; BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('training_programs','training_program'),('planned_workouts','planned_workout'),
    ('planned_recovery_sessions','planned_recovery'),('recovery_sessions','recovery_session'),
    ('planned_workout_steps','planned_workout'),('planned_workout_exercises','planned_workout'),
    ('planned_workout_sets','planned_workout')
  ) AS tables(table_name,entity_type) LOOP
    EXECUTE format('CREATE TRIGGER zz_saker_planner_prepare BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_planner_prepare_row()',item.table_name);
    EXECUTE format('CREATE TRIGGER zz_saker_planner_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_planner_capture_row(%L)',item.table_name,item.entity_type);
    IF item.table_name IN ('planned_workout_steps','planned_workout_exercises','planned_workout_sets') THEN CONTINUE; END IF;
    identity_column:=CASE item.entity_type WHEN 'recovery_session' THEN 'id' ELSE 'sync_id' END;
    FOR root IN EXECUTE format('SELECT user_id,%I AS sync_id FROM public.%I ORDER BY user_id,%I',identity_column,item.table_name,identity_column) LOOP
      IF root.user_id IS NULL OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=root.user_id) THEN
        RAISE EXCEPTION 'Planner has orphaned legacy ownership; migration requires explicit remediation.' USING ERRCODE='23514';
      END IF;
      PERFORM private.saker_planner_capture(root.user_id,item.entity_type,root.sync_id);
    END LOOP;
  END LOOP;
END; $install$;

ALTER TABLE private.planner_sync_write_context OWNER TO postgres;
DO $owners$ DECLARE signature regprocedure; BEGIN
  FOR signature IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.proname LIKE 'saker_planner_%' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',signature);
  END LOOP;
END; $owners$;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_workout_capture(uuid,text,uuid),public.delete_account_owned_data(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.saker_sync_contract_version()
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $function$ SELECT 4::integer; $function$;
ALTER FUNCTION public.saker_sync_contract_version() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.saker_sync_contract_version() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_contract_version() TO anon,authenticated,service_role;
COMMENT ON FUNCTION public.saker_sync_contract_version() IS
  'Installed Saker sync database contract: v4 adds planner/recovery compounds to v3 nutrition, v2 workouts and v1 Weight/Water.';
NOTIFY pgrst, 'reload schema';
COMMIT;
