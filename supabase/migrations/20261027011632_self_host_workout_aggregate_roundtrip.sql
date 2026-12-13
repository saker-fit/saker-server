-- Whole-aggregate round-trip semantics, following the locally applied foundation.
-- An accepted command advances its revision even when the content is unchanged.
-- Deferred legacy capture still deduplicates the final transaction snapshot.
-- Retain reviewed presentation and list order while honoring legacy reference or
-- set-number changes. This remains private owner data, never federation content.
BEGIN;
CREATE OR REPLACE FUNCTION private.saker_sync_workout_snapshot(p_workout bigint, p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
 SELECT jsonb_strip_nulls(
   (coalesce(meta.payload,'{}'::jsonb) - 'exercises') ||
   (to_jsonb(w)-ARRAY['id','user_id','sync_id']) || jsonb_build_object(
    'id', w.sync_id, 'workout_date', coalesce(w.workout_date,(w.logged_at AT TIME ZONE 'UTC')::date),
    'exercises', coalesce((SELECT jsonb_agg(
      (coalesce(presentation.item,'{}') - ARRAY['exercise_id','user_exercise_id','local_custom_exercise_id']) ||
      jsonb_strip_nulls(jsonb_build_object('id',ex.sync_id,'legacy_id',ex.id,
       'exercise_id',ex.exercise_id,'user_exercise_id',ex.user_exercise_id,
       'exercise_name',coalesce(CASE WHEN (presentation.item->>'exercise_id')::uuid IS NOT DISTINCT FROM ex.exercise_id AND coalesce(presentation.item->>'local_custom_exercise_id',presentation.item->>'user_exercise_id')::uuid IS NOT DISTINCT FROM ex.user_exercise_id THEN presentation.item->>'exercise_name' END,cat.canonical_name,custom.canonical_name,''),
       'equipment',coalesce(CASE WHEN (presentation.item->>'exercise_id')::uuid IS NOT DISTINCT FROM ex.exercise_id AND coalesce(presentation.item->>'local_custom_exercise_id',presentation.item->>'user_exercise_id')::uuid IS NOT DISTINCT FROM ex.user_exercise_id THEN presentation.item->>'equipment' END,cat.equipment,custom.equipment,''),
       'variation',coalesce(CASE WHEN (presentation.item->>'exercise_id')::uuid IS NOT DISTINCT FROM ex.exercise_id AND coalesce(presentation.item->>'local_custom_exercise_id',presentation.item->>'user_exercise_id')::uuid IS NOT DISTINCT FROM ex.user_exercise_id THEN presentation.item->>'variation' END,cat.variation,custom.variation,''),
       'position',coalesce(CASE WHEN (presentation.item->>'exercise_id')::uuid IS NOT DISTINCT FROM ex.exercise_id AND coalesce(presentation.item->>'local_custom_exercise_id',presentation.item->>'user_exercise_id')::uuid IS NOT DISTINCT FROM ex.user_exercise_id THEN presentation.item->>'position' END,cat.position,custom.position,''),
       'grip',coalesce(CASE WHEN (presentation.item->>'exercise_id')::uuid IS NOT DISTINCT FROM ex.exercise_id AND coalesce(presentation.item->>'local_custom_exercise_id',presentation.item->>'user_exercise_id')::uuid IS NOT DISTINCT FROM ex.user_exercise_id THEN presentation.item->>'grip' END,cat.grip,custom.grip,''),'notes',ex.notes,'equipment_brand_id',ex.equipment_brand_id,
       'sets',coalesce((SELECT jsonb_agg((to_jsonb(st)-ARRAY['id','workout_exercise_id','sync_id']) ||
           jsonb_build_object('id',st.sync_id,'legacy_id',st.id) ORDER BY CASE WHEN NOT EXISTS (SELECT 1 FROM public.exercise_sets other LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(coalesce(presentation.item->'sets','[]')) WHERE value->>'id'=other.sync_id::text) original ON true WHERE other.workout_exercise_id=ex.id AND (original.value IS NULL OR (original.value->>'set_number')::integer IS DISTINCT FROM other.set_number)) THEN (SELECT ordinal FROM jsonb_array_elements(coalesce(presentation.item->'sets','[]')) WITH ORDINALITY original(value,ordinal) WHERE original.value->>'id'=st.sync_id::text) END NULLS LAST,st.set_number,st.id)
        FROM public.exercise_sets st WHERE st.workout_exercise_id=ex.id),'[]'::jsonb))) ORDER BY ex.order_index,ex.id)
     FROM public.workout_exercises ex LEFT JOIN LATERAL (SELECT item FROM jsonb_array_elements(coalesce(meta.payload->'exercises','[]')) item WHERE item->>'id'=ex.sync_id::text) presentation ON true LEFT JOIN public.exercises cat ON cat.id=ex.exercise_id
     LEFT JOIN public.user_exercises custom ON custom.id=ex.user_exercise_id AND custom.user_id=p_owner
     WHERE ex.workout_id=w.id AND ex.user_id=p_owner),'[]'::jsonb)))
 FROM public.workouts w LEFT JOIN private.workout_sync_payloads meta ON meta.workout_id=w.id AND meta.user_id=p_owner
 WHERE w.id=p_workout AND w.user_id=p_owner;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_capture_workout(p_owner uuid,p_sync_id uuid,p_legacy_id bigint,p_force boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE snapshot jsonb; prior private.sync_entities%ROWTYPE; version bigint; record jsonb; kind text;
BEGIN
 -- Account erasure must not resurrect metadata while FK cascades remove it.
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'workouts') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='workouts' FOR UPDATE;
 snapshot:=private.saker_sync_workout_snapshot(p_legacy_id,p_owner);
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='workouts' AND entity_id=p_sync_id;
 IF NOT p_force AND FOUND AND ((snapshot IS NULL AND prior.change_type='delete') OR (snapshot IS NOT NULL AND prior.change_type='upsert' AND prior.record->'snapshot'=snapshot)) THEN RETURN; END IF;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN snapshot IS NULL THEN 'delete' ELSE 'upsert' END;
 IF snapshot IS NOT NULL THEN record:=jsonb_build_object('sync_id',p_sync_id,'server_version',version,'legacy_id',p_legacy_id,'snapshot',snapshot); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'workouts','workout',p_sync_id,version,kind,record,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_capture_workout(p_owner uuid,p_sync_id uuid,p_legacy_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $function$
 SELECT private.saker_sync_capture_workout(p_owner,p_sync_id,p_legacy_id,false);
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE;
 result jsonb; target bigint; created timestamptz:=(p_operation->>'created_at')::timestamptz;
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
 ELSIF command='create_workout' AND (base<>0 OR NOT private.saker_sync_is_uuid_v7(entity)) THEN result:=private.saker_sync_rejected_result(op,'invalid_entity_id','A new workout requires a UUIDv7 and base zero.');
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
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'workouts','workout',entity,command,result,p_server_time);
 RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_sync_capture_workout(uuid,uuid,bigint,boolean) FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
