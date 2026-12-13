-- Forward only: AI changesets can create recipes. `create_recipe` builds the
-- released P9A device operation (the same writer the app's recipe sync uses),
-- so a reviewed recipe lands in public.recipes and public.recipe_ingredients
-- and publishes on the nutrition stream like one saved on a device. Each
-- ingredient resolves exactly as log_food resolves a food: a described food
-- with values per quantity unit, an owned custom food, or a catalog barcode.
-- Replaces 20261107120040's adapter; every existing command is unchanged.
BEGIN;

-- Reviewed state drops legacy bigint keys, which a rolled-back preview
-- consumes from sequences. Recipes carry them on each ingredient too.
CREATE OR REPLACE FUNCTION private.saker_change_nutrition_view(p_data jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE WHEN jsonb_typeof(p_data)<>'object' THEN p_data ELSE (p_data-'legacy_id')
    ||CASE WHEN jsonb_typeof(p_data->'targets')='array' THEN jsonb_build_object('targets',
      (SELECT coalesce(jsonb_agg(t-'legacy_id' ORDER BY o),'[]') FROM jsonb_array_elements(p_data->'targets') WITH ORDINALITY x(t,o))) ELSE '{}'::jsonb END
    ||CASE WHEN jsonb_typeof(p_data->'ingredients')='array' THEN jsonb_build_object('ingredients',
      (SELECT coalesce(jsonb_agg(t-'legacy_id' ORDER BY o),'[]') FROM jsonb_array_elements(p_data->'ingredients') WITH ORDINALITY x(t,o))) ELSE '{}'::jsonb END END;
$function$;

-- Food logs, fasting sessions, nutrition goals, check-ins, preferences and
-- new recipes.
CREATE OR REPLACE FUNCTION private.saker_change_nutrition(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE command text:=p_change->>'command'; entity uuid:=(p_change->>'entity_id')::uuid;
  base bigint:=(p_change->>'expected_version')::bigint; payload jsonb:=p_change->'payload';
  seed uuid:=(p_change->>'operation_id')::uuid; requested timestamptz:=(p_change->>'requested_at')::timestamptz;
  kind text; target uuid:=entity; target_base bigint:=base; result_kind text; after_kind text; after_id uuid:=entity;
  existing jsonb; before jsonb; device jsonb; effects jsonb; op jsonb; food jsonb; plan jsonb; prefs jsonb; deactivated jsonb:='[]';
  active public.fasting_sessions%ROWTYPE; zone text; same boolean; r record;
  ingredient jsonb; ingredients jsonb:='[]'; position integer;
  food_rules jsonb:='{"food_name":"string","brand":"string?","serving_description":"string?","serving_size_g":"number?",
    "calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","fiber_g":"number?","sugar_g":"number?",
    "added_sugar_g":"number?","sodium_g":"number?","potassium_g":"number?","calcium_g":"number?","iron_g":"number?",
    "cholesterol_g":"number?","fat_saturated_g":"number?","caffeine_g":"number?","logged_at":"timestamp","quantity":"number","quantity_unit":"string"}';
  goal_rules jsonb:='{"title":"string?","mode":"string","goal_direction":"string","goal_pace":"string","start_date":"date","end_date":"date?",
    "checkin_interval_days":"positive","checkin_time_local":"time","timezone":"string","is_active":"boolean","same_every_day":"boolean","targets":"array"}';
  recipe_rules jsonb:='{"name":"string","servings":"number","description":"string?","instructions":"string?","prep_time_minutes":"integer?",
    "cook_time_minutes":"integer?","ingredients":"array"}';
  ingredient_rules jsonb:='{"food_name":"string","brand":"string?","serving_size_g":"number?","calories":"number","protein_g":"number",
    "carbs_g":"number","fat_g":"number","quantity":"number","quantity_unit":"string","custom_food_id":"uuid","barcode":"string"}';
BEGIN
  IF NOT private.saker_write_authorized(p_user) THEN RAISE EXCEPTION 'Nutrition change caller mismatch.' USING ERRCODE='42501'; END IF;
  IF command IN ('log_food','start_fast','record_nutrition_checkin','create_recipe') AND base<>0 THEN
    RAISE EXCEPTION 'A new record has expected_version 0.' USING ERRCODE='22023'; END IF;
  kind:=CASE WHEN command IN ('log_food','update_food_log','delete_food_log') THEN 'food_log'
    WHEN command IN ('start_fast','end_fast','update_fasting_session','delete_fasting_session') THEN 'fasting_session'
    WHEN command IN ('save_nutrition_goal','record_nutrition_checkin') THEN 'nutrition_goal'
    WHEN command='set_nutrition_preferences' THEN 'nutrition_preferences'
    WHEN command='create_recipe' THEN 'recipe' END;
  IF kind IS NULL THEN RAISE EXCEPTION 'Unsupported nutrition change.' USING ERRCODE='22023'; END IF;
  IF command='set_nutrition_preferences' AND entity IS DISTINCT FROM p_user THEN
    RAISE EXCEPTION 'Nutrition preferences use the athlete account id.' USING ERRCODE='22023'; END IF;
  result_kind:=CASE command WHEN 'record_nutrition_checkin' THEN 'nutrition_checkin' ELSE kind END;
  after_kind:=result_kind;
  -- Edits need the current record; a goal or preferences at version 0 is new.
  IF command NOT IN ('log_food','start_fast','record_nutrition_checkin','create_recipe')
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
  WHEN 'create_recipe' THEN
    PERFORM private.saker_nutrition_fields(payload,recipe_rules,ARRAY['name','servings','ingredients']);
    IF length(btrim(payload->>'name')) NOT BETWEEN 1 AND 200 OR (payload->>'servings')::numeric NOT BETWEEN 0.01 AND 1000
      OR coalesce(length(payload->>'description'),0)>2000 OR coalesce(length(payload->>'instructions'),0)>20000
      OR coalesce((payload->>'prep_time_minutes')::integer,0) NOT BETWEEN 0 AND 10080
      OR coalesce((payload->>'cook_time_minutes')::integer,0) NOT BETWEEN 0 AND 10080
      OR jsonb_array_length(payload->'ingredients') NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'Invalid recipe.' USING ERRCODE='22023'; END IF;
    -- Each ingredient is a described food with values per quantity unit, an
    -- owned custom food or a catalog barcode, resolved as log_food resolves
    -- them. Child identities derive from the fixed operation, so the apply
    -- rebuilds exactly the ingredients the athlete reviewed.
    FOR ingredient,position IN SELECT value,ordinality-1 FROM jsonb_array_elements(payload->'ingredients') WITH ORDINALITY LOOP
      PERFORM private.saker_nutrition_fields(ingredient,ingredient_rules,'{}');
      IF ingredient ? 'food_name' AND (length(btrim(ingredient->>'food_name')) NOT BETWEEN 1 AND 200
        OR (ingredient->>'calories')::numeric NOT BETWEEN 0 AND 10000
        OR greatest((ingredient->>'protein_g')::numeric,(ingredient->>'carbs_g')::numeric,(ingredient->>'fat_g')::numeric)>1000
        OR least((ingredient->>'protein_g')::numeric,(ingredient->>'carbs_g')::numeric,(ingredient->>'fat_g')::numeric)<0
        OR coalesce(length(ingredient->>'brand'),0)>100 OR coalesce((ingredient->>'serving_size_g')::numeric,1) NOT BETWEEN 0.001 AND 5000) THEN
        RAISE EXCEPTION 'Invalid recipe ingredient.' USING ERRCODE='22023'; END IF;
      IF (ingredient ? 'quantity' AND (ingredient->>'quantity')::numeric NOT BETWEEN 0.001 AND 100000)
        OR length(coalesce(ingredient->>'quantity_unit','serving')) NOT BETWEEN 1 AND 32 THEN
        RAISE EXCEPTION 'Invalid recipe ingredient amount.' USING ERRCODE='22023'; END IF;
      food:=private.saker_change_nutrition_food(p_user,ingredient);
      IF food ? 'status' THEN RETURN food; END IF;
      ingredients:=ingredients||jsonb_build_array(jsonb_build_object(
        'id',private.saker_change_derived_uuid_v7(seed,requested,'recipe_ingredient:'||position),'recipe_id',entity,
        'food_name',btrim(food->>'food_name'),'calories',coalesce(food->'calories','0'),'protein_g',coalesce(food->'protein_g','0'),
        'carbs_g',coalesce(food->'carbs_g','0'),'fat_g',coalesce(food->'fat_g','0'),'barcode',food->'barcode','brand',food->'brand',
        'serving_size_g',food->'serving_size_g','quantity',food->'quantity','quantity_unit',food->'quantity_unit',
        'nutriscore_grade',food->'nutriscore_grade','nova_group',food->'nova_group','sort_order',position));
    END LOOP;
    device:=jsonb_build_object('recipe',jsonb_build_object('id',entity,'name',btrim(payload->>'name'),'description',payload->'description',
      'instructions',payload->'instructions','prep_time_minutes',payload->'prep_time_minutes','cook_time_minutes',payload->'cook_time_minutes',
      'servings',payload->'servings','ingredients',ingredients));
    effects:=jsonb_build_array(private.saker_change_nutrition_effect(p_user,kind,entity,0));
  END CASE;
  -- created_at is the fixed review time: the released writer uses it as the
  -- decision time for fasting reconciliation.
  op:=jsonb_build_object('operation_id',seed,'entity_type',kind,'entity_id',target,'command',command,'base_version',target_base,
    'payload_version',1,'created_at',p_change->'requested_at','payload',device||jsonb_build_object('expected_effects',effects));
  RETURN private.saker_change_nutrition_result(p_user,result_kind,entity,op,before,after_kind,after_id,private.saker_nutrition_execute(p_user,op));
END; $function$;

REVOKE ALL ON FUNCTION private.saker_change_nutrition_view(jsonb),private.saker_change_nutrition(uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
NOTIFY pgrst,'reload schema';
COMMIT;
