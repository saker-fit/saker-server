-- Forward only: Nutrition changesets (food logs, fasting, goals, check-ins,
-- preferences). On the merged graph a device operation carrying
-- `expected_effects` reaches the released P9A writer through the chain head
-- (20261107120012) -> saker_sync_apply_weight_water_operation (the released
-- dispatcher renamed by 20261027005530) -> saker_nutrition_apply_operation
-- (20260920220333). The self-host `effects` grammar keeps its own writer
-- (20261031210000). The P9A executor is extracted unchanged; devices keep the
-- same results and AI changes publish through the same capture path.
BEGIN;

-- P9A command execution without device, receipt or caller concerns: validate,
-- effect/head preconditions, write and publication check. The caller holds the
-- account, nutrition table and nutrition stream locks.
CREATE FUNCTION private.saker_nutrition_execute(p_user uuid,p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
  identity uuid:=(p_operation->>'entity_id')::uuid; command text:=p_operation->>'command';
  head private.sync_entities%ROWTYPE;
  effects jsonb; effect jsonb; conflicts jsonb:='[]'; result jsonb; changes jsonb; conflict jsonb;
  expects_new boolean; allows_create boolean; allows_recreate boolean; conflict_needed boolean;
BEGIN
  effects:=private.saker_nutrition_validate(p_operation);
  FOR effect IN SELECT e FROM jsonb_array_elements(effects) e LOOP
    SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='nutrition' AND entity_id=(effect->>'entity_id')::uuid;
    IF FOUND AND head.entity_type<>effect->>'entity_type' THEN
      result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_nutrition_identity','An identity is already in use.'); EXIT;
    END IF;
    expects_new:=(command IN ('log_food','start_fast','create_recipe','create_custom_food') AND effect->>'entity_id'=identity::text)
      OR (command='replace_health_food_logs' AND effect->>'entity_type'='food_log' AND effect->>'change_type'='upsert');
    allows_recreate:=effect->>'entity_type' IN ('library_favorite','tdee_day_decision','nutrition_preferences') AND effect->>'change_type'='upsert';
    allows_create:=expects_new OR allows_recreate OR (command='save_nutrition_goal' AND effect->>'entity_id'=identity::text)
      OR (command='record_nutrition_checkin' AND effect->>'entity_type'='nutrition_checkin');
    conflict_needed:=CASE WHEN head.entity_id IS NULL THEN (effect->>'base_version')::bigint<>0 OR NOT allows_create
      ELSE expects_new OR head.server_version<>(effect->>'base_version')::bigint OR (head.change_type='delete' AND NOT allows_recreate) END;
    IF conflict_needed THEN
      IF head.entity_id IS NULL THEN
        conflict:=jsonb_build_object('code','entity_not_found','entity_type',effect->>'entity_type','entity_id',effect->>'entity_id',
          'base_version',effect->'base_version','server_version',NULL);
      ELSE
        conflict:=private.saker_sync_conflict_result(p_user,v_operation_id,'nutrition',head.entity_type,head.entity_id,(effect->>'base_version')::bigint)->'conflict';
      END IF;
      conflicts:=conflicts||jsonb_build_array(conflict);
    ELSIF head.entity_id IS NULL AND NOT allows_recreate AND NOT private.saker_sync_is_uuid_v7((effect->>'entity_id')::uuid) THEN
      result:=private.saker_sync_rejected_result(v_operation_id,'invalid_entity_id','New synchronized entities require a UUIDv7 identity.'); EXIT;
    END IF;
  END LOOP;
  IF result IS NULL AND jsonb_array_length(conflicts)>0 THEN
    result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','conflict','effect_conflicts',conflicts);
    IF octet_length(result::text)+4096>2097152 THEN
      result:=private.saker_sync_rejected_result(v_operation_id,'nutrition_conflict_too_large','Refresh the complete nutrition snapshot before reviewing this change.');
    END IF;
  END IF;
  IF result IS NULL THEN
    BEGIN
      PERFORM private.saker_nutrition_write(p_user,p_operation);
      SELECT jsonb_agg(jsonb_build_object('cursor',c.cursor,'entity_type',c.entity_type,'entity_id',c.entity_id,
        'version',c.server_version,'change_type',c.change_type,'changed_at',c.changed_at)
        || CASE WHEN c.change_type='upsert' THEN jsonb_build_object('record',c.record) ELSE '{}'::jsonb END ORDER BY c.cursor)
        INTO changes FROM private.sync_changes c JOIN jsonb_array_elements(effects) e
          ON c.entity_id=(e->>'entity_id')::uuid AND c.entity_type=e->>'entity_type'
          AND c.server_version=(e->>'base_version')::bigint+1
        WHERE c.user_id=p_user AND c.domain='nutrition';
      IF jsonb_array_length(changes) IS DISTINCT FROM jsonb_array_length(effects) THEN
        RAISE EXCEPTION 'Nutrition write failed to publish every effect exactly once.' USING ERRCODE='55000';
      END IF;
      SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='nutrition' AND entity_id=identity;
      result:=jsonb_build_object('operation_id',v_operation_id,'operation_status','applied','server_version',head.server_version,
        'server_record',coalesce(head.record,'{}'::jsonb),'effects',changes);
      IF octet_length(result::text)+4096>2097152 THEN
        RAISE EXCEPTION 'Nutrition compound acknowledgement exceeds response limit.' USING ERRCODE='22023';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'P9N01' THEN result:=private.saker_sync_rejected_result(v_operation_id,'nutrition_dependencies_changed','Dependent nutrition records changed. Refresh and review this complete action.');
      WHEN insufficient_privilege OR foreign_key_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'invalid_reference','A referenced nutrition record is unavailable.');
      WHEN raise_exception THEN result:=private.saker_sync_rejected_result(v_operation_id,'nutrition_rule_blocked','The nutrition action is blocked by an existing domain rule.');
      WHEN unique_violation THEN result:=private.saker_sync_rejected_result(v_operation_id,'duplicate_nutrition_identity','A nutrition identity or unique value is already in use.');
      WHEN check_violation OR not_null_violation OR numeric_value_out_of_range OR invalid_text_representation OR invalid_parameter_value THEN
        result:=private.saker_sync_rejected_result(v_operation_id,'invalid_nutrition_value','The nutrition command cannot be applied to these records.');
    END;
  END IF;
  RETURN result;
END;
$function$;

-- The device wrapper is caller check, device check, receipt, then execute.
-- Validation still precedes the timestamp window, as in the released order.
CREATE OR REPLACE FUNCTION private.saker_nutrition_apply_operation(p_user uuid,p_request uuid,p_client bigint,
  p_operation jsonb,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
  device_id uuid:=(p_operation->>'device_id')::uuid; identity uuid:=(p_operation->>'entity_id')::uuid;
  kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
  digest bytea:=private.saker_sync_token_digest(p_operation::text);
  prior_receipt private.sync_receipts%ROWTYPE; result jsonb;
  created timestamptz:=(p_operation->>'created_at')::timestamptz;
BEGIN
  IF p_user IS DISTINCT FROM private.saker_sync_require_caller() THEN
    RAISE EXCEPTION 'Sync caller mismatch.' USING ERRCODE='42501';
  END IF;
  PERFORM private.saker_sync_require_device(p_user,device_id,p_client);
  SELECT * INTO prior_receipt FROM private.sync_receipts WHERE user_id=p_user AND sync_receipts.operation_id=v_operation_id FOR UPDATE;
  IF FOUND THEN
    IF prior_receipt.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(v_operation_id,'operation_id_reused','The operation ID was already used for different input.'); END IF;
    RETURN prior_receipt.operation_result||CASE WHEN prior_receipt.operation_result->>'operation_status'='applied'
      THEN '{"operation_status":"duplicate"}'::jsonb ELSE '{}'::jsonb END;
  END IF;
  PERFORM private.saker_nutrition_validate(p_operation);
  IF created>p_now+interval '5 minutes' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_created_in_future','The operation timestamp is too far in the future.');
  ELSIF created<p_now-interval '365 days' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
  ELSE
    result:=private.saker_nutrition_execute(p_user,p_operation);
  END IF;
  PERFORM private.saker_sync_store_receipt(p_user,v_operation_id,device_id,p_request,digest,'nutrition',kind,identity,command,result,p_now);
  RETURN result;
END;
$function$;

-- The daily food-log limit also counts an owner's reviewed changeset, whose
-- delegated session carries no request identity. Every other path is unchanged.
CREATE OR REPLACE FUNCTION public._enforce_food_log_daily_limit()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  _count INT;
  _caller UUID := auth.uid();
BEGIN
  IF (auth.jwt() ->> 'role') != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF _caller IS NULL THEN
    IF private.saker_write_authorized(NEW.user_id) THEN
      _caller := NEW.user_id;
    ELSE
      RAISE EXCEPTION 'Not authenticated';
    END IF;
  END IF;

  IF NOT public._food_log_counts_toward_daily_limit(NEW.log_source) THEN
    RETURN NEW;
  END IF;

  SELECT count(*)::int
    INTO _count
    FROM public.food_log_rate_limit_events
   WHERE user_id = _caller
     AND created_at >= now() - interval '1 day';

  IF _count >= 500 THEN
    RAISE EXCEPTION 'Daily logging limit reached.';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public._record_food_log_rate_limit_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
  IF (auth.jwt() ->> 'role') != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL AND NOT private.saker_write_authorized(NEW.user_id) THEN
    RETURN NEW;
  END IF;

  IF NOT public._food_log_counts_toward_daily_limit(NEW.log_source) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.food_log_rate_limit_events (
    food_log_id,
    user_id,
    log_source,
    created_at
  )
  VALUES (
    NEW.id,
    NEW.user_id,
    COALESCE(NULLIF(trim(lower(NEW.log_source)), ''), 'manual'),
    now()
  );

  RETURN NEW;
END;
$function$;

-- Child identities must be the same at preview and apply, so they derive from
-- the change's fixed operation ID and time: a UUIDv7 with a hashed tail.
CREATE FUNCTION private.saker_change_derived_uuid_v7(p_seed uuid,p_at timestamptz,p_key text)
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path='' AS $function$
DECLARE b bytea:=substring(sha256(convert_to(p_seed::text||':'||p_key,'UTF8')) FROM 1 FOR 16);
BEGIN
  b:=overlay(b PLACING substring(int8send(floor(extract(epoch FROM p_at)*1000)::bigint) FROM 3) FROM 1 FOR 6);
  b:=set_byte(b,6,(get_byte(b,6)&15)|112);
  b:=set_byte(b,8,(get_byte(b,8)&63)|128);
  RETURN encode(b,'hex')::uuid;
END; $function$;

-- Reviewed nutrition state: the released canonical record without legacy
-- bigint keys, which a rolled-back preview consumes from sequences.
CREATE FUNCTION private.saker_change_nutrition_view(p_data jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE WHEN jsonb_typeof(p_data)<>'object' THEN p_data ELSE (p_data-'legacy_id')
    ||CASE WHEN jsonb_typeof(p_data->'targets')='array' THEN jsonb_build_object('targets',
      (SELECT coalesce(jsonb_agg(t-'legacy_id' ORDER BY o),'[]') FROM jsonb_array_elements(p_data->'targets') WITH ORDINALITY x(t,o))) ELSE '{}'::jsonb END END;
$function$;

CREATE FUNCTION private.saker_change_nutrition_version(p_user uuid,p_kind text,p_id uuid)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT coalesce((SELECT server_version FROM private.sync_entities WHERE user_id=p_user AND domain='nutrition'
    AND entity_type=p_kind AND entity_id=p_id),0);
$function$;

CREATE FUNCTION private.saker_change_nutrition_effect(p_user uuid,p_kind text,p_id uuid,p_base bigint,p_change text DEFAULT 'upsert')
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT jsonb_build_object('entity_type',p_kind,'entity_id',p_id,
    'base_version',coalesce(p_base,private.saker_change_nutrition_version(p_user,p_kind,p_id)),'change_type',p_change);
$function$;

-- A food log's values are per quantity unit, as the app stores them. An owned
-- custom food or a catalog food (not quarantined) supplies its own values,
-- scaled to the unit the way the app's logging sheet does.
CREATE FUNCTION private.saker_change_nutrition_food(p_user uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE unit text:=p_payload->>'quantity_unit'; quantity jsonb:=p_payload->'quantity'; food jsonb; nutrients jsonb;
  custom public.custom_foods%ROWTYPE; cache public.food_cache%ROWTYPE; per100 jsonb; serving jsonb;
  size double precision; grams numeric; factor numeric; key text;
  manual text[]:=ARRAY['food_name','brand','serving_description','serving_size_g','calories','protein_g','carbs_g','fat_g',
    'fiber_g','sugar_g','added_sugar_g','sodium_g','potassium_g','calcium_g','iron_g','cholesterol_g','fat_saturated_g','caffeine_g'];
BEGIN
  IF (p_payload ? 'custom_food_id')::int+(p_payload ? 'barcode')::int+(p_payload ? 'food_name')::int<>1 THEN
    RAISE EXCEPTION 'Give a food_name with values, a custom_food_id or a catalog barcode.' USING ERRCODE='22023'; END IF;
  IF NOT p_payload ? 'food_name' THEN
    IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_payload) k WHERE k=ANY(manual)) THEN
      RAISE EXCEPTION 'A referenced food supplies its own values.' USING ERRCODE='22023'; END IF;
    IF unit IS NOT NULL AND unit NOT IN ('serving','g','oz','ml') THEN
      RAISE EXCEPTION 'A referenced food is logged in serving, g, oz or ml.' USING ERRCODE='22023'; END IF;
    grams:=CASE unit WHEN 'oz' THEN 28.3495 WHEN 'g' THEN 1 WHEN 'ml' THEN 1 END;
  END IF;
  IF p_payload ? 'custom_food_id' THEN
    SELECT * INTO custom FROM public.custom_foods WHERE user_id=p_user AND sync_id=(p_payload->>'custom_food_id')::uuid;
    IF NOT FOUND THEN RETURN '{"status":"rejected","code":"food_unavailable"}'::jsonb; END IF;
    nutrients:=jsonb_build_object('calories',custom.calories,'protein_g',custom.protein_g,'carbs_g',custom.carbs_g,'fat_g',custom.fat_g,
      'fiber_g',custom.fiber_g,'sugar_g',custom.sugar_g,'added_sugar_g',custom.added_sugar_g,'fat_saturated_g',custom.fat_saturated_g,
      'fat_trans_monoenoic_g',custom.fat_trans_monoenoic_g,'cholesterol_g',custom.cholesterol_g,'sodium_g',custom.sodium_g,
      'potassium_g',custom.potassium_g,'calcium_g',custom.calcium_g,'iron_g',custom.iron_g,'vitamin_d_g',custom.vitamin_d_g,
      'magnesium_g',custom.magnesium_g,'vitamin_b12_g',custom.vitamin_b12_g);
    IF coalesce(unit,'serving')='serving' THEN
      unit:=coalesce(custom.serving_description,'serving');
    ELSIF custom.serving_size_g>0 THEN
      -- Same as the app: a weight unit scales the serving by its gram weight.
      factor:=grams/custom.serving_size_g::numeric;
      SELECT jsonb_object_agg(k,CASE WHEN jsonb_typeof(v)='number' THEN to_jsonb(((v#>>'{}')::numeric*factor)::double precision) ELSE v END)
        INTO nutrients FROM jsonb_each(nutrients) x(k,v);
    ELSE RETURN '{"status":"rejected","code":"unit_unavailable"}'::jsonb;
    END IF;
    food:=nutrients||jsonb_build_object('food_name',custom.food_name,'custom_food_id',custom.sync_id,'barcode',custom.barcode,
      'brand',custom.brand,'serving_size_g',custom.serving_size_g,'serving_description',custom.serving_description,
      'nutriscore_grade',custom.nutriscore_grade,'nova_group',custom.nova_group,'log_source','custom','serving_basis','serving',
      'quantity_unit',unit);
    quantity:=coalesce(quantity,'1');
  ELSIF p_payload ? 'barcode' THEN
    SELECT * INTO cache FROM public.food_cache WHERE barcode=p_payload->>'barcode' AND NOT is_quarantined;
    IF NOT FOUND THEN RETURN '{"status":"rejected","code":"food_unavailable"}'::jsonb; END IF;
    per100:=jsonb_strip_nulls(jsonb_build_object('calories',cache.calories_100g,'protein_g',cache.protein_100g,'carbs_g',cache.carbs_100g,
      'fat_g',cache.fat_100g,'fiber_g',cache.fiber_100g,'sugar_g',cache.sugar_100g,'added_sugar_g',cache.added_sugar_100g,
      'iron_g',cache.iron_100g,'vitamin_d_g',cache.vitamin_d_100g,'calcium_g',cache.calcium_100g,'magnesium_g',cache.magnesium_100g,
      'potassium_g',cache.potassium_100g,'vitamin_b12_g',cache.vitamin_b12_100g));
    -- normalizeOpenFoodFactsNutrition: an explicit serving wins; otherwise a
    -- gram serving scales the per-100 g values unless its label is a count.
    IF jsonb_typeof(cache.serving_nutrition)='object' THEN
      SELECT coalesce(jsonb_object_agg(k,v),'{}') INTO serving FROM jsonb_each(cache.serving_nutrition) x(k,v)
        WHERE k IN ('calories','protein_g','carbs_g','fat_g','fiber_g','sugar_g','added_sugar_g','iron_g','vitamin_d_g','calcium_g',
          'magnesium_g','potassium_g','vitamin_b12_g') AND jsonb_typeof(v)='number';
      size:=cache.serving_size_g;
    ELSE
      size:=CASE WHEN coalesce(btrim(cache.serving_description),'') ~* '\m(piece|pieces|cookie|cookies|nugget|nuggets|slice|slices|bite|bites|stick|sticks)\M'
        AND NOT cache.is_manual_contribution THEN NULL ELSE cache.serving_size_g END;
      IF size>0 THEN
        SELECT coalesce(jsonb_object_agg(k,to_jsonb(((v#>>'{}')::numeric*size::numeric/100)::double precision)),'{}') INTO serving FROM jsonb_each(per100) x(k,v);
      END IF;
    END IF;
    unit:=coalesce(unit,CASE WHEN serving IS NULL THEN 'g' ELSE 'serving' END);
    grams:=CASE unit WHEN 'oz' THEN 28.3495 WHEN 'g' THEN 1 WHEN 'ml' THEN 1 END;
    IF unit='serving' THEN
      IF serving IS NULL THEN RETURN '{"status":"rejected","code":"unit_unavailable"}'::jsonb; END IF;
      nutrients:=serving;
    ELSE
      SELECT coalesce(jsonb_object_agg(k,to_jsonb(((v#>>'{}')::numeric*grams/100)::double precision)),'{}') INTO nutrients FROM jsonb_each(per100) x(k,v);
    END IF;
    food:=jsonb_build_object('calories',coalesce(nutrients->'calories','0'),'protein_g',coalesce(nutrients->'protein_g','0'),
      'carbs_g',coalesce(nutrients->'carbs_g','0'),'fat_g',coalesce(nutrients->'fat_g','0'))
      ||(nutrients-ARRAY['calories','protein_g','carbs_g','fat_g'])
      ||jsonb_build_object('food_name',cache.name,'barcode',cache.barcode,'brand',cache.brand,'serving_size_g',size,
        'serving_description',nullif(btrim(cache.serving_description),''),'serving_basis',CASE WHEN serving IS NULL THEN 'per_100g' ELSE 'serving' END,
        'nutrition_per_100g',per100,'serving_nutrition',serving,'is_verified',cache.is_verified,'nutriscore_grade',cache.nutriscore_grade,
        'nova_group',cache.nova_group,'image_front_small_url',cache.image_url,'log_source','food_cache','quantity_unit',unit);
    quantity:=coalesce(quantity,CASE WHEN unit IN ('g','ml') THEN '100'::jsonb ELSE '1'::jsonb END);
  ELSE
    IF NOT p_payload ?& ARRAY['calories','protein_g','carbs_g','fat_g'] THEN
      RAISE EXCEPTION 'A described food needs calories, protein_g, carbs_g and fat_g.' USING ERRCODE='22023'; END IF;
    food:='{}';
    FOREACH key IN ARRAY manual LOOP
      IF p_payload ? key THEN food:=food||jsonb_build_object(key,p_payload->key); END IF;
    END LOOP;
    food:=food||jsonb_build_object('log_source','saker_ai','serving_basis','serving','quantity_unit',coalesce(unit,'serving'));
    quantity:=coalesce(quantity,'1');
  END IF;
  RETURN food||jsonb_build_object('logged_at',p_payload->'logged_at','quantity',quantity);
END; $function$;

-- Day targets rotate from the plan's local start date, one per civil day, as
-- the app normalizes them. Retained days keep their identities.
CREATE FUNCTION private.saker_change_nutrition_targets(p_plan uuid,p_existing jsonb,p_targets jsonb,p_same boolean,p_seed uuid,p_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $function$
DECLARE t jsonb; i integer:=0; result jsonb:='[]'; prior jsonb;
BEGIN
  IF jsonb_typeof(p_targets)<>'array' OR jsonb_array_length(p_targets) NOT BETWEEN 1 AND 7 OR (p_same AND jsonb_array_length(p_targets)<>1) THEN
    RAISE EXCEPTION 'Give 1 to 7 day targets, exactly 1 when every day is the same.' USING ERRCODE='22023'; END IF;
  FOR t IN SELECT value FROM jsonb_array_elements(p_targets) WITH ORDINALITY x(value,o) ORDER BY o LOOP
    PERFORM private.saker_nutrition_fields(t,'{"calorie_target":"integer","protein_g":"number","carbs_g":"number","fat_g":"number"}',
      ARRAY['calorie_target','protein_g','carbs_g','fat_g']);
    SELECT value INTO prior FROM jsonb_array_elements(coalesce(p_existing,'[]')) WHERE (value->>'day_index')::integer=i;
    result:=result||jsonb_build_array(t||jsonb_build_object('id',coalesce((prior->>'id')::uuid,private.saker_change_derived_uuid_v7(p_seed,p_at,'nutrition_target:'||i)),
      'plan_id',p_plan,'day_index',i,'tdee_offset_kcal',NULL,'protein_multiplier_bw',NULL,'carb_percentage',NULL));
    prior:=NULL; i:=i+1;
  END LOOP;
  RETURN result;
END; $function$;

-- Maps the executor result onto the changeset adapter contract. The reviewed
-- after state is the released record of p_after (legacy keys removed).
CREATE FUNCTION private.saker_change_nutrition_result(p_user uuid,p_kind text,p_entity uuid,p_operation jsonb,p_before jsonb,
  p_after_kind text,p_after uuid,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_result->>'operation_status'='conflict' THEN RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb; END IF;
  IF p_result->>'operation_status' IS DISTINCT FROM 'applied' THEN
    RETURN jsonb_build_object('status','rejected','code',coalesce(p_result->>'error_code','change_rejected')); END IF;
  RETURN jsonb_build_object('status','applied','entity_type',p_kind,'entity_id',p_entity,'operation',p_operation,
    'before',private.saker_change_nutrition_view(p_before),
    'after',private.saker_change_nutrition_view(private.saker_nutrition_canonical(p_user,p_after_kind,p_after)),
    'effects',(SELECT jsonb_agg(jsonb_build_object('stream','nutrition','entity_type',e->>'entity_type','id',e->>'entity_id') ORDER BY o)
      FROM jsonb_array_elements(p_operation#>'{payload,expected_effects}') WITH ORDINALITY x(e,o)));
END; $function$;

-- Food logs, fasting sessions, nutrition goals, check-ins and preferences.
-- Each command builds the released P9A operation from the athlete's current
-- records, so a record that changes before apply rebuilds a different
-- operation and the framework refuses it. Partial edits keep omitted fields.
CREATE FUNCTION private.saker_change_nutrition(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  seed uuid:=(p_change->>'operation_id')::uuid; requested timestamptz:=(p_change->>'requested_at')::timestamptz;
  kind text; target uuid:=entity; target_base bigint:=base; result_kind text; after_kind text; after_id uuid:=entity;
  existing jsonb; before jsonb; device jsonb; effects jsonb; op jsonb; food jsonb; plan jsonb; prefs jsonb; deactivated jsonb:='[]';
  active public.fasting_sessions%ROWTYPE; zone text; same boolean; r record;
  food_rules jsonb:='{"food_name":"string","brand":"string?","serving_description":"string?","serving_size_g":"number?",
    "calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","fiber_g":"number?","sugar_g":"number?",
    "added_sugar_g":"number?","sodium_g":"number?","potassium_g":"number?","calcium_g":"number?","iron_g":"number?",
    "cholesterol_g":"number?","fat_saturated_g":"number?","caffeine_g":"number?","logged_at":"timestamp","quantity":"number","quantity_unit":"string"}';
  goal_rules jsonb:='{"title":"string?","mode":"string","goal_direction":"string","goal_pace":"string","start_date":"date","end_date":"date?",
    "checkin_interval_days":"positive","checkin_time_local":"time","timezone":"string","is_active":"boolean","same_every_day":"boolean","targets":"array"}';
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Nutrition change caller mismatch.' USING ERRCODE='42501'; END IF;
  IF command IN ('log_food','start_fast','record_nutrition_checkin') AND base<>0 THEN
    RAISE EXCEPTION 'A new record has expected_version 0.' USING ERRCODE='22023'; END IF;
  kind:=CASE WHEN command IN ('log_food','update_food_log','delete_food_log') THEN 'food_log'
    WHEN command IN ('start_fast','end_fast','update_fasting_session','delete_fasting_session') THEN 'fasting_session'
    WHEN command IN ('save_nutrition_goal','record_nutrition_checkin') THEN 'nutrition_goal'
    WHEN command='set_nutrition_preferences' THEN 'nutrition_preferences' END;
  IF kind IS NULL THEN RAISE EXCEPTION 'Unsupported nutrition change.' USING ERRCODE='22023'; END IF;
  IF command='set_nutrition_preferences' AND entity IS DISTINCT FROM p_user THEN
    RAISE EXCEPTION 'Nutrition preferences use the athlete account id.' USING ERRCODE='22023'; END IF;
  result_kind:=CASE command WHEN 'record_nutrition_checkin' THEN 'nutrition_checkin' ELSE kind END;
  after_kind:=result_kind;
  -- Edits need the current record; a goal or preferences at version 0 is new.
  IF command NOT IN ('log_food','start_fast','record_nutrition_checkin')
    AND (base<>0 OR command NOT IN ('save_nutrition_goal','set_nutrition_preferences')) THEN
    existing:=private.saker_nutrition_canonical(p_user,kind,entity);
    IF existing IS NULL THEN
      IF private.saker_change_nutrition_version(p_user,kind,entity)=0 THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
      RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb;
    END IF;
  END IF;
  before:=existing;
  -- The released writer refuses these too; name the reason for the athlete.
  IF command IN ('update_food_log','delete_food_log') AND existing->>'log_source' IN ('health_connect','apple_health') THEN
    RETURN '{"status":"rejected","code":"device_health_entry"}'::jsonb; END IF;
  CASE command
  WHEN 'log_food' THEN
    PERFORM private.saker_nutrition_fields(payload,food_rules||'{"custom_food_id":"uuid","barcode":"string","end_active_fast":"boolean"}',ARRAY['logged_at']);
    food:=private.saker_change_nutrition_food(p_user,payload);
    IF food ? 'status' THEN RETURN food; END IF;
    food:=food||jsonb_build_object('id',entity);
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,'food_log',entity,0));
    device:=jsonb_build_object('apply_fasting',coalesce(payload->'end_active_fast','true'),'food',food,'end_fast',NULL);
    -- The released reconciliation: calorie intake logged inside the active
    -- fast, up to the decision time, ends that fast at the intake time.
    SELECT * INTO active FROM public.fasting_sessions WHERE user_id=p_user AND end_time IS NULL;
    IF coalesce((device->>'apply_fasting')::boolean AND active.id IS NOT NULL
      AND (food->>'logged_at')::timestamptz>=active.start_time AND (food->>'logged_at')::timestamptz<=requested
      AND (food->>'calories')::numeric*(food->>'quantity')::numeric>0,false) THEN
      device:=device||jsonb_build_object('end_fast',jsonb_build_object('id',active.id,'end_time',food->'logged_at',
        'base_version',private.saker_change_nutrition_version(p_user,'fasting_session',active.id)));
      effects:=effects||jsonb_build_array(private.saker_change_nutrition_effect(p_user,'fasting_session',active.id,NULL));
    END IF;
  WHEN 'update_food_log' THEN
    PERFORM private.saker_nutrition_fields(payload,food_rules,'{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    device:=(existing-ARRAY['legacy_id','created_at'])||payload||'{"apply_fasting":true}'::jsonb;
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,'food_log',entity,base));
  WHEN 'delete_food_log','delete_fasting_session' THEN
    IF payload<>'{}'::jsonb THEN RAISE EXCEPTION 'A delete takes no payload.' USING ERRCODE='22023'; END IF;
    device:=jsonb_build_object('id',entity);
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,base,'delete'));
  WHEN 'start_fast' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"start_time":"timestamp","goal_hours":"number"}',ARRAY['goal_hours']);
    IF EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_user AND end_time IS NULL) THEN
      RETURN '{"status":"rejected","code":"fast_already_active"}'::jsonb; END IF;
    device:=jsonb_build_object('id',entity,'start_time',coalesce(payload->'start_time',p_change->'requested_at'),'goal_hours',payload->'goal_hours');
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,0));
  WHEN 'end_fast' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"end_time":"timestamp"}','{}');
    IF existing->'end_time'<>'null'::jsonb THEN RETURN '{"status":"rejected","code":"fast_not_active"}'::jsonb; END IF;
    IF coalesce((payload->>'end_time')::timestamptz,requested)>requested THEN RETURN '{"status":"rejected","code":"invalid_fast_window"}'::jsonb; END IF;
    device:=jsonb_build_object('id',entity,'start_time',existing->'start_time','goal_hours',existing->'goal_hours',
      'end_time',coalesce(payload->'end_time',p_change->'requested_at'));
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,base));
  WHEN 'update_fasting_session' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"start_time":"timestamp","end_time":"timestamp?","goal_hours":"number"}','{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    device:=jsonb_build_object('id',entity,'start_time',existing->'start_time','end_time',existing->'end_time','goal_hours',existing->'goal_hours')||payload;
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,base));
  WHEN 'save_nutrition_goal' THEN
    PERFORM private.saker_nutrition_fields(payload,goal_rules,'{}');
    IF payload='{}'::jsonb THEN RAISE EXCEPTION 'Nothing to change.' USING ERRCODE='22023'; END IF;
    IF payload->>'mode' NOT IN ('manual','coached','collaborative') OR payload->>'goal_direction' NOT IN ('cut','maintain','gain')
      OR payload->>'goal_pace' NOT IN ('conservative','moderate','aggressive') THEN
      RAISE EXCEPTION 'Invalid goal setting.' USING ERRCODE='22023'; END IF;
    IF payload ? 'timezone' AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=payload->>'timezone') THEN
      RAISE EXCEPTION 'Unknown time zone.' USING ERRCODE='22023'; END IF;
    IF base=0 THEN
      IF NOT payload ? 'targets' THEN RAISE EXCEPTION 'A new goal needs its day targets.' USING ERRCODE='22023'; END IF;
      SELECT p.timezone INTO zone FROM public.user_profiles p WHERE p.id=p_user;
      IF zone IS NULL OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN zone:='UTC'; END IF;
      zone:=coalesce(payload->>'timezone',zone);
      -- A new plan starts on the athlete's local day unless told otherwise.
      plan:=jsonb_build_object('id',entity,'title',NULL,'mode','manual','goal_direction','maintain','goal_pace','moderate',
        'start_date',to_char(requested AT TIME ZONE zone,'YYYY-MM-DD'),'end_date',NULL,'checkin_interval_days',7,'checkin_time_local','09:00:00',
        'timezone',zone,'is_active',true,'same_every_day',jsonb_array_length(payload->'targets')=1,
        'last_applied_tdee_kcal',NULL,'last_tdee_applied_at',NULL,'last_checkin_at',NULL)||(payload-'targets');
    ELSE
      IF existing->>'mode' NOT IN ('manual','coached','collaborative') THEN
        RETURN '{"status":"rejected","code":"builder_goal_managed"}'::jsonb; END IF;
      IF payload ? 'same_every_day' AND NOT payload ? 'targets' AND payload->'same_every_day' IS DISTINCT FROM existing->'same_every_day' THEN
        RAISE EXCEPTION 'Send the day targets when changing same_every_day.' USING ERRCODE='22023'; END IF;
      plan:=(existing-ARRAY['legacy_id','created_at','updated_at','targets'])||(payload-'targets');
    END IF;
    same:=coalesce((plan->>'same_every_day')::boolean,true);
    device:=jsonb_build_object('plan',plan,'targets',CASE WHEN payload ? 'targets'
      THEN private.saker_change_nutrition_targets(entity,existing->'targets',payload->'targets',same,seed,requested)
      ELSE (SELECT coalesce(jsonb_agg(t-ARRAY['legacy_id','created_at','updated_at'] ORDER BY o),'[]') FROM jsonb_array_elements(existing->'targets') WITH ORDINALITY x(t,o)) END);
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,base));
    -- Activating a plan deactivates the other active non-Builder plans and
    -- stops following the Builder plan, in the same reviewed operation.
    IF (plan->>'is_active')::boolean THEN
      FOR r IN SELECT sync_id FROM public.nutrition_goal_plans WHERE user_id=p_user AND sync_id<>entity AND is_active
        AND mode NOT IN ('builder_static','builder_dynamic') ORDER BY sync_id LOOP
        deactivated:=deactivated||jsonb_build_array((private.saker_nutrition_canonical(p_user,'nutrition_goal',r.sync_id)
          -ARRAY['legacy_id','created_at','updated_at','targets'])||'{"is_active":false}'::jsonb);
        effects:=effects||jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,r.sync_id,NULL));
      END LOOP;
      prefs:=private.saker_nutrition_canonical(p_user,'nutrition_preferences',p_user);
      prefs:=coalesce(prefs-ARRAY['created_at','updated_at'],jsonb_build_object('id',p_user,'effective_tdee_kcal',NULL,
        'effective_tdee_week_start',NULL,'effective_tdee_decision',NULL))||'{"follow_builder_plan":false}'::jsonb;
      device:=device||jsonb_build_object('preferences',prefs);
      effects:=effects||jsonb_build_array(private.saker_change_nutrition_effect(p_user,'nutrition_preferences',p_user,NULL));
    END IF;
    device:=device||jsonb_build_object('deactivated',deactivated);
  WHEN 'record_nutrition_checkin' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"plan_id":"uuid","plan_version":"base","week_start":"date","week_end":"date",
      "adherence_pct":"number","calorie_adjustment_kcal":"integer","applied":"boolean","summary":"string","avg_intake_kcal":"number?",
      "prev_tdee_kcal":"number?","new_tdee_kcal":"number?","last_applied_tdee_kcal":"integer?","targets":"array"}',
      ARRAY['plan_id','plan_version','week_start','week_end','adherence_pct','calorie_adjustment_kcal','applied','summary']);
    IF (payload->>'week_end')::date<(payload->>'week_start')::date THEN RAISE EXCEPTION 'The week ends before it starts.' USING ERRCODE='22023'; END IF;
    target:=(payload->>'plan_id')::uuid; target_base:=(payload->>'plan_version')::bigint;
    existing:=private.saker_nutrition_canonical(p_user,'nutrition_goal',target);
    IF existing IS NULL THEN
      IF private.saker_change_nutrition_version(p_user,kind,target)=0 THEN RETURN '{"status":"rejected","code":"entity_not_found"}'::jsonb; END IF;
      RETURN '{"status":"conflict","code":"change_conflict"}'::jsonb;
    END IF;
    IF NOT (existing->>'is_active')::boolean THEN RETURN '{"status":"rejected","code":"nutrition_goal_inactive"}'::jsonb; END IF;
    before:=NULL;
    plan:=(existing-ARRAY['legacy_id','created_at','updated_at','targets'])||jsonb_build_object('last_checkin_at',p_change->'requested_at');
    IF jsonb_typeof(payload->'last_applied_tdee_kcal')='number' THEN
      plan:=plan||jsonb_build_object('last_applied_tdee_kcal',payload->'last_applied_tdee_kcal','last_tdee_applied_at',p_change->'requested_at');
    END IF;
    device:=jsonb_build_object('plan',plan,'targets',CASE WHEN payload ? 'targets'
      THEN private.saker_change_nutrition_targets(target,existing->'targets',payload->'targets',coalesce((plan->>'same_every_day')::boolean,true),seed,requested)
      ELSE (SELECT coalesce(jsonb_agg(t-ARRAY['legacy_id','created_at','updated_at'] ORDER BY o),'[]') FROM jsonb_array_elements(existing->'targets') WITH ORDINALITY x(t,o)) END,
      'checkin',jsonb_build_object('id',entity,'plan_id',target,'avg_intake_kcal',NULL,'prev_tdee_kcal',NULL,'new_tdee_kcal',NULL)
        ||(payload-ARRAY['plan_id','plan_version','last_applied_tdee_kcal','targets']));
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,'nutrition_checkin',entity,0),
      private.saker_change_nutrition_effect(p_user,kind,target,target_base));
  WHEN 'set_nutrition_preferences' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"follow_builder_plan":"boolean"}',ARRAY['follow_builder_plan']);
    prefs:=coalesce(existing-ARRAY['created_at','updated_at'],jsonb_build_object('id',p_user,'effective_tdee_kcal',NULL,
      'effective_tdee_week_start',NULL,'effective_tdee_decision',NULL))||payload;
    device:=jsonb_build_object('preferences',prefs);
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,base));
  END CASE;
  -- created_at is the fixed review time: the released writer uses it as the
  -- decision time for fasting reconciliation.
  op:=jsonb_build_object('operation_id',seed,'entity_type',kind,'entity_id',target,'command',command,'base_version',target_base,
    'payload_version',1,'created_at',p_change->'requested_at','payload',device||jsonb_build_object('expected_effects',effects));
  RETURN private.saker_change_nutrition_result(p_user,result_kind,entity,op,before,after_kind,after_id,private.saker_nutrition_execute(p_user,op));
END; $function$;

REVOKE ALL ON FUNCTION private.saker_nutrition_execute(uuid,jsonb),
  private.saker_nutrition_apply_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_change_derived_uuid_v7(uuid,timestamptz,text),private.saker_change_nutrition_view(jsonb),
  private.saker_change_nutrition_version(uuid,text,uuid),private.saker_change_nutrition_effect(uuid,text,uuid,bigint,text),
  private.saker_change_nutrition_food(uuid,jsonb),private.saker_change_nutrition_targets(uuid,jsonb,jsonb,boolean,uuid,timestamptz),
  private.saker_change_nutrition_result(uuid,text,uuid,jsonb,jsonb,text,uuid,jsonb),private.saker_change_nutrition(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
REVOKE ALL ON FUNCTION public._enforce_food_log_daily_limit(),public._record_food_log_rate_limit_event() FROM PUBLIC,anon,authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
