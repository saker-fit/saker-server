-- Encrypted export/import could not recreate planner programs, planned workouts
-- or planned recovery because the sync grammar had no way to create them: builder
-- writes own those rows. These three create-only commands make them importable.
-- They carry a closed field list, never a row patch or a caller-supplied owner,
-- and a base version of zero only: an existing or deleted identity conflicts.
-- Builder provenance (plan sessions, template links, snapshots) and completion
-- links cannot move between servers, so an imported plan keeps its schedule,
-- prescription and completed/skipped flags and stays a plain planned row.
BEGIN;
ALTER FUNCTION private.saker_sync_apply_planner_and_previous_operation(uuid,uuid,bigint,jsonb,timestamptz)
 RENAME TO saker_sync_apply_planner_commands_and_previous_operation;

CREATE FUNCTION private.saker_sync_restore_field_ok(p_value jsonb,p_kind text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE kind text:=rtrim(p_kind,'?');
BEGIN
 IF p_value IS NULL THEN RETURN false; END IF;
 IF jsonb_typeof(p_value)='null' THEN RETURN p_kind LIKE '%?'; END IF;
 CASE kind
 WHEN 'uuid' THEN RETURN jsonb_typeof(p_value)='string' AND coalesce(private.saker_sync_is_uuid_text(p_value#>>'{}'),false);
 WHEN 'text' THEN RETURN jsonb_typeof(p_value)='string' AND length(p_value#>>'{}')<=16384;
 WHEN 'label' THEN RETURN jsonb_typeof(p_value)='string' AND length(p_value#>>'{}') BETWEEN 1 AND 512;
 WHEN 'bool' THEN RETURN jsonb_typeof(p_value)='boolean';
 WHEN 'int' THEN RETURN jsonb_typeof(p_value)='number' AND (p_value#>>'{}')::numeric BETWEEN -2147483648 AND 2147483647 AND trunc((p_value#>>'{}')::numeric)=(p_value#>>'{}')::numeric;
 WHEN 'num' THEN RETURN jsonb_typeof(p_value)='number' AND abs((p_value#>>'{}')::numeric)<=1e12;
 WHEN 'date' THEN RETURN jsonb_typeof(p_value)='string' AND p_value#>>'{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND (p_value#>>'{}')::date::text=p_value#>>'{}';
 WHEN 'array' THEN RETURN jsonb_typeof(p_value)='array' AND length(p_value::text)<=65536;
 ELSE RETURN false;
 END CASE;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RETURN false;
END;
$function$;

CREATE FUNCTION private.saker_sync_restore_fields_ok(p_value jsonb,p_spec jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE field text; kind text;
BEGIN
 IF NOT coalesce(private.saker_sync_has_exact_keys(p_value,ARRAY(SELECT jsonb_object_keys(p_spec))),false) THEN RETURN false; END IF;
 FOR field,kind IN SELECT * FROM jsonb_each_text(p_spec) LOOP
  IF NOT private.saker_sync_restore_field_ok(p_value->field,kind) THEN RETURN false; END IF;
 END LOOP;
 RETURN true;
END;
$function$;

CREATE FUNCTION private.saker_sync_validate_planner_restore(p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE payload jsonb:=p_operation->'payload'; intent jsonb:=payload->'intent'; effects jsonb:=payload->'effects';
 command text:=p_operation->>'command'; spec jsonb; identity_field text; expected_type text; child jsonb; grandchild jsonb;
BEGIN
 CASE command
 WHEN 'restore_training_program' THEN
  expected_type:='training_program'; identity_field:='program_id';
  spec:='{"program_id":"uuid","name":"label","description":"text?","is_active":"bool","start_date":"date?","current_phase":"text?","phase_schedule":"array?"}';
 WHEN 'restore_planned_recovery' THEN
  expected_type:='planned_recovery'; identity_field:='plan_id';
  spec:='{"plan_id":"uuid","program_id":"uuid?","scheduled_date":"date?","day_of_week":"int?","sort_order":"int","recovery_type":"label","duration_minutes":"int","notes":"text?","is_completed":"bool"}';
 WHEN 'restore_planned_workout' THEN
  expected_type:='planned_workout'; identity_field:='plan_id';
  spec:='{"plan_id":"uuid","program_id":"uuid?","name":"label","workout_type":"label","scheduled_date":"date?","day_of_week":"int?","sort_order":"int","duration_minutes":"int?","notes":"text?","target_distance_m":"num?","target_pace_sec_per_km":"num?","target_hr_zone":"int?","is_completed":"bool","is_skipped":"bool","is_current":"bool","steps":"array","exercises":"array"}';
 ELSE RAISE EXCEPTION 'Unsupported planner command' USING ERRCODE='22023';
 END CASE;
 IF NOT coalesce(private.saker_sync_has_exact_keys(payload,ARRAY['intent','effects']),false)
 OR jsonb_typeof(intent) IS DISTINCT FROM 'object' OR jsonb_typeof(effects) IS DISTINCT FROM 'array'
 OR NOT private.saker_sync_restore_fields_ok(intent,spec) THEN
  RAISE EXCEPTION 'Invalid planner restore payload' USING ERRCODE='22023'; END IF;
 IF jsonb_array_length(effects)<>1
 OR NOT coalesce(private.saker_sync_has_exact_keys(effects->0,ARRAY['entity_type','entity_id','base_version']),false)
 OR effects->0->>'entity_type' IS DISTINCT FROM expected_type
 OR p_operation->>'entity_type' IS DISTINCT FROM expected_type
 OR effects->0->>'entity_id' IS DISTINCT FROM p_operation->>'entity_id'
 OR intent->>identity_field IS DISTINCT FROM p_operation->>'entity_id'
 OR effects->0->'base_version' IS DISTINCT FROM '0'::jsonb
 OR p_operation->'base_version' IS DISTINCT FROM '0'::jsonb THEN
  RAISE EXCEPTION 'Planner restore creates exactly one new identity' USING ERRCODE='22023'; END IF;
 IF command='restore_planned_workout' THEN
  IF jsonb_array_length(intent->'steps')>200 OR jsonb_array_length(intent->'exercises')>200 THEN
   RAISE EXCEPTION 'Invalid planner restore child count' USING ERRCODE='22023'; END IF;
  FOR child IN SELECT value FROM jsonb_array_elements(intent->'steps') LOOP
   IF NOT private.saker_sync_restore_fields_ok(child,'{"step_order":"int","step_type":"label","duration_type":"label","duration_value":"num?","target_type":"label","target_value":"num?","target_low":"num?","target_high":"num?","repeat_count":"int?","repeat_group":"int?","description":"text?","notes":"text?","distance_unit":"label?"}')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.step_type_enum)) e WHERE e::text=child->>'step_type')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.duration_type_enum)) e WHERE e::text=child->>'duration_type')
   OR NOT EXISTS(SELECT 1 FROM unnest(enum_range(NULL::public.target_type_enum)) e WHERE e::text=child->>'target_type') THEN
    RAISE EXCEPTION 'Invalid planner restore step' USING ERRCODE='22023'; END IF;
  END LOOP;
  FOR child IN SELECT value FROM jsonb_array_elements(intent->'exercises') LOOP
   IF NOT private.saker_sync_restore_fields_ok(child,'{"exercise_id":"uuid?","user_exercise_id":"uuid?","exercise_name":"label","order_index":"int","rest_timer_seconds":"int?","warmup_rest_timer_seconds":"int?","target_sets":"int?","target_reps":"int?","notes":"text?","sets":"array"}')
   OR jsonb_array_length(child->'sets')>200 THEN
    RAISE EXCEPTION 'Invalid planner restore exercise' USING ERRCODE='22023'; END IF;
   FOR grandchild IN SELECT value FROM jsonb_array_elements(child->'sets') LOOP
    IF NOT private.saker_sync_restore_fields_ok(grandchild,'{"set_number":"int","target_reps":"int","target_weight_kg":"num?","target_rpe":"num?","set_type":"label?","target_duration_seconds":"int?"}') THEN
     RAISE EXCEPTION 'Invalid planner restore set' USING ERRCODE='22023'; END IF;
   END LOOP;
  END LOOP;
 END IF;
END;
$function$;

-- Every reference resolves under the authenticated owner. A program the owner
-- does not hold under this identity is a missing dependency, never someone else's.
CREATE FUNCTION private.saker_sync_write_planner_restore(p_owner uuid,p_command text,p_intent jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE program bigint; plan bigint; exercise bigint; step jsonb; item jsonb; row_set jsonb;
BEGIN
 IF p_owner IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Planner caller mismatch' USING ERRCODE='42501'; END IF;
 IF p_intent->>'program_id' IS NOT NULL AND p_command<>'restore_training_program' THEN
  SELECT id INTO program FROM public.training_programs WHERE user_id=p_owner AND sync_id=(p_intent->>'program_id')::uuid;
  IF program IS NULL THEN RAISE EXCEPTION 'Planner reference unavailable' USING ERRCODE='23503'; END IF;
 END IF;
 CASE p_command
 WHEN 'restore_training_program' THEN
  INSERT INTO public.training_programs(user_id,sync_id,name,description,is_active,start_date,current_phase,phase_schedule)
  VALUES(p_owner,(p_intent->>'program_id')::uuid,p_intent->>'name',coalesce(p_intent->>'description',''),(p_intent->>'is_active')::boolean,
   (p_intent->>'start_date')::date,p_intent->>'current_phase',coalesce(nullif(p_intent->'phase_schedule','null'::jsonb),'[]'::jsonb));
 WHEN 'restore_planned_recovery' THEN
  INSERT INTO public.planned_recovery_sessions(user_id,sync_id,program_id,scheduled_date,day_of_week,sort_order,recovery_type,duration_minutes,notes,is_completed)
  VALUES(p_owner,(p_intent->>'plan_id')::uuid,program,(p_intent->>'scheduled_date')::date,(p_intent->>'day_of_week')::smallint,(p_intent->>'sort_order')::integer,
   p_intent->>'recovery_type',(p_intent->>'duration_minutes')::integer,coalesce(p_intent->>'notes',''),(p_intent->>'is_completed')::boolean);
 WHEN 'restore_planned_workout' THEN
  INSERT INTO public.planned_workouts(user_id,sync_id,program_id,name,workout_type,scheduled_date,day_of_week,sort_order,duration_minutes,notes,
   target_distance_m,target_pace_sec_per_km,target_hr_zone,is_completed,is_skipped,is_current)
  VALUES(p_owner,(p_intent->>'plan_id')::uuid,program,p_intent->>'name',p_intent->>'workout_type',(p_intent->>'scheduled_date')::date,(p_intent->>'day_of_week')::smallint,
   (p_intent->>'sort_order')::integer,(p_intent->>'duration_minutes')::integer,coalesce(p_intent->>'notes',''),(p_intent->>'target_distance_m')::double precision,
   (p_intent->>'target_pace_sec_per_km')::double precision,(p_intent->>'target_hr_zone')::smallint,(p_intent->>'is_completed')::boolean,(p_intent->>'is_skipped')::boolean,(p_intent->>'is_current')::boolean)
  RETURNING id INTO plan;
  FOR step IN SELECT value FROM jsonb_array_elements(p_intent->'steps') LOOP
   INSERT INTO public.planned_workout_steps(user_id,planned_workout_id,step_order,step_type,duration_type,duration_value,target_type,target_value,target_low,target_high,repeat_count,repeat_group,description,notes,distance_unit)
   VALUES(p_owner,plan,(step->>'step_order')::integer,(step->>'step_type')::public.step_type_enum,(step->>'duration_type')::public.duration_type_enum,(step->>'duration_value')::numeric,
    (step->>'target_type')::public.target_type_enum,(step->>'target_value')::numeric,(step->>'target_low')::numeric,(step->>'target_high')::numeric,(step->>'repeat_count')::integer,(step->>'repeat_group')::integer,
    step->>'description',step->>'notes',step->>'distance_unit');
  END LOOP;
  FOR item IN SELECT value FROM jsonb_array_elements(p_intent->'exercises') LOOP
   INSERT INTO public.planned_workout_exercises(user_id,planned_workout_id,exercise_id,user_exercise_id,exercise_name,order_index,rest_timer_seconds,warmup_rest_timer_seconds,target_sets,target_reps,notes)
   VALUES(p_owner,plan,(item->>'exercise_id')::uuid,(item->>'user_exercise_id')::uuid,item->>'exercise_name',(item->>'order_index')::integer,(item->>'rest_timer_seconds')::integer,
    (item->>'warmup_rest_timer_seconds')::integer,(item->>'target_sets')::integer,(item->>'target_reps')::integer,coalesce(item->>'notes',''))
   RETURNING id INTO exercise;
   FOR row_set IN SELECT value FROM jsonb_array_elements(item->'sets') LOOP
    INSERT INTO public.planned_workout_sets(planned_workout_exercise_id,set_number,target_reps,target_weight_kg,target_rpe,set_type,target_duration_seconds)
    VALUES(exercise,(row_set->>'set_number')::integer,(row_set->>'target_reps')::integer,(row_set->>'target_weight_kg')::double precision,(row_set->>'target_rpe')::double precision,row_set->>'set_type',(row_set->>'target_duration_seconds')::integer);
   END LOOP;
  END LOOP;
 END CASE;
END;
$function$;

CREATE FUNCTION private.saker_sync_apply_planner_and_previous_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE;
 effects jsonb:=p_operation->'payload'->'effects'; result jsonb; previous jsonb;
 created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict boolean:=false;
BEGIN
 IF command IS NULL OR command NOT IN ('restore_training_program','restore_planned_recovery','restore_planned_workout') THEN
  RETURN private.saker_sync_apply_planner_commands_and_previous_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
 END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Planner caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_planner_restore(p_operation);
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.'); END IF;
 IF result IS NULL THEN
  -- Create-only: any existing record of this identity, live or deleted, conflicts.
  PERFORM 1 FROM private.sync_entities WHERE user_id=p_user_id AND domain='planner' AND entity_type=kind AND entity_id=entity;
  IF FOUND THEN conflict:=true; END IF;
  IF NOT conflict THEN
   SELECT coalesce(jsonb_object_agg(entity_type||':'||entity_id,server_version),'{}'::jsonb) INTO previous
    FROM private.sync_entities WHERE user_id=p_user_id AND domain IN ('planner','workouts');
   BEGIN
    -- The released capture triggers defer to an open write context. Without one a
    -- plan would version once per child row and report the wrong revision.
    INSERT INTO private.planner_sync_write_context(transaction_id,user_id)VALUES(pg_current_xact_id(),p_user_id);
    PERFORM private.saker_sync_write_planner_restore(p_user_id,command,p_operation->'payload'->'intent');
    SET CONSTRAINTS public.saker_planner_capture,public.saker_sync_workout_changed IMMEDIATE;
    SET CONSTRAINTS public.saker_planner_capture,public.saker_sync_workout_changed DEFERRED;
    DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id();
    PERFORM private.saker_planner_capture(p_user_id,kind,entity,true);
    IF EXISTS(SELECT 1 FROM private.sync_entities e WHERE e.user_id=p_user_id AND e.domain IN ('planner','workouts')
      AND (previous->>(e.entity_type||':'||e.entity_id))::bigint IS DISTINCT FROM e.server_version
      AND NOT (e.entity_type=kind AND e.entity_id=entity)) THEN
     RAISE EXCEPTION 'Planner effect closure changed' USING ERRCODE='P5401'; END IF;
   EXCEPTION WHEN SQLSTATE 'P5401' OR unique_violation THEN conflict:=true;
    WHEN foreign_key_violation THEN result:=private.saker_sync_rejected_result(op,'planner_dependency_required','A referenced private dependency must be synchronized first.');
    WHEN check_violation OR not_null_violation OR numeric_value_out_of_range THEN result:=private.saker_sync_rejected_result(op,'planner_restore_rejected','The planner record does not meet this server''s rules.');
   END;
  END IF;
  IF conflict THEN
   result:=private.saker_sync_conflict_result(p_user_id,op,'planner',kind,entity,base);
   IF result->>'operation_status'='rejected' THEN
    result:=private.saker_sync_rejected_result(op,'planner_compound_conflict','The planner relationships changed; review the whole operation.');
   END IF;
  END IF;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='planner' AND entity_id=entity AND entity_type=kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Planner canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 result:=result||jsonb_build_object('operation_effects',private.saker_sync_planner_effects(p_user_id,effects));
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'planner',kind,entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_sync_restore_field_ok(jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_restore_fields_ok(jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_validate_planner_restore(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_write_planner_restore(uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_planner_and_previous_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON FUNCTION private.saker_sync_write_planner_restore(uuid,text,jsonb) IS 'Create-only import of a planner row under the authenticated owner. Builder provenance and completion links are not restored.';
COMMIT;
