-- Forward only: Workout, routine and custom-exercise changesets. The
-- device-free executors are extracted unchanged from the self-host apply
-- paths (workouts 20261027011632, custom exercises 20261027030310, routines
-- 20261027054823; renamed down the chain since). Devices keep the same
-- results; AI changes publish through the same writers and canonical captures.
BEGIN;

-- Workout aggregate execution without device, receipt or caller concerns.
-- The caller already holds the account, table and stream locks.
CREATE FUNCTION private.saker_sync_workout_execute(p_user_id uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; current_entity private.sync_entities%ROWTYPE;
 result jsonb; target bigint;
BEGIN
 IF p_operation->>'entity_type' IS DISTINCT FROM 'workout' OR op IS NULL OR entity IS NULL OR base IS NULL
  OR command IS NULL OR command NOT IN ('create_workout','update_workout','delete_workout') THEN
  RAISE EXCEPTION 'Unsupported workout command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_validate_workout(p_operation->'payload',entity,command='delete_workout');
 IF command='create_workout' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new workout requires a UUIDv7 and base zero.');
 END IF;
 SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='workouts' AND entity_id=entity;
 IF result IS NULL AND ((command='create_workout' AND FOUND) OR (command<>'create_workout' AND (NOT FOUND OR current_entity.change_type='delete' OR current_entity.server_version<>base))) THEN
  result:=private.saker_sync_conflict_result(p_user_id,op,'workouts','workout',entity,base);
 END IF;
 IF result IS NULL THEN
  SELECT id INTO target FROM public.workouts WHERE user_id=p_user_id AND sync_id=entity;
  BEGIN
   IF command='delete_workout' THEN
    DELETE FROM public.workouts WHERE user_id=p_user_id AND sync_id=entity;
   ELSE
    target:=private.saker_sync_write_workout(p_user_id,entity,p_operation->'payload',target);
   END IF;
   PERFORM private.saker_sync_capture_workout(p_user_id,entity,target,true);
  EXCEPTION WHEN foreign_key_violation THEN
   result:=private.saker_sync_rejected_result(op,'workout_dependency_required','A referenced private workout dependency must be synchronized first.');
  END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='workouts' AND entity_id=entity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workout canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 RETURN result;
END;
$function$;

-- The device wrapper is caller check, device check, receipt, then execute.
CREATE OR REPLACE FUNCTION private.saker_sync_apply_workout_weight_water_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE;
 result jsonb; created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
 IF p_operation->>'entity_type'<>'workout' THEN RETURN private.saker_sync_apply_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time); END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() OR command NOT IN ('create_workout','update_workout','delete_workout') THEN
  RAISE EXCEPTION 'Unsupported workout command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_workout(p_operation->'payload',entity,command='delete_workout');
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
 ELSE result:=private.saker_sync_workout_execute(p_user_id,p_operation);
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'workouts','workout',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

-- Custom-exercise definition execution, extracted the same way.
CREATE FUNCTION private.saker_sync_custom_exercise_execute(p_user_id uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; current_entity private.sync_entities%ROWTYPE;
 result jsonb;
BEGIN
 IF p_operation->>'entity_type' IS DISTINCT FROM 'custom_exercise' OR op IS NULL OR entity IS NULL OR base IS NULL
  OR command IS NULL OR command NOT IN ('create_custom_exercise','update_custom_exercise','delete_custom_exercise') THEN
  RAISE EXCEPTION 'Unsupported custom exercise command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_validate_custom_exercise(p_operation->'payload',entity,command='delete_custom_exercise');
 IF command='create_custom_exercise' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new custom exercise requires a UUIDv7 and base zero.');
 END IF;
 SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='custom_exercises' AND entity_id=entity;
 IF result IS NULL AND ((command='create_custom_exercise' AND FOUND) OR (command<>'create_custom_exercise' AND (NOT FOUND OR current_entity.change_type='delete' OR current_entity.server_version<>base))) THEN
  result:=private.saker_sync_conflict_result(p_user_id,op,'custom_exercises','custom_exercise',entity,base);
 END IF;
 IF result IS NULL THEN
  BEGIN
   IF command='delete_custom_exercise' THEN
    DELETE FROM public.user_exercises WHERE user_id=p_user_id AND id=entity;
   ELSE
    PERFORM private.saker_sync_write_custom_exercise(p_user_id,entity,p_operation->'payload',command='create_custom_exercise');
   END IF;
   PERFORM private.saker_sync_capture_custom_exercise(p_user_id,entity,true);
  EXCEPTION WHEN foreign_key_violation THEN
   result:=private.saker_sync_rejected_result(op,'exercise_in_use','This exercise is still referenced by private training history.');
  WHEN unique_violation THEN
   result:=private.saker_sync_rejected_result(op,'custom_exercise_identity_or_name_taken','The exercise identity or name is unavailable.');
  END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='custom_exercises' AND entity_id=entity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Custom exercise canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_apply_custom_workout_weight_water_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE;
 result jsonb; created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
 IF p_operation->>'entity_type'<>'custom_exercise' THEN RETURN private.saker_sync_apply_workout_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time); END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() OR command NOT IN ('create_custom_exercise','update_custom_exercise','delete_custom_exercise') THEN
  RAISE EXCEPTION 'Unsupported custom exercise command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_custom_exercise(p_operation->'payload',entity,command='delete_custom_exercise');
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
 ELSE result:=private.saker_sync_custom_exercise_execute(p_user_id,p_operation);
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'custom_exercises','custom_exercise',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

-- Routine aggregate execution, extracted the same way.
CREATE FUNCTION private.saker_sync_routine_execute(p_user_id uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; current_entity private.sync_entities%ROWTYPE;
 result jsonb; target bigint;
BEGIN
 IF p_operation->>'entity_type' IS DISTINCT FROM 'routine' OR op IS NULL OR entity IS NULL OR base IS NULL
  OR command IS NULL OR command NOT IN ('create_routine','update_routine','delete_routine') THEN
  RAISE EXCEPTION 'Unsupported routine command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_validate_routine(p_operation->'payload',entity,command='delete_routine');
 IF command='create_routine' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new routine requires a UUIDv7 and base zero.');
 END IF;
 SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='routines' AND entity_id=entity;
 IF result IS NULL AND ((command='create_routine' AND FOUND) OR (command<>'create_routine' AND (NOT FOUND OR current_entity.change_type='delete' OR current_entity.server_version<>base))) THEN
  result:=private.saker_sync_conflict_result(p_user_id,op,'routines','routine',entity,base);
 END IF;
 IF result IS NULL THEN
  SELECT id INTO target FROM public.routines WHERE user_id=p_user_id AND sync_id=entity;
  BEGIN
   IF command='delete_routine' THEN
    DELETE FROM public.routines WHERE user_id=p_user_id AND sync_id=entity;
   ELSE
    target:=private.saker_sync_write_routine(p_user_id,entity,p_operation->'payload',target);
   END IF;
   PERFORM private.saker_sync_capture_routine(p_user_id,entity,target,true);
  EXCEPTION WHEN foreign_key_violation THEN
   result:=private.saker_sync_rejected_result(op,'routine_dependency_required','A referenced private routine dependency must be synchronized first.');
  END;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='routines' AND entity_id=entity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Routine canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_apply_routine_custom_workout_weight_water_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE;
 result jsonb; created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
 IF p_operation->>'entity_type'<>'routine' THEN RETURN private.saker_sync_apply_custom_workout_weight_water_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time); END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() OR command NOT IN ('create_routine','update_routine','delete_routine') THEN
  RAISE EXCEPTION 'Unsupported routine command' USING ERRCODE='22023'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_routine(p_operation->'payload',entity,command='delete_routine');
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
 ELSE result:=private.saker_sync_routine_execute(p_user_id,p_operation);
 END IF;
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'routines','routine',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;

-- Child rows (exercises, sets) need stable identities that apply rebuilds
-- exactly. They take the operation's UUIDv7 timestamp and a digest of the
-- operation and the child's position, laid out as a UUIDv7.
CREATE FUNCTION private.saker_change_child_id(p_operation uuid,p_key text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
DECLARE b bytea:=substring(sha256(convert_to(p_operation::text||'/'||p_key,'UTF8')) FROM 1 FOR 16);
BEGIN
  b:=overlay(b PLACING substring(uuid_send(p_operation) FROM 1 FOR 6) FROM 1 FOR 6);
  b:=set_byte(b,6,(get_byte(b,6)&15)|112);
  b:=set_byte(b,8,(get_byte(b,8)&63)|128);
  RETURN encode(b,'hex')::uuid;
END; $function$;

-- Legacy bigint IDs come from sequences a rolled-back preview cannot return,
-- so the reviewed states leave them out.
CREATE FUNCTION private.saker_change_strip_legacy(p_value jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE jsonb_typeof(p_value)
    WHEN 'object' THEN (SELECT coalesce(jsonb_object_agg(key,private.saker_change_strip_legacy(value)),'{}') FROM jsonb_each(p_value) WHERE key<>'legacy_id')
    WHEN 'array' THEN (SELECT coalesce(jsonb_agg(private.saker_change_strip_legacy(value) ORDER BY ordinality),'[]') FROM jsonb_array_elements(p_value) WITH ORDINALITY)
    ELSE p_value END;
$function$;

-- Resolves one exercise reference to its owner-visible definition: a live
-- catalog exercise or one of the owner's own live custom exercises.
CREATE FUNCTION private.saker_change_exercise_ref(p_user uuid,p_item jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE r jsonb;
BEGIN
  IF (p_item ? 'exercise_id')=(p_item ? 'custom_exercise_id') THEN
    RAISE EXCEPTION 'Name exactly one of exercise_id or custom_exercise_id.' USING ERRCODE='22023'; END IF;
  IF p_item ? 'exercise_id' THEN
    SELECT jsonb_build_object('exercise_id',e.id,'exercise_name',e.canonical_name,'equipment',e.equipment,
      'variation',coalesce(e.variation,''),'position',coalesce(e.position,''),'grip',coalesce(e.grip,'')) INTO r
      FROM public.exercises e WHERE e.id=(p_item->>'exercise_id')::uuid AND e.archived_at IS NULL;
  ELSE
    SELECT jsonb_build_object('user_exercise_id',e.id,'exercise_name',e.canonical_name,'equipment',e.equipment,
      'variation',coalesce(e.variation,''),'position',coalesce(e.position,''),'grip',coalesce(e.grip,'')) INTO r
      FROM public.user_exercises e WHERE e.id=(p_item->>'custom_exercise_id')::uuid AND e.user_id=p_user AND e.archived_at IS NULL;
  END IF;
  IF r IS NULL THEN RAISE EXCEPTION 'Exercise unavailable.' USING ERRCODE='PA4W1'; END IF;
  RETURN r;
END; $function$;

-- The ordered exercise and set lists of a workout in device grammar. An item
-- with an id starts from that existing child of this workout and keeps its
-- identity; an item without one is new and gets a derived identity. Children
-- missing from a given list are removed by the writer.
CREATE FUNCTION private.saker_change_workout_exercises(p_user uuid,p_operation uuid,p_items jsonb,p_existing jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE item jsonb; i bigint; s jsonb; j bigint; prior jsonb; prior_set jsonb; ex jsonb; st jsonb; sets jsonb;
  out jsonb:='[]'; seen uuid[]:='{}';
  ex_keys text[]:=ARRAY['id','exercise_name','exercise_id','user_exercise_id','exercise_key','equipment','variation','position','grip','notes','equipment_brand_id'];
  set_keys text[]:=ARRAY['id','set_number','reps','weight_kg','entered_weight','entered_unit','rpe','is_completed','notes','set_type','logged_at','time_seconds',
    'distance_meters','calories','equipment_instance_id','equipment_model_id','entry_mode','entered_value_kg','added_total_resistance_kg',
    'effective_total_resistance_kg','base_resistance_snapshot_kg','calculator_version','equipment_snapshot','calculation_snapshot'];
BEGIN
  -- Without a new list the existing children stay exactly as they are.
  IF p_items IS NULL THEN
    RETURN coalesce((SELECT jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(x) WHERE key=ANY(ex_keys))||jsonb_build_object('sets',
      (SELECT coalesce(jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(y) WHERE key=ANY(set_keys)) ORDER BY o),'[]')
        FROM jsonb_array_elements(coalesce(x->'sets','[]')) WITH ORDINALITY t(y,o))) ORDER BY n)
      FROM jsonb_array_elements(coalesce(p_existing,'[]')) WITH ORDINALITY u(x,n)),'[]');
  END IF;
  IF jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'A workout needs 1 to 50 exercises.' USING ERRCODE='22023'; END IF;
  FOR item,i IN SELECT value,ordinality FROM jsonb_array_elements(p_items) WITH ORDINALITY LOOP
    PERFORM private.saker_nutrition_fields(item,'{"id":"uuid","exercise_id":"uuid","custom_exercise_id":"uuid","notes":"string","sets":"array"}',ARRAY['sets']);
    IF length(item->>'notes')>2000 OR jsonb_array_length(item->'sets') NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Invalid workout exercise.' USING ERRCODE='22023'; END IF;
    prior:=NULL;
    IF item ? 'id' THEN
      SELECT value INTO prior FROM jsonb_array_elements(p_existing) WHERE value->>'id'=item->>'id';
      IF prior IS NULL OR (item->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated exercise id.' USING ERRCODE='22023'; END IF;
      seen:=seen||(item->>'id')::uuid;
      SELECT jsonb_object_agg(key,value) INTO ex FROM jsonb_each(prior) WHERE key=ANY(ex_keys);
    ELSE
      ex:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'exercise:'||i));
    END IF;
    IF item ?| ARRAY['exercise_id','custom_exercise_id'] OR prior IS NULL THEN
      ex:=(ex-ARRAY['exercise_id','user_exercise_id','exercise_key'])||private.saker_change_exercise_ref(p_user,item);
    END IF;
    ex:=jsonb_build_object('exercise_name','','equipment','','variation','','position','','grip','','notes','')||ex;
    IF item ? 'notes' THEN ex:=ex||jsonb_build_object('notes',item->'notes'); END IF;
    sets:='[]';
    FOR s,j IN SELECT value,ordinality FROM jsonb_array_elements(item->'sets') WITH ORDINALITY LOOP
      PERFORM private.saker_nutrition_fields(s,'{"id":"uuid","reps":"nonnegative","weight_kg":"number","rpe":"number?","rir":"number?",
        "duration_seconds":"nonnegative?","distance_m":"number?","set_type":"string?","notes":"string","completed":"boolean","logged_at":"timestamp"}','{}');
      IF (s->>'reps')::numeric>10000 OR (s->>'weight_kg')::numeric NOT BETWEEN 0 AND 2000 OR (s->>'rpe')::numeric NOT BETWEEN 1 AND 10
        OR (s->>'rir')::numeric NOT BETWEEN 0 AND 10 OR (s ? 'rpe' AND s ? 'rir') OR (s->>'duration_seconds')::numeric>86400
        OR (s->>'distance_m')::numeric NOT BETWEEN 0 AND 1000000 OR length(s->>'notes')>2000
        OR (s->>'set_type') NOT IN ('working','warmup','drop','failure') THEN
        RAISE EXCEPTION 'Invalid workout set.' USING ERRCODE='22023'; END IF;
      prior_set:=NULL;
      IF s ? 'id' THEN
        SELECT value INTO prior_set FROM jsonb_array_elements(coalesce(prior->'sets','[]')) WHERE value->>'id'=s->>'id';
        IF prior_set IS NULL OR (s->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated set id.' USING ERRCODE='22023'; END IF;
        seen:=seen||(s->>'id')::uuid;
        SELECT jsonb_object_agg(key,value) INTO st FROM jsonb_each(prior_set) WHERE key=ANY(set_keys);
      ELSE
        st:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'set:'||i||':'||j),'reps',0,'weight_kg',0,'entered_weight',0,
          'entered_unit','kg','is_completed',true,'notes','','calculator_version',1);
      END IF;
      st:=st||jsonb_build_object('set_number',j);
      IF s ? 'reps' THEN st:=st||jsonb_build_object('reps',s->'reps'); END IF;
      -- An assistant-entered weight is the total in kilograms; any earlier
      -- equipment calculation no longer describes it.
      IF s ? 'weight_kg' THEN
        st:=(st-ARRAY['entry_mode','entered_value_kg','added_total_resistance_kg','effective_total_resistance_kg','base_resistance_snapshot_kg','calculation_snapshot'])
          ||jsonb_build_object('weight_kg',s->'weight_kg','entered_weight',s->'weight_kg','entered_unit','kg');
      END IF;
      IF s ? 'rpe' THEN st:=(st-'rpe')||jsonb_strip_nulls(jsonb_build_object('rpe',s->'rpe')); END IF;
      -- RIR is stored as its RPE equivalent.
      IF s ? 'rir' THEN st:=(st-'rpe')||jsonb_strip_nulls(jsonb_build_object('rpe',10-(s->>'rir')::numeric)); END IF;
      IF s ? 'duration_seconds' THEN st:=(st-'time_seconds')||jsonb_strip_nulls(jsonb_build_object('time_seconds',s->'duration_seconds')); END IF;
      IF s ? 'distance_m' THEN st:=(st-'distance_meters')||jsonb_strip_nulls(jsonb_build_object('distance_meters',s->'distance_m')); END IF;
      IF s ? 'set_type' THEN
        st:=(st-'set_type')||CASE s->>'set_type' WHEN 'warmup' THEN '{"set_type":"W"}' WHEN 'drop' THEN '{"set_type":"D"}'
          WHEN 'failure' THEN '{"set_type":"F"}' ELSE '{}' END::jsonb;
      END IF;
      IF s ? 'notes' THEN st:=st||jsonb_build_object('notes',s->'notes'); END IF;
      IF s ? 'completed' THEN st:=st||jsonb_build_object('is_completed',s->'completed'); END IF;
      IF s ? 'logged_at' THEN st:=st||jsonb_build_object('logged_at',s->'logged_at'); END IF;
      sets:=sets||jsonb_build_array(st);
    END LOOP;
    out:=out||jsonb_build_array(ex||jsonb_build_object('sets',sets));
  END LOOP;
  RETURN out;
END; $function$;

-- The ordered exercise and set lists of a routine in device grammar, with the
-- same identity rules as a workout.
CREATE FUNCTION private.saker_change_routine_exercises(p_user uuid,p_operation uuid,p_items jsonb,p_existing jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE item jsonb; i bigint; s jsonb; j bigint; prior jsonb; prior_set jsonb; ex jsonb; st jsonb; sets jsonb;
  out jsonb:='[]'; seen uuid[]:='{}';
  ex_keys text[]:=ARRAY['id','exercise_name','equipment','exercise_id','user_exercise_id','order','rest_timer_seconds','warmup_rest_timer_seconds','target_sets','target_reps','notes'];
  set_keys text[]:=ARRAY['id','set_number','target_reps','target_weight_kg','target_rpe','set_type'];
BEGIN
  -- Without a new list the existing children stay exactly as they are.
  IF p_items IS NULL THEN
    RETURN coalesce((SELECT jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(x) WHERE key=ANY(ex_keys))||jsonb_build_object('sets',
      (SELECT coalesce(jsonb_agg((SELECT jsonb_object_agg(key,value) FROM jsonb_each(y) WHERE key=ANY(set_keys)) ORDER BY o),'[]')
        FROM jsonb_array_elements(coalesce(x->'sets','[]')) WITH ORDINALITY t(y,o))) ORDER BY n)
      FROM jsonb_array_elements(coalesce(p_existing,'[]')) WITH ORDINALITY u(x,n)),'[]');
  END IF;
  IF jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'A routine needs 1 to 50 exercises.' USING ERRCODE='22023'; END IF;
  FOR item,i IN SELECT value,ordinality FROM jsonb_array_elements(p_items) WITH ORDINALITY LOOP
    PERFORM private.saker_nutrition_fields(item,'{"id":"uuid","exercise_id":"uuid","custom_exercise_id":"uuid","rest_seconds":"nonnegative",
      "warmup_rest_seconds":"nonnegative","notes":"string","sets":"array"}',ARRAY['sets']);
    IF length(item->>'notes')>2000 OR (item->>'rest_seconds')::numeric>3600 OR (item->>'warmup_rest_seconds')::numeric>3600
      OR jsonb_array_length(item->'sets') NOT BETWEEN 1 AND 50 THEN
      RAISE EXCEPTION 'Invalid routine exercise.' USING ERRCODE='22023'; END IF;
    prior:=NULL;
    IF item ? 'id' THEN
      SELECT value INTO prior FROM jsonb_array_elements(p_existing) WHERE value->>'id'=item->>'id';
      IF prior IS NULL OR (item->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated exercise id.' USING ERRCODE='22023'; END IF;
      seen:=seen||(item->>'id')::uuid;
      SELECT jsonb_object_agg(key,value) INTO ex FROM jsonb_each(prior) WHERE key=ANY(ex_keys);
    ELSE
      ex:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'exercise:'||i));
    END IF;
    IF item ?| ARRAY['exercise_id','custom_exercise_id'] OR prior IS NULL THEN
      ex:=(ex-ARRAY['exercise_id','user_exercise_id'])||(private.saker_change_exercise_ref(p_user,item)-ARRAY['variation','position','grip']);
    END IF;
    ex:=jsonb_build_object('exercise_name','','equipment','','rest_timer_seconds',90,'warmup_rest_timer_seconds',60,'target_reps',10,'notes','')||ex
      ||jsonb_build_object('order',i-1,'target_sets',jsonb_array_length(item->'sets'));
    IF item ? 'rest_seconds' THEN ex:=ex||jsonb_build_object('rest_timer_seconds',item->'rest_seconds'); END IF;
    IF item ? 'warmup_rest_seconds' THEN ex:=ex||jsonb_build_object('warmup_rest_timer_seconds',item->'warmup_rest_seconds'); END IF;
    IF item ? 'notes' THEN ex:=ex||jsonb_build_object('notes',item->'notes'); END IF;
    sets:='[]';
    FOR s,j IN SELECT value,ordinality FROM jsonb_array_elements(item->'sets') WITH ORDINALITY LOOP
      PERFORM private.saker_nutrition_fields(s,'{"id":"uuid","target_reps":"nonnegative","target_weight_kg":"number","target_rpe":"number?","set_type":"string?"}','{}');
      IF (s->>'target_reps')::numeric>10000 OR (s->>'target_weight_kg')::numeric NOT BETWEEN 0 AND 2000
        OR (s->>'target_rpe')::numeric NOT BETWEEN 1 AND 10 OR (s->>'set_type') NOT IN ('working','warmup','drop','failure') THEN
        RAISE EXCEPTION 'Invalid routine set.' USING ERRCODE='22023'; END IF;
      prior_set:=NULL;
      IF s ? 'id' THEN
        SELECT value INTO prior_set FROM jsonb_array_elements(coalesce(prior->'sets','[]')) WHERE value->>'id'=s->>'id';
        IF prior_set IS NULL OR (s->>'id')::uuid=ANY(seen) THEN RAISE EXCEPTION 'Unknown or repeated set id.' USING ERRCODE='22023'; END IF;
        seen:=seen||(s->>'id')::uuid;
        SELECT jsonb_object_agg(key,value) INTO st FROM jsonb_each(prior_set) WHERE key=ANY(set_keys);
      ELSE
        st:=jsonb_build_object('id',private.saker_change_child_id(p_operation,'set:'||i||':'||j),'target_reps',coalesce(ex->'target_reps','10'),'target_weight_kg',0);
      END IF;
      st:=st||jsonb_build_object('set_number',j);
      IF s ? 'target_reps' THEN st:=st||jsonb_build_object('target_reps',s->'target_reps'); END IF;
      IF s ? 'target_weight_kg' THEN st:=st||jsonb_build_object('target_weight_kg',s->'target_weight_kg'); END IF;
      IF s ? 'target_rpe' THEN st:=(st-'target_rpe')||jsonb_strip_nulls(jsonb_build_object('target_rpe',s->'target_rpe')); END IF;
      IF s ? 'set_type' THEN
        st:=(st-'set_type')||CASE s->>'set_type' WHEN 'warmup' THEN '{"set_type":"W"}' WHEN 'drop' THEN '{"set_type":"D"}'
          WHEN 'failure' THEN '{"set_type":"F"}' ELSE '{}' END::jsonb;
      END IF;
      sets:=sets||jsonb_build_array(st);
    END LOOP;
    -- The exercise-level rep target mirrors its first set, as the app shows it.
    out:=out||jsonb_build_array(ex||jsonb_build_object('target_reps',sets#>'{0,target_reps}','sets',sets));
  END LOOP;
  RETURN out;
END; $function$;

-- Slugs follow the app: lower-case words joined by hyphens.
CREATE FUNCTION private.saker_change_exercise_slug(p_name text,p_entity uuid)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT coalesce(nullif(btrim(regexp_replace(lower(p_name),'[^a-z0-9]+','-','g'),'-'),''),'custom-'||left(replace(p_entity::text,'-',''),12));
$function$;

-- Logged workouts, routines and custom exercises. Updates keep the existing
-- values of omitted fields; exercise lists, when given, replace the old list.
-- expected_version is the revision AI reads report: the `workout` stream head,
-- which every write to these tables advances. The self-host executor then runs
-- against its own stream's current revision, read under the same locks.
CREATE FUNCTION private.saker_change_workouts(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload'; operation uuid:=(p_change->>'operation_id')::uuid;
  kind text:=CASE WHEN command IN ('create_workout','update_workout','delete_workout') THEN 'workout'
    WHEN command IN ('create_routine','update_routine','delete_routine') THEN 'routine'
    WHEN command IN ('create_custom_exercise','update_custom_exercise') THEN 'custom_exercise' END;
  stream text:=CASE kind WHEN 'workout' THEN 'workouts' WHEN 'routine' THEN 'routines' ELSE 'custom_exercises' END;
  existing jsonb; current bigint; released private.sync_entities%ROWTYPE; device jsonb; op jsonb; result jsonb;
BEGIN
  IF kind IS NULL THEN RAISE EXCEPTION 'Unsupported workout change.' USING ERRCODE='22023'; END IF;
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Workout change caller mismatch.' USING ERRCODE='42501'; END IF;
  SELECT CASE WHEN change_type='upsert' THEN record->'snapshot' END,server_version INTO existing,current FROM private.sync_entities
    WHERE user_id=p_user AND domain=stream AND entity_id=entity AND entity_type=kind;
  SELECT * INTO released FROM private.sync_entities WHERE user_id=p_user AND domain='workout' AND entity_id=entity AND entity_type=kind;
  IF command LIKE 'update\_%' ESCAPE '\' OR command LIKE 'delete\_%' ESCAPE '\' THEN
    IF command LIKE 'delete\_%' ESCAPE '\' AND payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023'; END IF;
    IF command LIKE 'update\_%' ESCAPE '\' AND payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF existing IS NULL THEN
      RETURN private.saker_change_result(p_user,stream,kind,jsonb_build_object('entity_id',entity),NULL,
        private.saker_sync_conflict_result(p_user,operation,stream,kind,entity,base));
    END IF;
  END IF;
  BEGIN
    IF command IN ('create_workout','update_workout') THEN
      PERFORM private.saker_nutrition_fields(payload,'{"name":"string","logged_at":"timestamp","workout_date":"date","duration_seconds":"nonnegative",
        "notes":"string","exercises":"array"}',CASE command WHEN 'create_workout' THEN ARRAY['name','logged_at','exercises'] ELSE '{}' END);
      IF length(btrim(payload->>'name')) NOT BETWEEN 1 AND 200 OR length(payload->>'notes')>4000 OR (payload->>'duration_seconds')::numeric>604800 THEN
        RAISE EXCEPTION 'Invalid workout.' USING ERRCODE='22023'; END IF;
      IF (payload->>'logged_at')::timestamptz>(p_change->>'requested_at')::timestamptz+interval '5 minutes' THEN
        RETURN '{"status":"rejected","code":"workout_in_future"}'::jsonb; END IF;
      IF command='create_workout' THEN
        device:=jsonb_build_object('duration_seconds',0,'notes','','completion_status','finalized','metrics_sync_state','unavailable','hr_sample_count',0);
      ELSE
        SELECT jsonb_object_agg(key,value) INTO device FROM jsonb_each(existing) WHERE key IN ('name','workout_date','duration_seconds','notes','logged_at',
          'average_hr','max_hr','completion_status','metrics_sync_state','hr_sample_count','hr_source','hr_source_id','hr_source_name',
          'hr_source_metadata','hr_last_reconcile_at','planned_workout_id');
      END IF;
      device:=device||(payload-ARRAY['exercises','name'])||jsonb_build_object('id',entity);
      IF payload ? 'name' THEN device:=device||jsonb_build_object('name',btrim(payload->>'name')); END IF;
      -- The training day is the local date the athlete logged it at.
      IF payload ? 'logged_at' AND NOT payload ? 'workout_date' THEN device:=device||jsonb_build_object('workout_date',left(payload->>'logged_at',10)); END IF;
      device:=device||jsonb_build_object('exercises',private.saker_change_workout_exercises(p_user,operation,payload->'exercises',
        coalesce(existing->'exercises','[]')));
    ELSIF command IN ('create_routine','update_routine') THEN
      PERFORM private.saker_nutrition_fields(payload,'{"name":"string","folder":"string?","sort_order":"nonnegative","instructions":"string?","exercises":"array"}',
        CASE command WHEN 'create_routine' THEN ARRAY['name','exercises'] ELSE '{}' END);
      IF length(btrim(payload->>'name')) NOT BETWEEN 1 AND 200 OR length(payload->>'folder')>200 OR (payload->>'sort_order')::numeric>2147483647
        OR length(payload->>'instructions')>8000 THEN
        RAISE EXCEPTION 'Invalid routine.' USING ERRCODE='22023'; END IF;
      IF command='create_routine' THEN device:='{"sort_order":0}';
      ELSE SELECT jsonb_object_agg(key,value) INTO device FROM jsonb_each(existing) WHERE key IN ('name','folder','sort_order','private_instructions');
      END IF;
      device:=device||jsonb_build_object('id',entity);
      IF payload ? 'name' THEN device:=device||jsonb_build_object('name',btrim(payload->>'name')); END IF;
      IF payload ? 'folder' THEN device:=(device-'folder')||jsonb_strip_nulls(jsonb_build_object('folder',payload->'folder')); END IF;
      IF payload ? 'sort_order' THEN device:=device||jsonb_build_object('sort_order',payload->'sort_order'); END IF;
      -- An explicit null clears the private instructions.
      IF payload ? 'instructions' THEN device:=device||jsonb_build_object('private_instructions',payload->'instructions'); END IF;
      device:=device||jsonb_build_object('exercises',private.saker_change_routine_exercises(p_user,operation,payload->'exercises',
        coalesce(existing->'exercises','[]')));
    ELSIF command IN ('create_custom_exercise','update_custom_exercise') THEN
      PERFORM private.saker_nutrition_fields(payload,'{"name":"string","equipment":"string","primary_muscle":"string","secondary_muscles":"strings",
        "movement_pattern":"string","plane_of_motion":"string","laterality":"string","logged_metrics":"strings","variation":"string?","position":"string?","grip":"string?"}',
        CASE command WHEN 'create_custom_exercise' THEN ARRAY['name','equipment','primary_muscle','movement_pattern'] ELSE '{}' END);
      IF length(btrim(payload->>'name')) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Invalid exercise name.' USING ERRCODE='22023'; END IF;
      IF command='create_custom_exercise' THEN
        device:='{"secondary_muscles":[],"plane_of_motion":"Sagittal","laterality":"Bilateral","logged_metrics":["weight","reps"]}';
      ELSE
        SELECT jsonb_object_agg(key,value) INTO device FROM jsonb_each(existing) WHERE key IN ('slug','canonical_name','equipment','variation','position','grip',
          'primary_muscle','secondary_muscles','movement_pattern','plane_of_motion','laterality','logged_metrics');
      END IF;
      device:=jsonb_strip_nulls(device||(payload-'name')||jsonb_build_object('id',entity));
      IF payload ? 'name' THEN
        device:=device||jsonb_build_object('canonical_name',btrim(payload->>'name'),'slug',private.saker_change_exercise_slug(btrim(payload->>'name'),entity));
      END IF;
    ELSE
      device:=jsonb_build_object('id',entity);
    END IF;
  EXCEPTION WHEN SQLSTATE 'PA4W1' THEN
    RETURN '{"status":"rejected","code":"exercise_unavailable"}'::jsonb;
  END;
  IF left(command,7)<>'create_' AND (released.server_version IS DISTINCT FROM base OR released.change_type IS DISTINCT FROM 'upsert') THEN
    RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
  op:=jsonb_build_object('operation_id',operation,'entity_type',kind,'entity_id',entity,'command',command,
    'base_version',CASE WHEN left(command,7)='create_' THEN base ELSE current END,'payload_version',1,'payload',device);
  result:=private.saker_change_result(p_user,stream,kind,op,private.saker_change_strip_legacy(existing),CASE kind
    WHEN 'workout' THEN private.saker_sync_workout_execute(p_user,op)
    WHEN 'routine' THEN private.saker_sync_routine_execute(p_user,op)
    ELSE private.saker_sync_custom_exercise_execute(p_user,op) END);
  -- The reviewed state is the canonical snapshot without sequence-derived IDs.
  IF result->>'status'='applied' AND jsonb_typeof(result->'after')='object' THEN
    result:=result||jsonb_build_object('after',private.saker_change_strip_legacy(result#>'{after,snapshot}'));
  END IF;
  -- Report the revision the next edit must name.
  IF result->>'status'='applied' THEN
    result:=result||jsonb_build_object('effects',jsonb_build_array(jsonb_build_object('stream','workout','entity_type',kind,'id',entity)));
  END IF;
  RETURN result;
END; $function$;

REVOKE ALL ON FUNCTION private.saker_sync_workout_execute(uuid,jsonb),private.saker_sync_custom_exercise_execute(uuid,jsonb),
  private.saker_sync_routine_execute(uuid,jsonb),
  private.saker_sync_apply_workout_weight_water_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_sync_apply_custom_workout_weight_water_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_sync_apply_routine_custom_workout_weight_water_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_change_child_id(uuid,text),private.saker_change_strip_legacy(jsonb),private.saker_change_exercise_ref(uuid,jsonb),
  private.saker_change_workout_exercises(uuid,uuid,jsonb,jsonb),private.saker_change_routine_exercises(uuid,uuid,jsonb,jsonb),
  private.saker_change_exercise_slug(text,uuid),private.saker_change_workouts(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
NOTIFY pgrst,'reload schema';
COMMIT;
