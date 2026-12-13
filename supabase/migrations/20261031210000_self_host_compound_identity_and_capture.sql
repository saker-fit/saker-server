-- Self-host compound writes on the merged migration graph, found by the two-server
-- portability acceptance (no earlier fixture row wrote these shapes):
--  * a nutrition parent with children (recipe, goal) conflicted with itself: the
--    released immediate capture triggers versioned it once per row, then the
--    self-host revision check refused the advanced version;
--  * a new favorite or TDEE decision could not be created at all: the released
--    prepare trigger requires the owner-qualified UUIDv5 natural identity while
--    the self-host effect gate required UUIDv7;
--  * a private preference or adopted weight goal was rejected for the UUIDv5
--    identity the client derives for it.
-- Functions keep their owners and ACLs through CREATE OR REPLACE.
BEGIN;
CREATE OR REPLACE FUNCTION private.saker_sync_apply_nutrition_and_previous_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE op uuid:=(p_operation->>'operation_id')::uuid; device uuid:=(p_operation->>'device_id')::uuid;
 entity uuid:=(p_operation->>'entity_id')::uuid; kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
 base bigint:=(p_operation->>'base_version')::bigint; digest bytea:=private.saker_sync_token_digest(p_operation::text);
 prior private.sync_receipts%ROWTYPE; current_entity private.sync_entities%ROWTYPE; effect jsonb;
 effects jsonb:=p_operation->'payload'->'effects'; result jsonb; evidence jsonb; previous jsonb;
 created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict boolean:=false; legacy text; expected bigint; allow_create boolean;
BEGIN
 IF kind NOT IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision') THEN
  RETURN private.saker_sync_apply_planner_and_previous_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
 END IF;
 IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
  RAISE EXCEPTION 'Nutrition caller mismatch' USING ERRCODE='42501'; END IF;
 PERFORM private.saker_sync_require_device(p_user_id,device,p_client_version);
 PERFORM private.saker_sync_validate_nutrition(p_operation);
 SELECT * INTO prior FROM private.sync_receipts WHERE user_id=p_user_id AND operation_id=op FOR UPDATE;
 IF FOUND THEN
  IF prior.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(op,'operation_id_reused','The operation ID was already used for different input.'); END IF;
  IF prior.operation_result->>'operation_status'='applied' THEN RETURN prior.operation_result||jsonb_build_object('operation_status','duplicate'); END IF;
  RETURN prior.operation_result;
 END IF;
 IF created>p_server_time+interval '5 minutes' THEN result:=private.saker_sync_rejected_result(op,'operation_created_in_future','The operation timestamp is too far in the future.');
 ELSIF created<p_server_time-interval '365 days' THEN result:=private.saker_sync_rejected_result(op,'operation_receipt_expired','The operation is outside the idempotency-retention window.'); END IF;
 IF result IS NULL THEN
  -- All preconditions are checked before the first public-domain write.
  FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
   SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id
    AND domain='nutrition'
    AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
   expected:=(effect->>'base_version')::bigint;
   allow_create:=CASE effect->>'entity_type'
    WHEN 'food_log' THEN command IN ('log_food','replace_health_food_logs','ingest_device_foods')
    WHEN 'fasting_session' THEN command='start_fast'
    WHEN 'recipe' THEN command='create_recipe'
    WHEN 'custom_food' THEN command='create_custom_food'
    WHEN 'library_favorite' THEN command='set_library_favorite' AND p_operation->'payload'->'intent'->'is_favorite'='true'::jsonb
    WHEN 'nutrition_goal' THEN command='save_nutrition_goal' AND effect->>'entity_id'=p_operation->'payload'->'intent'->'plan'->>'id'
    WHEN 'nutrition_checkin' THEN command='record_nutrition_checkin'
    WHEN 'nutrition_preferences' THEN command IN ('set_nutrition_preferences','save_nutrition_goal','decide_effective_tdee')
    WHEN 'tdee_day_decision' THEN command='set_tdee_day_decision' ELSE false END;
   IF current_entity.server_version IS NULL THEN
    -- Favorites and TDEE decisions carry the owner-qualified natural identity
    -- the released prepare trigger derives and verifies on insert; every other
    -- new nutrition root is a client-minted UUIDv7.
    IF NOT (coalesce(allow_create,false) AND expected=0 AND (private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid)
      OR effect->>'entity_type' IN ('library_favorite','tdee_day_decision'))) THEN conflict:=true; END IF;
   ELSIF current_entity.server_version<>expected THEN conflict:=true;
   ELSIF current_entity.change_type='delete' AND NOT (coalesce(allow_create,false) AND effect->>'entity_type' IN ('library_favorite','tdee_day_decision')) THEN conflict:=true;
   END IF;
  END LOOP;
  IF NOT conflict THEN
   SELECT coalesce(jsonb_object_agg(entity_type||':'||entity_id,server_version),'{}'::jsonb) INTO previous
    FROM private.sync_entities WHERE user_id=p_user_id AND domain='nutrition';
   BEGIN
    -- The released immediate capture triggers defer to an open write context;
    -- without one they would version a parent once per child row and this
    -- operation would conflict with its own revision check below.
    INSERT INTO private.nutrition_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user_id);
    PERFORM private.saker_sync_write_nutrition(p_user_id,command,p_operation->'payload'->'intent',created);
    -- Flush captures only after the complete relationship mutation. Repeated
    -- deferred root/child events capture the same final record once.
    SET CONSTRAINTS public.saker_nutrition_capture IMMEDIATE;
    SET CONSTRAINTS public.saker_nutrition_capture DEFERRED;
    DELETE FROM private.nutrition_sync_write_context WHERE transaction_id=pg_current_xact_id();
    IF EXISTS(SELECT 1 FROM private.sync_entities e WHERE e.user_id=p_user_id AND e.domain='nutrition'
      AND (previous->>(e.entity_type||':'||e.entity_id))::bigint IS DISTINCT FROM e.server_version
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) wanted
        WHERE wanted->>'entity_type'=e.entity_type AND wanted->>'entity_id'=e.entity_id::text)) THEN
     RAISE EXCEPTION 'Nutrition effect closure changed' USING ERRCODE='P5401'; END IF;
    -- Even a semantically unchanged declared effect consumes exactly one
    -- conditional revision. Never increment one already captured by triggers.
    FOR effect IN SELECT value FROM jsonb_array_elements(effects) LOOP
     SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id
      AND domain='nutrition'
      AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
     expected:=(effect->>'base_version')::bigint;
     IF current_entity.server_version IS NULL OR current_entity.server_version=expected THEN
      SELECT legacy_id INTO legacy FROM private.nutrition_sync_payloads WHERE user_id=p_user_id AND entity_type=effect->>'entity_type' AND entity_id=(effect->>'entity_id')::uuid;
      IF legacy IS NULL THEN RAISE EXCEPTION 'Nutrition effect missing after mutation' USING ERRCODE='P5401'; END IF;
      PERFORM private.saker_sync_capture_nutrition(p_user_id,effect->>'entity_type',(effect->>'entity_id')::uuid,legacy,true);
     ELSIF current_entity.server_version<>expected+1 THEN
      RAISE EXCEPTION 'Nutrition revision advanced unexpectedly' USING ERRCODE='P5401';
     END IF;
    END LOOP;
   EXCEPTION WHEN SQLSTATE 'P5401' OR unique_violation THEN conflict:=true;
    WHEN foreign_key_violation THEN result:=private.saker_sync_rejected_result(op,'nutrition_dependency_required','A referenced private dependency must be synchronized first.');
   END;
  END IF;
  IF conflict THEN
   -- A new nutrition root may have no server revision. Preserve the ordinary
   -- positive-version conflict contract and return explicit compound review.
   result:=private.saker_sync_conflict_result(p_user_id,op,'nutrition',kind,entity,base);
   IF result->>'operation_status'='rejected' THEN
    result:=private.saker_sync_rejected_result(op,'nutrition_compound_conflict','Nutrition relationships changed; review the pending nutrition edits.');
   END IF;
  END IF;
 END IF;
 evidence:=private.saker_sync_nutrition_effects(p_user_id,effects);
 IF result IS NULL THEN
  SELECT * INTO current_entity FROM private.sync_entities WHERE user_id=p_user_id AND domain='nutrition' AND entity_id=entity AND entity_type=kind;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nutrition canonical capture missing' USING ERRCODE='55000'; END IF;
  result:=jsonb_build_object('operation_id',op,'operation_status','applied','server_version',current_entity.server_version,'server_record',coalesce(current_entity.record,'{}'::jsonb));
 END IF;
 result:=result||jsonb_build_object('operation_effects',evidence);
 PERFORM private.saker_sync_store_receipt(p_user_id,op,device,p_request_id,digest,'nutrition',kind,entity,command,result,p_server_time);
 RETURN result;
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_kind text := p_operation ->> 'entity_type';
  v_op uuid; v_device uuid; v_entity uuid; v_command text; v_base bigint; v_payload jsonb; v_created timestamptz;
  v_domain text; v_digest bytea; v_prior private.sync_receipts%ROWTYPE; v_current private.sync_entities%ROWTYPE;
  v_exists boolean; v_result jsonb; v_record jsonb; v_version bigint; v_newer boolean := false;
BEGIN
  -- Released-line compound operations (the planner/nutrition `expected_effects`
  -- grammar) belong to the released implementation at the bottom of the chain,
  -- which migration 20261027005530 renamed to saker_sync_apply_weight_water_operation
  -- on this graph; both lineages capture into the shared streams.
  IF v_kind IN ('training_program','planned_workout','planned_recovery','recovery_session',
      'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
    AND pg_catalog.jsonb_typeof(p_operation -> 'payload') = 'object' AND (p_operation -> 'payload') ? 'expected_effects' THEN
    RETURN private.saker_sync_apply_weight_water_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('weight_goal', 'private_preference') THEN
    RETURN private.saker_sync_apply_health_and_previous_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF NOT coalesce(private.saker_sync_has_exact_keys(p_operation, ARRAY['operation_id','device_id','entity_type','entity_id','command','base_version','payload_version','created_at','payload']::text[]), false)
    OR pg_catalog.jsonb_typeof(p_operation -> 'payload') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'A sync operation has an invalid shape.' USING ERRCODE = '22023';
  END IF;
  v_op := (p_operation ->> 'operation_id')::uuid;
  v_device := (p_operation ->> 'device_id')::uuid;
  v_entity := (p_operation ->> 'entity_id')::uuid;
  v_command := p_operation ->> 'command';
  v_base := (p_operation ->> 'base_version')::bigint;
  v_payload := p_operation -> 'payload';
  v_created := (p_operation ->> 'created_at')::timestamptz;
  v_domain := CASE v_kind WHEN 'weight_goal' THEN 'weight_goals' ELSE 'private_preferences' END;
  IF NOT coalesce(private.saker_sync_is_uuid_v7(v_op), false) OR NOT coalesce(private.saker_sync_is_uuid_v7(v_device), false)
    OR v_base NOT BETWEEN 0 AND 9007199254740991 OR (p_operation ->> 'payload_version')::numeric <> 1 THEN
    RAISE EXCEPTION 'A sync operation has invalid scalar values.' USING ERRCODE = '22023';
  END IF;
  IF NOT ((v_kind = 'weight_goal' AND v_command IN ('upsert_weight_goal', 'delete_weight_goal'))
    OR (v_kind = 'private_preference' AND v_command = 'upsert_private_preference')) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.' USING ERRCODE = '22023';
  END IF;
  -- Structural payload mistakes are request-level errors (same as Weight).
  IF v_command = 'delete_weight_goal' THEN
    IF v_payload <> '{}'::jsonb THEN RAISE EXCEPTION 'Weight goal delete payload must be empty.' USING ERRCODE = '22023'; END IF;
  ELSIF v_command = 'upsert_weight_goal' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_weight_kg') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_weight_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_date') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_date') NOT IN ('string', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'weekly_rate_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'active') <> 'boolean'
      OR pg_catalog.jsonb_typeof(v_payload -> 'weigh_in_weekday') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'mode') <> 'string' THEN
      RAISE EXCEPTION 'Weight goal payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['key','value','updated_at']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'key') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'updated_at') <> 'string'
      OR NOT coalesce(private.saker_sync_is_offset_timestamp(v_payload ->> 'updated_at'), false) THEN
      RAISE EXCEPTION 'Private preference payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
    RAISE EXCEPTION 'Sync caller mismatch.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.saker_sync_require_device(p_user_id, v_device, p_client_version);
  v_digest := private.saker_sync_token_digest(p_operation::text);
  SELECT receipt.* INTO v_prior FROM private.sync_receipts AS receipt
  WHERE receipt.user_id = p_user_id AND receipt.operation_id = v_op FOR UPDATE;
  IF FOUND THEN
    IF v_prior.request_digest <> v_digest THEN
      RETURN private.saker_sync_rejected_result(v_op, 'operation_id_reused', 'The operation ID was already used for different input.');
    END IF;
    IF v_prior.operation_result ->> 'operation_status' = 'applied' THEN
      RETURN v_prior.operation_result || pg_catalog.jsonb_build_object('operation_status', 'duplicate');
    END IF;
    RETURN v_prior.operation_result;
  END IF;
  IF v_created > p_server_time + interval '5 minutes' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_created_in_future', 'The operation timestamp is too far in the future.');
  ELSIF v_created < p_server_time - interval '365 days' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_receipt_expired', 'The operation is outside the idempotency-retention window.');
  ELSIF v_command = 'upsert_weight_goal' AND NOT private.saker_sync_weight_goal_valid(v_payload) THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_weight_goal', 'The weight goal values are out of range.');
  ELSIF v_command = 'upsert_private_preference' AND v_payload ->> 'key' !~ '^[a-z0-9_.-]{1,64}$' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_preference_key', 'Preference keys use 1 through 64 of a-z, 0-9, _ . -.');
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity FOR UPDATE;
    v_exists := FOUND;
    IF v_exists AND v_current.entity_type IS DISTINCT FROM v_kind THEN
      v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'The entity ID belongs to another entity type.');
    ELSIF v_command = 'delete_weight_goal' THEN
      IF NOT v_exists OR v_current.change_type = 'delete' OR v_current.server_version <> v_base THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSE
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_current.server_version + 1, 'delete', NULL, p_server_time, false);
      END IF;
    ELSIF NOT v_exists THEN
      IF v_base <> 0 THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      -- Clients derive UUIDv5 identities for a preference key and for a goal
      -- adopted from the legacy table, so independent devices converge on one
      -- entity. Entities are owner-scoped; duplicate keys stay refused below.
      ELSIF NOT (private.saker_sync_is_uuid_v7(v_entity) OR pg_catalog.substr(v_entity::text, 15, 1) = '5') THEN
        v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'New synchronized entities require a UUIDv7 or derived UUIDv5 identity.');
      ELSIF v_kind = 'private_preference' AND EXISTS (
        SELECT 1 FROM private.sync_entities AS other
        WHERE other.user_id = p_user_id AND other.domain = v_domain AND other.change_type = 'upsert' AND other.record ->> 'key' = v_payload ->> 'key') THEN
        v_result := private.saker_sync_rejected_result(v_op, 'duplicate_preference_key', 'Another preference entity already owns this key.');
      ELSE
        v_record := v_payload || CASE WHEN v_kind = 'weight_goal'
          THEN pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', 1, 'created_at', p_server_time, 'updated_at', p_server_time)
          ELSE pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', 1, 'created_at', p_server_time) END;
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, 1, 'upsert', v_record, p_server_time, true);
      END IF;
    ELSIF v_current.change_type = 'delete' THEN
      v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
    ELSE
      IF v_kind = 'private_preference' THEN
        IF v_current.record ->> 'key' IS DISTINCT FROM v_payload ->> 'key' THEN
          v_result := private.saker_sync_rejected_result(v_op, 'preference_key_immutable', 'A preference entity cannot change its key.');
        END IF;
        -- Last writer wins by client updated_at; equal or older stays a review conflict.
        v_newer := (v_payload ->> 'updated_at')::timestamptz > (v_current.record ->> 'updated_at')::timestamptz;
      END IF;
      IF v_result IS NULL AND v_current.server_version <> v_base AND NOT v_newer THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSIF v_result IS NULL THEN
        v_version := v_current.server_version + 1;
        v_record := v_payload || CASE WHEN v_kind = 'weight_goal'
          THEN pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at', 'updated_at', p_server_time)
          ELSE pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at') END;
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_version, 'upsert', v_record, p_server_time, false);
      END IF;
    END IF;
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity;
    v_result := pg_catalog.jsonb_build_object('operation_id', v_op, 'operation_status', 'applied',
      'server_version', v_current.server_version, 'server_record', coalesce(v_current.record, '{}'::jsonb));
  END IF;
  PERFORM private.saker_sync_store_receipt(p_user_id, v_op, v_device, p_request_id, v_digest, v_domain, v_kind, v_entity, v_command, v_result, p_server_time);
  RETURN v_result;
END;
$function$;
NOTIFY pgrst,'reload schema';
COMMIT;
