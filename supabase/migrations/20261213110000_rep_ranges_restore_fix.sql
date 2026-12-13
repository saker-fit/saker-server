-- Fix for 20261213100000_rep_ranges: the planner restore validator listed target_reps_max as a
-- required key (private.saker_sync_restore_fields_ok checks exact keys; "int?" allows null, not
-- absence). Restore payloads from older builds, and single-target sets from current builds, omit
-- the key, so restoring a planned workout with sets was refused. The key is now checked only when
-- present. Body is 20261213100000's definition with only that line changed.
CREATE OR REPLACE FUNCTION private.saker_sync_validate_planner_restore(p_operation jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- target_reps_max is sent only when the set has a range: older builds and single targets omit it.
    IF NOT private.saker_sync_restore_fields_ok(grandchild,'{"set_number":"int","target_reps":"int","target_weight_kg":"num?","target_rpe":"num?","set_type":"label?","target_duration_seconds":"int?"}'::jsonb
         || CASE WHEN grandchild ? 'target_reps_max' THEN '{"target_reps_max":"int?"}'::jsonb ELSE '{}'::jsonb END) THEN
     RAISE EXCEPTION 'Invalid planner restore set' USING ERRCODE='22023'; END IF;
   END LOOP;
  END LOOP;
 END IF;
END;
$function$;
