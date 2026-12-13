-- LF-P9A: atomic nutrition commands on the accepted receipt/cursor engine.
-- Forward-only. Deployment to production/staging remains separately gated.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $preflight$ BEGIN
  IF public.saker_sync_contract_version() <> 2 THEN
    RAISE EXCEPTION 'P9A requires the accepted P8 contract.';
  END IF;
END; $preflight$;

ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check, ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workout','nutrition'));

ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check, ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workout','nutrition'));

ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check, ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workout','nutrition'));

ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check, ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')));

ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check, ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')));

ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check, ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')));

ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check, ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')));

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
  IF p_domain NOT IN ('weight', 'water', 'workout', 'nutrition') THEN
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

-- Stable UUIDs coexist with legacy keys. Singleton/natural-key roots use an
-- owner-namespaced UUID so two offline replicas address the same future row.
CREATE FUNCTION private.saker_nutrition_natural_id(p_user uuid, p_type text, p_key text)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path='' AS $function$
  SELECT extensions.uuid_generate_v5(p_user, 'saker:nutrition:' || p_type || ':' || p_key);
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_natural_id(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.food_logs ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.food_logs ADD CONSTRAINT food_logs_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.recipes ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.recipes ADD CONSTRAINT recipes_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.recipe_ingredients ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.recipe_ingredients ADD CONSTRAINT recipe_ingredients_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.custom_foods ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.custom_foods ADD CONSTRAINT custom_foods_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.library_favorites ADD COLUMN sync_id uuid;

ALTER TABLE public.nutrition_goal_plans ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.nutrition_goal_plans ADD CONSTRAINT nutrition_goal_plans_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.nutrition_goal_targets ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.nutrition_goal_targets ADD CONSTRAINT nutrition_goal_targets_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.nutrition_checkins ADD COLUMN sync_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.nutrition_checkins ADD CONSTRAINT nutrition_checkins_sync_id_key UNIQUE(sync_id);

ALTER TABLE public.tdee_excluded_days ADD COLUMN sync_id uuid;

UPDATE public.library_favorites f SET sync_id=private.saker_nutrition_natural_id(f.user_id,'library_favorite',
  f.item_type || ':' || CASE WHEN f.item_type='recipe' THEN (SELECT r.sync_id::text FROM public.recipes r WHERE r.id=f.recipe_id AND r.user_id=f.user_id)
  ELSE (SELECT c.sync_id::text FROM public.custom_foods c WHERE c.id=f.custom_food_id AND c.user_id=f.user_id) END);
-- The table is exclusively locked by this transaction's ADD COLUMN. Suppress
-- only its timestamp-maintenance trigger while assigning identities, then
-- restore it before installing capture. Existing user data remains unchanged.
ALTER TABLE public.tdee_excluded_days DISABLE TRIGGER set_tdee_excluded_days_updated_at;
UPDATE public.tdee_excluded_days SET sync_id=private.saker_nutrition_natural_id(user_id,'tdee_day_decision',excluded_date::text);
ALTER TABLE public.tdee_excluded_days ENABLE TRIGGER set_tdee_excluded_days_updated_at;
ALTER TABLE public.library_favorites ALTER COLUMN sync_id SET NOT NULL, ADD CONSTRAINT library_favorites_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.tdee_excluded_days ALTER COLUMN sync_id SET NOT NULL, ADD CONSTRAINT tdee_excluded_days_sync_id_key UNIQUE(sync_id);
ALTER TABLE public.food_logs
  ADD COLUMN serving_description text,
  ADD COLUMN serving_basis text NOT NULL DEFAULT 'per_100g',
  ADD COLUMN nutrition_per_100g jsonb,
  ADD COLUMN serving_nutrition jsonb,
  ADD COLUMN image_front_small_url text,
  ADD COLUMN is_verified boolean;
COMMENT ON COLUMN public.food_logs.nutrition_per_100g IS 'Complete private serving snapshot retained by the local-first sync writer.';
CREATE TABLE private.nutrition_sync_write_context (
  transaction_id xid8 PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  touched jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(touched)='array')
);
ALTER TABLE private.nutrition_sync_write_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.nutrition_sync_write_context FROM PUBLIC,anon,authenticated,service_role;
COMMENT ON TABLE private.nutrition_sync_write_context IS 'Internal atomic nutrition capture context; must be empty at transaction completion.';

CREATE FUNCTION private.saker_nutrition_rules(p_type text) RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
 SELECT CASE p_type
 WHEN 'food_log' THEN '{"id":"uuid","legacy_id":"positive","custom_food_id":"uuid?","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string?","brand":"string?","serving_size_g":"number?","quantity":"number","quantity_unit":"string","nutriscore_grade":"string?","nova_group":"integer?","log_source":"string","logged_at":"timestamp","fiber_g":"number?","sugar_g":"number?","added_sugar_g":"number?","iron_g":"number?","vitamin_d_g":"number?","calcium_g":"number?","magnesium_g":"number?","potassium_g":"number?","vitamin_b12_g":"number?","created_at":"timestamp","caffeine_g":"number?","vitamin_a_g":"number?","b1_thiamine_g":"number?","b2_riboflavin_g":"number?","b3_niacin_g":"number?","b5_pantothenic_acid_g":"number?","b6_pyridoxine_g":"number?","b7_biotin_g":"number?","b9_folate_g":"number?","vitamin_c_g":"number?","vitamin_e_g":"number?","vitamin_k_g":"number?","chloride_g":"number?","cholesterol_g":"number?","choline_g":"number?","chromium_g":"number?","copper_g":"number?","fat_unsaturated_g":"number?","fat_monounsaturated_g":"number?","fat_polyunsaturated_g":"number?","fat_saturated_g":"number?","fat_trans_monoenoic_g":"number?","iodine_g":"number?","manganese_g":"number?","molybdenum_g":"number?","phosphorus_g":"number?","selenium_g":"number?","sodium_g":"number?","water_g":"number?","zinc_g":"number?","icon_category":"integer?","serving_description":"string?","serving_basis":"string","nutrition_per_100g":"object?","serving_nutrition":"object?","image_front_small_url":"string?","is_verified":"boolean?"}'::jsonb
 WHEN 'fasting_session' THEN '{"id":"uuid","legacy_id":"uuid","start_time":"timestamp","end_time":"timestamp?","goal_hours":"number","ended_reason":"string?","ended_by_food_log_id":"uuid?","created_at":"timestamp","updated_at":"timestamp"}'::jsonb
 WHEN 'recipe' THEN '{"id":"uuid","legacy_id":"positive","name":"string","description":"string?","instructions":"string?","prep_time_minutes":"integer?","cook_time_minutes":"integer?","servings":"number","created_at":"timestamp","updated_at":"timestamp","ingredients":"array"}'::jsonb
 WHEN 'recipe_ingredient' THEN '{"id":"uuid","legacy_id":"positive","recipe_id":"uuid","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string?","brand":"string?","serving_size_g":"number?","quantity":"number","quantity_unit":"string","nutriscore_grade":"string?","nova_group":"integer?","sort_order":"integer"}'::jsonb
 WHEN 'custom_food' THEN '{"id":"uuid","legacy_id":"positive","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","barcode":"string?","brand":"string?","serving_size_g":"number?","nutriscore_grade":"string?","nova_group":"integer?","created_at":"timestamp","serving_description":"string?","fiber_g":"number?","sugar_g":"number?","added_sugar_g":"number?","iron_g":"number?","vitamin_d_g":"number?","calcium_g":"number?","magnesium_g":"number?","potassium_g":"number?","vitamin_b12_g":"number?","fat_saturated_g":"number?","fat_trans_monoenoic_g":"number?","cholesterol_g":"number?","sodium_g":"number?"}'::jsonb
 WHEN 'library_favorite' THEN '{"id":"uuid","legacy_id":"positive","item_type":"string","recipe_id":"uuid?","custom_food_id":"uuid?","created_at":"timestamp"}'::jsonb
 WHEN 'nutrition_goal' THEN '{"id":"uuid","legacy_id":"positive","mode":"string","goal_direction":"string","goal_pace":"string","checkin_time_local":"time","timezone":"string","is_active":"boolean","last_applied_tdee_kcal":"integer?","last_tdee_applied_at":"timestamp?","last_checkin_at":"timestamp?","created_at":"timestamp","updated_at":"timestamp","start_date":"date?","checkin_interval_days":"integer?","same_every_day":"boolean?","title":"string?","end_date":"date?","targets":"array"}'::jsonb
 WHEN 'nutrition_target' THEN '{"id":"uuid","legacy_id":"positive","plan_id":"uuid","day_index":"integer","calorie_target":"integer?","protein_g":"number?","carbs_g":"number?","fat_g":"number?","created_at":"timestamp","updated_at":"timestamp","tdee_offset_kcal":"integer?","protein_multiplier_bw":"number?","carb_percentage":"number?"}'::jsonb
 WHEN 'nutrition_checkin' THEN '{"id":"uuid","legacy_id":"positive","plan_id":"uuid","week_start":"date","week_end":"date","adherence_pct":"number","avg_intake_kcal":"number?","prev_tdee_kcal":"number?","new_tdee_kcal":"number?","calorie_adjustment_kcal":"integer","applied":"boolean","summary":"string","created_at":"timestamp"}'::jsonb
 WHEN 'nutrition_preferences' THEN '{"id":"uuid","follow_builder_plan":"boolean","created_at":"timestamp","updated_at":"timestamp","effective_tdee_kcal":"number?","effective_tdee_week_start":"date?","effective_tdee_decision":"string?"}'::jsonb
 WHEN 'tdee_day_decision' THEN '{"id":"uuid","legacy_id":"positive","excluded_date":"date","reason":"string?","created_at":"timestamp","updated_at":"timestamp","decision":"string"}'::jsonb
 END;
$function$;

CREATE FUNCTION private.saker_nutrition_fields(p_value jsonb, p_rules jsonb, p_required text[])
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE item record; rule text; scalar text; n numeric;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) <> 'object' OR NOT p_value ?& p_required THEN
    RAISE EXCEPTION 'Nutrition payload fields are incomplete.' USING ERRCODE = '22023';
  END IF;
  FOR item IN SELECT key, value FROM jsonb_each(p_value) LOOP
    rule := p_rules->>item.key;
    IF rule IS NULL THEN RAISE EXCEPTION 'Unsupported nutrition field.' USING ERRCODE = '22023'; END IF;
    IF right(rule,1) = '?' THEN
      IF item.value = 'null'::jsonb THEN CONTINUE; END IF;
      rule := left(rule,length(rule)-1);
    END IF;
    scalar := item.value #>> '{}';
    IF rule IN ('string','object','array','boolean','number') THEN
      IF jsonb_typeof(item.value) <> rule THEN RAISE EXCEPTION 'Invalid nutrition field type.' USING ERRCODE = '22023'; END IF;
    ELSIF rule='null' THEN
      IF item.value <> 'null'::jsonb THEN RAISE EXCEPTION 'Expected null.' USING ERRCODE='22023'; END IF;
    ELSIF rule='time' THEN
      IF jsonb_typeof(item.value)<>'string' OR (scalar !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:[.][0-9]{1,6})?$' AND scalar<>'24:00:00') THEN RAISE EXCEPTION 'Invalid nutrition time.' USING ERRCODE='22023'; END IF;
    ELSIF rule IN ('integer','positive','nonnegative','base') THEN
      IF jsonb_typeof(item.value) <> 'number' THEN RAISE EXCEPTION 'Expected nutrition integer.' USING ERRCODE = '22023'; END IF;
      n := scalar::numeric;
      IF n <> trunc(n) OR abs(n) > 9007199254740991
        OR (rule='base' AND (n<0 OR n>=9007199254740991)) OR (rule = 'positive' AND n <= 0) OR (rule = 'nonnegative' AND n < 0) THEN RAISE EXCEPTION 'Invalid nutrition integer.' USING ERRCODE = '22023'; END IF;
    ELSIF rule = 'uuid' THEN
      IF jsonb_typeof(item.value) <> 'string' OR scalar !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Invalid nutrition UUID.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'timestamp' THEN
      IF jsonb_typeof(item.value) <> 'string' OR NOT coalesce(private.saker_sync_is_offset_timestamp(scalar),false) THEN
        RAISE EXCEPTION 'Invalid nutrition timestamp.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'date' THEN
      IF jsonb_typeof(item.value) <> 'string' OR scalar !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        OR NOT coalesce(private.saker_sync_is_offset_timestamp(scalar || 'T00:00:00Z'),false) THEN
        RAISE EXCEPTION 'Invalid nutrition local date.' USING ERRCODE = '22023';
      END IF;
    ELSIF rule = 'strings' THEN
      IF jsonb_typeof(item.value) <> 'array' THEN RAISE EXCEPTION 'Expected nutrition string array.' USING ERRCODE = '22023'; END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(item.value) v WHERE jsonb_typeof(v) <> 'string') THEN
        RAISE EXCEPTION 'Invalid nutrition string array.' USING ERRCODE = '22023';
      END IF;
    ELSE RAISE EXCEPTION 'Unknown internal field rule.' USING ERRCODE = '55000';
    END IF;
  END LOOP;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_canonical(p_user uuid,p_type text,p_id uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE result jsonb; BEGIN

IF p_type='food_log' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'custom_food_id',(SELECT p.sync_id FROM public.custom_foods p WHERE p.id=r.custom_food_id AND p.user_id=r.user_id),'food_name',r.food_name,'calories',r.calories,'protein_g',r.protein_g,'carbs_g',r.carbs_g,'fat_g',r.fat_g,'barcode',r.barcode,'brand',r.brand,'serving_size_g',r.serving_size_g,'quantity',r.quantity,'quantity_unit',r.quantity_unit,'nutriscore_grade',r.nutriscore_grade,'nova_group',r.nova_group,'log_source',r.log_source,'logged_at',r.logged_at,'fiber_g',r.fiber_g,'sugar_g',r.sugar_g,'added_sugar_g',r.added_sugar_g,'iron_g',r.iron_g,'vitamin_d_g',r.vitamin_d_g,'calcium_g',r.calcium_g,'magnesium_g',r.magnesium_g,'potassium_g',r.potassium_g,'vitamin_b12_g',r.vitamin_b12_g,'created_at',r.created_at,'caffeine_g',r.caffeine_g,'vitamin_a_g',r.vitamin_a_g,'b1_thiamine_g',r.b1_thiamine_g,'b2_riboflavin_g',r.b2_riboflavin_g,'b3_niacin_g',r.b3_niacin_g,'b5_pantothenic_acid_g',r.b5_pantothenic_acid_g,'b6_pyridoxine_g',r.b6_pyridoxine_g,'b7_biotin_g',r.b7_biotin_g,'b9_folate_g',r.b9_folate_g,'vitamin_c_g',r.vitamin_c_g,'vitamin_e_g',r.vitamin_e_g,'vitamin_k_g',r.vitamin_k_g,'chloride_g',r.chloride_g) || jsonb_build_object('cholesterol_g',r.cholesterol_g,'choline_g',r.choline_g,'chromium_g',r.chromium_g,'copper_g',r.copper_g,'fat_unsaturated_g',r.fat_unsaturated_g,'fat_monounsaturated_g',r.fat_monounsaturated_g,'fat_polyunsaturated_g',r.fat_polyunsaturated_g,'fat_saturated_g',r.fat_saturated_g,'fat_trans_monoenoic_g',r.fat_trans_monoenoic_g,'iodine_g',r.iodine_g,'manganese_g',r.manganese_g,'molybdenum_g',r.molybdenum_g,'phosphorus_g',r.phosphorus_g,'selenium_g',r.selenium_g,'sodium_g',r.sodium_g,'water_g',r.water_g,'zinc_g',r.zinc_g,'icon_category',r.icon_category,'serving_description',r.serving_description,'serving_basis',r.serving_basis,'nutrition_per_100g',r.nutrition_per_100g,'serving_nutrition',r.serving_nutrition,'image_front_small_url',r.image_front_small_url,'is_verified',r.is_verified)) INTO result FROM public.food_logs r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='fasting_session' THEN
 SELECT (jsonb_build_object('id',r.id,'legacy_id',r.id,'start_time',r.start_time,'end_time',r.end_time,'goal_hours',r.goal_hours,'ended_reason',r.ended_reason,'ended_by_food_log_id',(SELECT p.sync_id FROM public.food_logs p WHERE p.id=r.ended_by_food_log_id AND p.user_id=r.user_id),'created_at',r.created_at,'updated_at',r.updated_at)) INTO result FROM public.fasting_sessions r WHERE r.user_id=p_user AND r.id=p_id;

ELSIF p_type='recipe' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'name',r.name,'description',r.description,'instructions',r.instructions,'prep_time_minutes',r.prep_time_minutes,'cook_time_minutes',r.cook_time_minutes,'servings',r.servings,'created_at',r.created_at,'updated_at',r.updated_at,'ingredients',coalesce((SELECT jsonb_agg((jsonb_build_object('id',c.sync_id,'legacy_id',c.id,'recipe_id',(SELECT p.sync_id FROM public.recipes p WHERE p.id=c.recipe_id AND p.user_id=p_user),'food_name',c.food_name,'calories',c.calories,'protein_g',c.protein_g,'carbs_g',c.carbs_g,'fat_g',c.fat_g,'barcode',c.barcode,'brand',c.brand,'serving_size_g',c.serving_size_g,'quantity',c.quantity,'quantity_unit',c.quantity_unit,'nutriscore_grade',c.nutriscore_grade,'nova_group',c.nova_group,'sort_order',c.sort_order)) ORDER BY c.sort_order,c.id) FROM public.recipe_ingredients c WHERE c.recipe_id=r.id),'[]'::jsonb))) INTO result FROM public.recipes r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='custom_food' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'food_name',r.food_name,'calories',r.calories,'protein_g',r.protein_g,'carbs_g',r.carbs_g,'fat_g',r.fat_g,'barcode',r.barcode,'brand',r.brand,'serving_size_g',r.serving_size_g,'nutriscore_grade',r.nutriscore_grade,'nova_group',r.nova_group,'created_at',r.created_at,'serving_description',r.serving_description,'fiber_g',r.fiber_g,'sugar_g',r.sugar_g,'added_sugar_g',r.added_sugar_g,'iron_g',r.iron_g,'vitamin_d_g',r.vitamin_d_g,'calcium_g',r.calcium_g,'magnesium_g',r.magnesium_g,'potassium_g',r.potassium_g,'vitamin_b12_g',r.vitamin_b12_g,'fat_saturated_g',r.fat_saturated_g,'fat_trans_monoenoic_g',r.fat_trans_monoenoic_g,'cholesterol_g',r.cholesterol_g,'sodium_g',r.sodium_g)) INTO result FROM public.custom_foods r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='library_favorite' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'item_type',r.item_type,'recipe_id',(SELECT p.sync_id FROM public.recipes p WHERE p.id=r.recipe_id AND p.user_id=r.user_id),'custom_food_id',(SELECT p.sync_id FROM public.custom_foods p WHERE p.id=r.custom_food_id AND p.user_id=r.user_id),'created_at',r.created_at)) INTO result FROM public.library_favorites r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='nutrition_goal' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'mode',r.mode,'goal_direction',r.goal_direction,'goal_pace',r.goal_pace,'checkin_time_local',r.checkin_time_local,'timezone',r.timezone,'is_active',r.is_active,'last_applied_tdee_kcal',r.last_applied_tdee_kcal,'last_tdee_applied_at',r.last_tdee_applied_at,'last_checkin_at',r.last_checkin_at,'created_at',r.created_at,'updated_at',r.updated_at,'start_date',r.start_date,'checkin_interval_days',r.checkin_interval_days,'same_every_day',r.same_every_day,'title',r.title,'end_date',r.end_date,'targets',coalesce((SELECT jsonb_agg((jsonb_build_object('id',c.sync_id,'legacy_id',c.id,'plan_id',(SELECT p.sync_id FROM public.nutrition_goal_plans p WHERE p.id=c.plan_id AND p.user_id=c.user_id),'day_index',c.day_index,'calorie_target',c.calorie_target,'protein_g',c.protein_g,'carbs_g',c.carbs_g,'fat_g',c.fat_g,'created_at',c.created_at,'updated_at',c.updated_at,'tdee_offset_kcal',c.tdee_offset_kcal,'protein_multiplier_bw',c.protein_multiplier_bw,'carb_percentage',c.carb_percentage)) ORDER BY c.day_index,c.id) FROM public.nutrition_goal_targets c WHERE c.plan_id=r.id AND c.user_id=p_user),'[]'::jsonb))) INTO result FROM public.nutrition_goal_plans r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='nutrition_checkin' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'plan_id',(SELECT p.sync_id FROM public.nutrition_goal_plans p WHERE p.id=r.plan_id AND p.user_id=r.user_id),'week_start',r.week_start,'week_end',r.week_end,'adherence_pct',r.adherence_pct,'avg_intake_kcal',r.avg_intake_kcal,'prev_tdee_kcal',r.prev_tdee_kcal,'new_tdee_kcal',r.new_tdee_kcal,'calorie_adjustment_kcal',r.calorie_adjustment_kcal,'applied',r.applied,'summary',r.summary,'created_at',r.created_at)) INTO result FROM public.nutrition_checkins r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSIF p_type='nutrition_preferences' THEN
 SELECT (jsonb_build_object('id',r.user_id,'follow_builder_plan',r.follow_builder_plan,'created_at',r.created_at,'updated_at',r.updated_at,'effective_tdee_kcal',r.effective_tdee_kcal,'effective_tdee_week_start',r.effective_tdee_week_start,'effective_tdee_decision',r.effective_tdee_decision)) INTO result FROM public.nutrition_goal_preferences r WHERE r.user_id=p_user AND r.user_id=p_id;

ELSIF p_type='tdee_day_decision' THEN
 SELECT (jsonb_build_object('id',r.sync_id,'legacy_id',r.id,'excluded_date',r.excluded_date,'reason',r.reason,'created_at',r.created_at,'updated_at',r.updated_at,'decision',r.decision)) INTO result FROM public.tdee_excluded_days r WHERE r.user_id=p_user AND r.sync_id=p_id;

ELSE RAISE EXCEPTION 'Unsupported nutrition type.' USING ERRCODE='22023'; END IF; RETURN result; END;
$function$;

REVOKE ALL ON FUNCTION private.saker_nutrition_rules(text), private.saker_nutrition_fields(jsonb,jsonb,text[]), private.saker_nutrition_canonical(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.saker_nutrition_validate_canonical(p_type text,p_id uuid,p_data jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE rules jsonb; child jsonb; children_key text; child_type text; parent_key text;
  ids text[]:=ARRAY[p_id::text]; legacy_ids text[]:='{}'; days text[]:='{}'; field text;
BEGIN
  rules:=private.saker_nutrition_rules(p_type);
  IF rules IS NULL OR p_data->>'id' IS DISTINCT FROM p_id::text THEN
    RAISE EXCEPTION 'Invalid canonical nutrition identity.' USING ERRCODE='22023';
  END IF;
  PERFORM private.saker_nutrition_fields(p_data,rules,ARRAY(SELECT jsonb_object_keys(rules)));
  IF EXISTS (
    WITH RECURSIVE nodes(value,depth) AS (
      SELECT p_data,1 UNION ALL
      SELECT child.value,nodes.depth+1 FROM nodes CROSS JOIN LATERAL (
        SELECT value FROM jsonb_each(CASE WHEN jsonb_typeof(nodes.value)='object' THEN nodes.value ELSE '{}'::jsonb END)
        UNION ALL SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(nodes.value)='array' THEN nodes.value ELSE '[]'::jsonb END)
      ) child WHERE nodes.depth<65
    ) SELECT 1 FROM nodes WHERE depth>64 OR CASE WHEN jsonb_typeof(value)='number'
      THEN abs((value#>>'{}')::numeric)>1.7976931348623157e308::numeric ELSE false END
  ) THEN RAISE EXCEPTION 'Nutrition evidence exceeds portable JSON limits.' USING ERRCODE='22023'; END IF;
  IF p_type IN ('recipe','nutrition_goal') THEN
    children_key:=CASE p_type WHEN 'recipe' THEN 'ingredients' ELSE 'targets' END;
    child_type:=CASE p_type WHEN 'recipe' THEN 'recipe_ingredient' ELSE 'nutrition_target' END;
    parent_key:=CASE p_type WHEN 'recipe' THEN 'recipe_id' ELSE 'plan_id' END;
    rules:=private.saker_nutrition_rules(child_type);
    FOR child IN SELECT value FROM jsonb_array_elements(p_data->children_key) LOOP
      PERFORM private.saker_nutrition_fields(child,rules,ARRAY(SELECT jsonb_object_keys(rules)));
      IF child->>parent_key IS DISTINCT FROM p_id::text OR child->>'id'=ANY(ids)
        OR child->>'legacy_id'=ANY(legacy_ids) OR (child_type='nutrition_target' AND child->>'day_index'=ANY(days)) THEN
        RAISE EXCEPTION 'Invalid nutrition child identity.' USING ERRCODE='22023';
      END IF;
      ids:=array_append(ids,child->>'id'); legacy_ids:=array_append(legacy_ids,child->>'legacy_id');
      days:=array_append(days,child->>'day_index');
    END LOOP;
  ELSIF p_type='food_log' THEN
    rules:='{"calories":"number?","protein_g":"number?","carbs_g":"number?","fat_g":"number?","fiber_g":"number?","sugar_g":"number?","added_sugar_g":"number?","iron_g":"number?","vitamin_d_g":"number?","calcium_g":"number?","magnesium_g":"number?","potassium_g":"number?","vitamin_b12_g":"number?"}'::jsonb;
    FOREACH field IN ARRAY ARRAY['nutrition_per_100g','serving_nutrition'] LOOP
      IF p_data->field<>'null'::jsonb THEN PERFORM private.saker_nutrition_fields(p_data->field,rules,'{}'); END IF;
    END LOOP;
  END IF;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_capture(p_user uuid,p_type text,p_id uuid,p_force boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE head private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint;
BEGIN
  -- Auth deletion owns removal of every stream. Cascades must not recreate it.
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user) THEN RETURN NULL; END IF;
  UPDATE private.nutrition_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN NULL; END IF;
  INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,'nutrition') ON CONFLICT(user_id,domain) DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain='nutrition' FOR UPDATE;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='nutrition' AND entity_id=p_id;
  IF FOUND AND head.entity_type<>p_type THEN RAISE EXCEPTION 'Nutrition UUID already assigned.' USING ERRCODE='23505'; END IF;
  data:=private.saker_nutrition_canonical(p_user,p_type,p_id);
  IF data IS NULL AND (head.entity_id IS NULL OR head.change_type='delete') THEN RETURN NULL; END IF;
  IF NOT p_force AND data IS NOT NULL AND head.change_type='upsert' AND head.record->'data'=data THEN RETURN NULL; END IF;
  next_version:=coalesce(head.server_version,0)+1;
  IF data IS NOT NULL THEN
    PERFORM private.saker_nutrition_validate_canonical(p_type,p_id,data);
    canonical:=jsonb_build_object('sync_id',p_id,'server_version',next_version,'payload_version',1,'entity_type',p_type,'data',data);
    IF octet_length(canonical::text)+512>786432 THEN
      RAISE EXCEPTION 'Nutrition aggregate exceeds the sync response limit.' USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN private.saker_sync_record_change(p_user,'nutrition',p_type,p_id,next_version,
    CASE WHEN data IS NULL THEN 'delete' ELSE 'upsert' END,canonical,clock_timestamp(),head.entity_id IS NULL);
END;
$function$;

-- Keep owner/identity immutable and require every relationship to stay owned.
-- Existing RLS/grants and public domain triggers remain in force.
CREATE FUNCTION private.saker_nutrition_prepare_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE n jsonb:=to_jsonb(NEW); o jsonb; owner_id uuid; parent_key text;
  parent_sync uuid; natural_id uuid;
BEGIN
  IF TG_TABLE_NAME='recipe_ingredients' THEN
    SELECT user_id INTO owner_id FROM public.recipes WHERE id=(n->>'recipe_id')::bigint;
  ELSE owner_id:=(n->>'user_id')::uuid; END IF;
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Nutrition owner is required.' USING ERRCODE='42501'; END IF;
  parent_key:=CASE TG_TABLE_NAME WHEN 'recipe_ingredients' THEN 'recipe_id'
    WHEN 'nutrition_goal_targets' THEN 'plan_id' WHEN 'nutrition_checkins' THEN 'plan_id' END;
  IF TG_OP='UPDATE' THEN
    o:=to_jsonb(OLD);
    IF n->'id' IS DISTINCT FROM o->'id' OR n->'user_id' IS DISTINCT FROM o->'user_id'
      OR n->'sync_id' IS DISTINCT FROM o->'sync_id'
      OR (parent_key IS NOT NULL AND n->parent_key IS DISTINCT FROM o->parent_key) THEN
      RAISE EXCEPTION 'Nutrition ownership, identity and parent are immutable.' USING ERRCODE='42501';
    END IF;
  END IF;
  IF TG_TABLE_NAME IN ('nutrition_goal_targets','nutrition_checkins') AND NOT EXISTS(
    SELECT 1 FROM public.nutrition_goal_plans WHERE id=(n->>'plan_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Nutrition plan is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='food_logs' AND n->>'custom_food_id' IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.custom_foods WHERE id=(n->>'custom_food_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Custom food is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='fasting_sessions' AND n->>'ended_by_food_log_id' IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM public.food_logs WHERE id=(n->>'ended_by_food_log_id')::bigint AND user_id=owner_id) THEN
    RAISE EXCEPTION 'Fasting meal is not owned.' USING ERRCODE='42501';
  END IF;
  IF TG_TABLE_NAME='library_favorites' THEN
    IF n->>'item_type'='recipe' AND n->>'custom_food_id' IS NULL THEN
      SELECT sync_id INTO parent_sync FROM public.recipes WHERE id=(n->>'recipe_id')::bigint AND user_id=owner_id;
    ELSIF n->>'item_type'='custom_food' AND n->>'recipe_id' IS NULL THEN
      SELECT sync_id INTO parent_sync FROM public.custom_foods WHERE id=(n->>'custom_food_id')::bigint AND user_id=owner_id;
    END IF;
    IF parent_sync IS NULL THEN RAISE EXCEPTION 'Favorite target is not owned.' USING ERRCODE='42501'; END IF;
    natural_id:=private.saker_nutrition_natural_id(owner_id,'library_favorite',(n->>'item_type')||':'||parent_sync::text);
  ELSIF TG_TABLE_NAME='tdee_excluded_days' THEN
    natural_id:=private.saker_nutrition_natural_id(owner_id,'tdee_day_decision',n->>'excluded_date');
  END IF;
  IF natural_id IS NOT NULL THEN
    IF n->>'sync_id' IS NOT NULL AND (n->>'sync_id')::uuid<>natural_id THEN
      RAISE EXCEPTION 'Nutrition natural identity mismatch.' USING ERRCODE='22023';
    END IF;
    NEW:=jsonb_populate_record(NEW,jsonb_build_object('sync_id',natural_id));
  END IF;
  RETURN NEW;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_capture_row()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE data jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  owner_id uuid; entity_id uuid; kind text:=TG_ARGV[0];
BEGIN
  IF TG_TABLE_NAME='recipe_ingredients' THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.recipes WHERE id=(data->>'recipe_id')::bigint;
  ELSIF TG_TABLE_NAME='nutrition_goal_targets' THEN
    SELECT user_id,sync_id INTO owner_id,entity_id FROM public.nutrition_goal_plans WHERE id=(data->>'plan_id')::bigint;
  ELSE
    owner_id:=(data->>'user_id')::uuid;
    entity_id:=(CASE kind WHEN 'fasting_session' THEN data->>'id'
      WHEN 'nutrition_preferences' THEN data->>'user_id' ELSE data->>'sync_id' END)::uuid;
  END IF;
  IF owner_id IS NOT NULL THEN PERFORM private.saker_nutrition_capture(owner_id,kind,entity_id); END IF;
  RETURN NULL;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_context_must_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM private.nutrition_sync_write_context WHERE transaction_id=NEW.transaction_id) THEN
    RAISE EXCEPTION 'Nutrition command did not finalize canonical effects.' USING ERRCODE='55000';
  END IF;
  RETURN NULL;
END;
$function$;
CREATE CONSTRAINT TRIGGER nutrition_sync_context_must_close AFTER INSERT ON private.nutrition_sync_write_context
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_nutrition_context_must_close();
REVOKE ALL ON FUNCTION private.saker_nutrition_validate_canonical(text,uuid,jsonb),
  private.saker_nutrition_capture(uuid,text,uuid,boolean),private.saker_nutrition_prepare_row(),
  private.saker_nutrition_capture_row(),private.saker_nutrition_context_must_close()
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.saker_nutrition_editable(p_type text,p_data jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE rules jsonb; child jsonb; child_type text; parent_key text; ids text[]:='{}'; days text[]:='{}'; field text;
BEGIN
  rules:=private.saker_nutrition_rules(p_type)-ARRAY['legacy_id','created_at','updated_at','targets'];
  IF rules IS NULL THEN RAISE EXCEPTION 'Unsupported nutrition record.' USING ERRCODE='22023'; END IF;
  IF p_type='library_favorite' THEN rules:=rules||'{"barcode":"null"}'::jsonb; END IF;
  PERFORM private.saker_nutrition_fields(p_data,rules,ARRAY(SELECT key FROM jsonb_each_text(rules) WHERE right(value,1)<>'?'));
  IF p_type='recipe' THEN
    child_type:='recipe_ingredient'; parent_key:='recipe_id'; ids:=ARRAY[p_data->>'id'];
    FOR child IN SELECT value FROM jsonb_array_elements(p_data->'ingredients') LOOP
      PERFORM private.saker_nutrition_editable(child_type,child);
      IF child->>parent_key IS DISTINCT FROM p_data->>'id' OR child->>'id'=ANY(ids) THEN
        RAISE EXCEPTION 'Invalid nutrition child identity.' USING ERRCODE='22023';
      END IF;
      ids:=array_append(ids,child->>'id');
    END LOOP;
  ELSIF p_type='food_log' THEN
    rules:='{"calories":"number?","protein_g":"number?","carbs_g":"number?","fat_g":"number?","fiber_g":"number?","sugar_g":"number?","added_sugar_g":"number?","iron_g":"number?","vitamin_d_g":"number?","calcium_g":"number?","magnesium_g":"number?","potassium_g":"number?","vitamin_b12_g":"number?"}'::jsonb;
    FOREACH field IN ARRAY ARRAY['nutrition_per_100g','serving_nutrition'] LOOP
      IF p_data->field IS NOT NULL AND p_data->field<>'null'::jsonb THEN PERFORM private.saker_nutrition_fields(p_data->field,rules,'{}'); END IF;
    END LOOP;
  ELSIF p_type='library_favorite' THEN
    IF NOT coalesce((p_data->>'item_type'='recipe' AND p_data->>'recipe_id' IS NOT NULL AND p_data->'custom_food_id'='null'::jsonb)
      OR (p_data->>'item_type'='custom_food' AND p_data->>'custom_food_id' IS NOT NULL AND p_data->'recipe_id'='null'::jsonb),false) THEN
      RAISE EXCEPTION 'Invalid favorite target.' USING ERRCODE='22023';
    END IF;
  END IF;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_effect(p_type text,p_id text,p_change text DEFAULT 'upsert')
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT jsonb_build_array(jsonb_build_object('entity_type',p_type,'entity_id',p_id,'change_type',p_change));
$function$;

CREATE FUNCTION private.saker_nutrition_validate(p_operation jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE command text:=p_operation->>'command'; kind text:=p_operation->>'entity_type';
  identity text:=p_operation->>'entity_id'; payload jsonb:=p_operation->'payload';
  effects jsonb:=payload->'expected_effects'; expected jsonb:='[]'; item jsonb; v_value jsonb;
  primary_type text; primary_id text; rules jsonb; target_ids text[]:='{}'; days text[]:='{}';
BEGIN
  IF p_operation->'payload_version'<>'1'::jsonb OR jsonb_typeof(effects)<>'array'
    OR jsonb_array_length(effects) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Nutrition requires bounded version-1 effects.' USING ERRCODE='22023';
  END IF;
  FOR item IN SELECT e FROM jsonb_array_elements(effects) e LOOP
    PERFORM private.saker_nutrition_fields(item,'{"entity_type":"string","entity_id":"uuid","base_version":"base","change_type":"string"}',ARRAY['entity_type','entity_id','base_version','change_type']);
    IF item->>'entity_type' NOT IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
      OR item->>'change_type' NOT IN ('upsert','delete') THEN RAISE EXCEPTION 'Invalid nutrition effect.' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF (SELECT count(*)<>count(DISTINCT (e->>'entity_type',e->>'entity_id')) FROM jsonb_array_elements(effects) e)
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'=kind AND e->>'entity_id'=identity AND e->'base_version'=p_operation->'base_version') THEN
    RAISE EXCEPTION 'Nutrition effect identity mismatch.' USING ERRCODE='22023';
  END IF;
  CASE command
  WHEN 'log_food' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"apply_fasting":"boolean","food":"object","end_fast":"object?","expected_effects":"array"}',ARRAY['apply_fasting','food','end_fast','expected_effects']);
    v_value:=payload->'food'; PERFORM private.saker_nutrition_editable('food_log',v_value);
    primary_type:='food_log';primary_id:=v_value->>'id'; expected:=private.saker_nutrition_effect(primary_type,primary_id);
    IF payload->'apply_fasting'='false'::jsonb AND payload->'end_fast'<>'null'::jsonb THEN RAISE EXCEPTION 'Unexpected fasting effect.' USING ERRCODE='22023'; END IF;
  WHEN 'update_food_log' THEN
    IF jsonb_typeof(payload->'apply_fasting')<>'boolean' THEN RAISE EXCEPTION 'Fasting setting is required.' USING ERRCODE='22023'; END IF;
    v_value:=payload-ARRAY['expected_effects','apply_fasting']; PERFORM private.saker_nutrition_editable('food_log',v_value);
    primary_type:='food_log';primary_id:=v_value->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id);
  WHEN 'replace_health_food_logs' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"foods":"array","deleted":"array","end_fast":"object?","expected_effects":"array"}',ARRAY['foods','deleted','end_fast','expected_effects']);
    IF kind NOT IN ('food_log','fasting_session') THEN RAISE EXCEPTION 'Invalid health replacement primary.' USING ERRCODE='22023'; END IF;
    primary_type:=kind; primary_id:=identity;
    FOR v_value IN SELECT e FROM jsonb_array_elements(payload->'foods') e LOOP
      PERFORM private.saker_nutrition_editable('food_log',v_value);expected:=expected||private.saker_nutrition_effect('food_log',v_value->>'id');
    END LOOP;
    FOR v_value IN SELECT e FROM jsonb_array_elements(payload->'deleted') e LOOP
      IF jsonb_typeof(v_value)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(v_value#>>'{}'),false) THEN RAISE EXCEPTION 'Invalid deleted meal.' USING ERRCODE='22023'; END IF;
      expected:=expected||private.saker_nutrition_effect('food_log',v_value#>>'{}','delete');
    END LOOP;
  WHEN 'start_fast','end_fast','update_fasting_session' THEN
    rules:='{"id":"uuid","start_time":"timestamp","goal_hours":"number","expected_effects":"array"}'::jsonb;
    IF command<>'start_fast' THEN rules:=rules||'{"end_time":"timestamp?"}'; END IF;
    PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules)));
    primary_type:='fasting_session';primary_id:=payload->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id);
  WHEN 'create_recipe','update_recipe','create_custom_food','update_custom_food' THEN
    primary_type:=CASE WHEN command LIKE '%recipe' THEN 'recipe' ELSE 'custom_food' END;
    rules:=jsonb_build_object(primary_type,'object','expected_effects','array');
    PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules)));
    v_value:=payload->primary_type;PERFORM private.saker_nutrition_editable(primary_type,v_value);
    primary_id:=v_value->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id);
  WHEN 'set_library_favorite' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"favorite":"object","is_favorite":"boolean","expected_effects":"array"}',ARRAY['favorite','is_favorite','expected_effects']);
    v_value:=payload->'favorite';PERFORM private.saker_nutrition_editable('library_favorite',v_value);
    primary_type:='library_favorite';primary_id:=v_value->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id,CASE WHEN (payload->>'is_favorite')::boolean THEN 'upsert' ELSE 'delete' END);
  WHEN 'delete_recipe','delete_custom_food','delete_food_log','delete_fasting_session' THEN
    primary_type:=substring(command FROM 8); primary_id:=payload->>'id';
    rules:='{"id":"uuid","expected_effects":"array"}'::jsonb;
    IF primary_type IN ('recipe','custom_food') THEN rules:=rules||'{"favorites":"array"}'; END IF;
    IF primary_type='custom_food' THEN rules:=rules||'{"clear_food_references":"array"}'; END IF;
    PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules)));
    expected:=private.saker_nutrition_effect(primary_type,primary_id,'delete');
  WHEN 'save_nutrition_goal','record_nutrition_checkin' THEN
    rules:='{"plan":"object","targets":"array","expected_effects":"array"}'::jsonb;
    IF command='save_nutrition_goal' THEN rules:=rules||'{"deactivated":"array","preferences":"object"}';
    ELSE rules:=rules||'{"checkin":"object"}'; END IF;
    PERFORM private.saker_nutrition_fields(payload,rules,ARRAY(SELECT jsonb_object_keys(rules-'preferences')));
    v_value:=payload->'plan';PERFORM private.saker_nutrition_editable('nutrition_goal',v_value);
    primary_type:='nutrition_goal';primary_id:=v_value->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id);
    target_ids:=ARRAY[primary_id];
    FOR v_value IN SELECT e FROM jsonb_array_elements(payload->'targets') e LOOP
      PERFORM private.saker_nutrition_editable('nutrition_target',v_value);
      IF v_value->>'plan_id' IS DISTINCT FROM primary_id OR v_value->>'id'=ANY(target_ids) OR v_value->>'day_index'=ANY(days) THEN
        RAISE EXCEPTION 'Invalid nutrition target identity.' USING ERRCODE='22023';
      END IF;
      target_ids:=array_append(target_ids,v_value->>'id');days:=array_append(days,v_value->>'day_index');
    END LOOP;
    IF command='save_nutrition_goal' THEN
      FOR v_value IN SELECT e FROM jsonb_array_elements(payload->'deactivated') e LOOP
        PERFORM private.saker_nutrition_editable('nutrition_goal',v_value);
        IF v_value->'is_active'<>'false'::jsonb THEN RAISE EXCEPTION 'Expected inactive prior plan.' USING ERRCODE='22023'; END IF;
        expected:=expected||private.saker_nutrition_effect('nutrition_goal',v_value->>'id');
      END LOOP;
    ELSE
      v_value:=payload->'checkin';PERFORM private.saker_nutrition_editable('nutrition_checkin',v_value);
      IF v_value->>'plan_id' IS DISTINCT FROM primary_id THEN RAISE EXCEPTION 'Check-in parent mismatch.' USING ERRCODE='22023'; END IF;
      expected:=expected||private.saker_nutrition_effect('nutrition_checkin',v_value->>'id');
    END IF;
  WHEN 'decide_effective_tdee','set_nutrition_preferences' THEN
    rules:='{"preferences":"object","expected_effects":"array"}'::jsonb;
    IF command='decide_effective_tdee' THEN rules:=rules||'{"plan":"object"}'; END IF;
    PERFORM private.saker_nutrition_fields(payload,rules,ARRAY['preferences','expected_effects']);
    primary_type:='nutrition_preferences';primary_id:=payload->'preferences'->>'id';
    IF payload ? 'plan' THEN
      v_value:=payload->'plan';PERFORM private.saker_nutrition_editable('nutrition_goal',v_value);
      expected:=expected||private.saker_nutrition_effect('nutrition_goal',v_value->>'id');
    END IF;
  WHEN 'delete_nutrition_goal' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"id":"uuid","checkins":"array","expected_effects":"array"}',ARRAY['id','checkins','expected_effects']);
    primary_type:='nutrition_goal';primary_id:=payload->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id,'delete');
    FOR v_value IN SELECT e FROM jsonb_array_elements(payload->'checkins') e LOOP
      IF jsonb_typeof(v_value)<>'string' OR NOT coalesce(private.saker_sync_is_uuid_text(v_value#>>'{}'),false) THEN RAISE EXCEPTION 'Invalid deleted check-in.' USING ERRCODE='22023'; END IF;
      expected:=expected||private.saker_nutrition_effect('nutrition_checkin',v_value#>>'{}','delete');
    END LOOP;
  WHEN 'set_tdee_day_decision' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"decision":"object","expected_effects":"array"}',ARRAY['decision','expected_effects']);
    v_value:=payload->'decision';PERFORM private.saker_nutrition_editable('tdee_day_decision',v_value);
    primary_type:='tdee_day_decision';primary_id:=v_value->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id);
  WHEN 'clear_tdee_day_decision' THEN
    PERFORM private.saker_nutrition_fields(payload,'{"id":"uuid","excluded_date":"date","expected_effects":"array"}',ARRAY['id','excluded_date','expected_effects']);
    primary_type:='tdee_day_decision';primary_id:=payload->>'id';expected:=private.saker_nutrition_effect(primary_type,primary_id,'delete');
  ELSE RAISE EXCEPTION 'Unsupported nutrition command.' USING ERRCODE='22023';
  END CASE;
  IF kind IS DISTINCT FROM primary_type OR identity IS DISTINCT FROM primary_id THEN RAISE EXCEPTION 'Nutrition primary mismatch.' USING ERRCODE='22023'; END IF;
  IF payload ? 'preferences' THEN
    v_value:=payload->'preferences';PERFORM private.saker_nutrition_editable('nutrition_preferences',v_value);
    expected:=expected||private.saker_nutrition_effect('nutrition_preferences',v_value->>'id');
  END IF;
  IF payload->'end_fast' IS NOT NULL AND payload->'end_fast'<>'null'::jsonb THEN
    v_value:=payload->'end_fast';
    PERFORM private.saker_nutrition_fields(v_value,'{"id":"uuid","end_time":"timestamp","base_version":"base"}',ARRAY['id','end_time','base_version']);
    expected:=expected||private.saker_nutrition_effect('fasting_session',v_value->>'id');
    IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'='fasting_session' AND e->'entity_id'=v_value->'id' AND e->'base_version'=v_value->'base_version') THEN
      RAISE EXCEPTION 'Fasting effect version mismatch.' USING ERRCODE='22023';
    END IF;
  END IF;
  FOREACH primary_type IN ARRAY ARRAY['favorites','clear_food_references'] LOOP
    IF payload ? primary_type THEN
      kind:=CASE primary_type WHEN 'favorites' THEN 'library_favorite' ELSE 'food_log' END;
      FOR v_value IN SELECT e FROM jsonb_array_elements(payload->primary_type) e LOOP
        PERFORM private.saker_nutrition_fields(v_value,'{"id":"uuid","base_version":"base"}',ARRAY['id','base_version']);
        expected:=expected||private.saker_nutrition_effect(kind,v_value->>'id',CASE kind WHEN 'food_log' THEN 'upsert' ELSE 'delete' END);
        IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(effects) e WHERE e->>'entity_type'=kind AND e->'entity_id'=v_value->'id' AND e->'base_version'=v_value->'base_version') THEN
          RAISE EXCEPTION 'Secondary effect version mismatch.' USING ERRCODE='22023';
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  IF jsonb_array_length(expected)<>jsonb_array_length(effects)
    OR (SELECT jsonb_agg(e ORDER BY e->>'entity_type',e->>'entity_id') FROM jsonb_array_elements(expected) e)
      IS DISTINCT FROM (SELECT jsonb_agg(e-'base_version' ORDER BY e->>'entity_type',e->>'entity_id') FROM jsonb_array_elements(effects) e) THEN
    RAISE EXCEPTION 'Nutrition effects do not cover the exact command.' USING ERRCODE='22023';
  END IF;
  RETURN effects;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_editable(text,jsonb),private.saker_nutrition_effect(text,text,text),private.saker_nutrition_validate(jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.saker_nutrition_table(p_type text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY DEFINER SET search_path='' AS $function$
 SELECT CASE p_type WHEN 'food_log' THEN 'food_logs' WHEN 'fasting_session' THEN 'fasting_sessions'
 WHEN 'recipe' THEN 'recipes' WHEN 'recipe_ingredient' THEN 'recipe_ingredients'
 WHEN 'custom_food' THEN 'custom_foods' WHEN 'library_favorite' THEN 'library_favorites'
 WHEN 'nutrition_goal' THEN 'nutrition_goal_plans' WHEN 'nutrition_target' THEN 'nutrition_goal_targets'
 WHEN 'nutrition_checkin' THEN 'nutrition_checkins' WHEN 'nutrition_preferences' THEN 'nutrition_goal_preferences'
 WHEN 'tdee_day_decision' THEN 'tdee_excluded_days' END;
$function$;

-- Only this closed table/column contract enters dynamic SQL. Every value is a
-- bound JSON parameter, and each translated relationship is owner checked.
CREATE FUNCTION private.saker_nutrition_write_row(p_user uuid,p_type text,p_data jsonb,p_create boolean,
  p_child_legacy bigint DEFAULT NULL,p_child_created timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE tbl text:=private.saker_nutrition_table(p_type); rules jsonb:=private.saker_nutrition_rules(p_type);
  data jsonb:=p_data; identity uuid:=(p_data->>'id')::uuid; identity_column text;
  columns text[]; quoted_columns text; projection text; assignments text; owner_clause text;
  ref record; legacy bigint; row_count bigint;
BEGIN
  IF tbl IS NULL THEN RAISE EXCEPTION 'Unsupported nutrition table.' USING ERRCODE='22023'; END IF;
  identity_column:=CASE p_type WHEN 'fasting_session' THEN 'id' WHEN 'nutrition_preferences' THEN 'user_id' ELSE 'sync_id' END;
  rules:=rules-ARRAY['id','legacy_id','created_at','updated_at','ingredients','targets'];
  columns:=ARRAY(SELECT key FROM jsonb_each(rules) ORDER BY key);
  FOR ref IN SELECT * FROM (VALUES
    ('custom_food_id','custom_foods'),('recipe_id','recipes'),('plan_id','nutrition_goal_plans'),('ended_by_food_log_id','food_logs')
  ) AS refs(key,table_name) LOOP
    IF rules ? ref.key AND data->>ref.key IS NOT NULL THEN
      EXECUTE format('SELECT id FROM public.%I WHERE user_id=$1 AND sync_id=$2',ref.table_name)
        INTO legacy USING p_user,(data->>ref.key)::uuid;
      IF legacy IS NULL THEN RAISE EXCEPTION 'Nutrition reference is not owned or is unavailable.' USING ERRCODE='42501'; END IF;
      data:=jsonb_set(data,ARRAY[ref.key],to_jsonb(legacy));
    END IF;
  END LOOP;
  data:=(data-ARRAY['id','legacy_id','ingredients','targets','barcode']::text[])
    || CASE WHEN p_type='library_favorite' THEN '{}'::jsonb ELSE jsonb_build_object('barcode',p_data->'barcode') END;
  data:=data||jsonb_build_object(identity_column,identity);
  IF p_type<>'recipe_ingredient' THEN
    IF p_type='nutrition_preferences' AND identity<>p_user THEN RAISE EXCEPTION 'Preference owner identity mismatch.' USING ERRCODE='42501'; END IF;
    data:=data||jsonb_build_object('user_id',p_user);
  END IF;
  IF p_create THEN
    columns:=array_append(columns,identity_column);
    IF p_type NOT IN ('recipe_ingredient','nutrition_preferences') THEN columns:=array_append(columns,'user_id'); END IF;
    IF p_child_legacy IS NOT NULL THEN
      IF p_type NOT IN ('recipe_ingredient','nutrition_target') THEN RAISE EXCEPTION 'Legacy identity is child-only.' USING ERRCODE='42501'; END IF;
      columns:=array_append(columns,'id');data:=data||jsonb_build_object('id',p_child_legacy);
    END IF;
    IF p_child_created IS NOT NULL THEN
      IF p_type<>'nutrition_target' THEN RAISE EXCEPTION 'Creation provenance is target-only.' USING ERRCODE='42501'; END IF;
      columns:=array_append(columns,'created_at');data:=data||jsonb_build_object('created_at',p_child_created);
    END IF;
    SELECT string_agg(format('%I',c),','),string_agg(format('v.%I',c),',') INTO quoted_columns,projection FROM unnest(columns) c;
    EXECUTE format('INSERT INTO public.%I (%s) OVERRIDING SYSTEM VALUE SELECT %s FROM jsonb_populate_record(NULL::public.%I,$1) v',tbl,quoted_columns,projection,tbl) USING data;
  ELSE
    IF p_child_legacy IS NOT NULL OR p_child_created IS NOT NULL THEN RAISE EXCEPTION 'Unexpected child provenance.' USING ERRCODE='42501'; END IF;
    SELECT string_agg(format('%I=v.%I',c,c),',') INTO assignments FROM unnest(columns) c;
    owner_clause:=CASE WHEN p_type='recipe_ingredient' THEN 'EXISTS(SELECT 1 FROM public.recipes p WHERE p.id=r.recipe_id AND p.user_id=$2)' ELSE 'r.user_id=$2' END;
    EXECUTE format('UPDATE public.%I r SET %s FROM jsonb_populate_record(NULL::public.%I,$1) v WHERE %s AND r.%I=$3',tbl,assignments,tbl,owner_clause,identity_column) USING data,p_user,identity;
    GET DIAGNOSTICS row_count=ROW_COUNT;
    IF row_count<>1 THEN RAISE EXCEPTION 'Nutrition row is unavailable.' USING ERRCODE='22023'; END IF;
  END IF;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_replace_children(p_user uuid,p_type text,p_parent uuid,p_children jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE parent_legacy bigint; old_rows jsonb; child jsonb; prior jsonb; tbl text;
  parent_key text; parent_table text; legacy bigint; created timestamptz;
BEGIN
  IF p_type='recipe_ingredient' THEN tbl:='recipe_ingredients';parent_key:='recipe_id';parent_table:='recipes';
  ELSIF p_type='nutrition_target' THEN tbl:='nutrition_goal_targets';parent_key:='plan_id';parent_table:='nutrition_goal_plans';
  ELSE RAISE EXCEPTION 'Unsupported nutrition child.' USING ERRCODE='22023'; END IF;
  EXECUTE format('SELECT id FROM public.%I WHERE user_id=$1 AND sync_id=$2',parent_table) INTO parent_legacy USING p_user,p_parent;
  IF parent_legacy IS NULL THEN RAISE EXCEPTION 'Nutrition parent is not owned.' USING ERRCODE='42501'; END IF;
  FOR child IN SELECT value FROM jsonb_array_elements(p_children) LOOP
    EXECUTE format('SELECT id FROM public.%I WHERE sync_id=$1 AND %I<>$2',tbl,parent_key) INTO legacy USING (child->>'id')::uuid,parent_legacy;
    IF legacy IS NOT NULL THEN RAISE EXCEPTION 'Nutrition child belongs to another aggregate.' USING ERRCODE='42501'; END IF;
  END LOOP;
  EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(r)),''[]''::jsonb) FROM public.%I r WHERE %I=$1',tbl,parent_key) INTO old_rows USING parent_legacy;
  -- Replacing children in one context permits reordered target day indices
  -- without relaxing their uniqueness constraint. Preserve every retained ID.
  EXECUTE format('DELETE FROM public.%I WHERE %I=$1',tbl,parent_key) USING parent_legacy;
  FOR child IN SELECT value FROM jsonb_array_elements(p_children) LOOP
    SELECT r INTO prior FROM jsonb_array_elements(old_rows) r WHERE r->>'sync_id'=child->>'id';
    legacy:=(prior->>'id')::bigint;created:=CASE WHEN p_type='nutrition_target' THEN (prior->>'created_at')::timestamptz END;
    PERFORM private.saker_nutrition_write_row(p_user,p_type,child,true,legacy,created);
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_table(text),
  private.saker_nutrition_write_row(uuid,text,jsonb,boolean,bigint,timestamptz),
  private.saker_nutrition_replace_children(uuid,text,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;

-- Compare live cascade/activation membership before changing any row. A stale
-- secondary list must never silently delete a new record from another device.
CREATE FUNCTION private.saker_nutrition_require_members(p_expected jsonb,p_actual uuid[])
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE expected text[]; actual text[];
BEGIN
  SELECT coalesce(array_agg(CASE jsonb_typeof(e) WHEN 'object' THEN e->>'id' ELSE e#>>'{}' END ORDER BY
    CASE jsonb_typeof(e) WHEN 'object' THEN e->>'id' ELSE e#>>'{}' END),'{}') INTO expected
    FROM jsonb_array_elements(p_expected) e;
  SELECT coalesce(array_agg(u::text ORDER BY u::text),'{}') INTO actual FROM unnest(p_actual) u;
  IF expected IS DISTINCT FROM actual THEN
    RAISE EXCEPTION 'Nutrition dependent records changed; refresh before deciding.' USING ERRCODE='P9N01';
  END IF;
END;
$function$;

CREATE FUNCTION private.saker_nutrition_require_window(p_user uuid,p_start timestamptz,p_end timestamptz,
  p_now timestamptz,p_except uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_start>=p_end THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_user AND id IS DISTINCT FROM p_except
    AND start_time<p_end AND coalesce(end_time,p_now)>p_start) THEN
    RAISE EXCEPTION 'Fast window overlaps another session.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_user AND logged_at>p_start AND logged_at<p_end
    AND calories*quantity>0) THEN
    RAISE EXCEPTION 'Fast window contains intake.' USING ERRCODE='23514';
  END IF;
END;
$function$;

-- Version checks and the domain barrier are owned by apply/push. This function
-- owns business semantics; the surrounding subtransaction rolls back all rows
-- and capture context on any failure. created_at retains the offline decision
-- time for fasting-window checks; it grants no authorization.
CREATE FUNCTION private.saker_nutrition_write(p_user uuid,p_operation jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE command text:=p_operation->>'command'; kind text:=p_operation->>'entity_type';
  identity uuid:=(p_operation->>'entity_id')::uuid; payload jsonb:=p_operation->'payload';
  decision_time timestamptz:=(p_operation->>'created_at')::timestamptz;
  data jsonb; item jsonb; prior jsonb; effect jsonb; touched jsonb; actual uuid[];
  active public.fasting_sessions%ROWTYPE; old_fast public.fasting_sessions%ROWTYPE;
  food_time timestamptz; fast_end timestamptz; fast_start timestamptz;
  applicable boolean; is_builder boolean; legacy bigint; tbl text;
BEGIN
  INSERT INTO private.nutrition_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),p_user);
  CASE command
  WHEN 'log_food','update_food_log' THEN
    data:=CASE command WHEN 'log_food' THEN payload->'food' ELSE payload-ARRAY['expected_effects','apply_fasting'] END;
    IF data->>'log_source' IN ('health_connect','apple_health') THEN
      RAISE EXCEPTION 'Device-health intake requires its source command.' USING ERRCODE='23514';
    END IF;
    IF command='update_food_log' AND EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_user AND sync_id=identity
      AND log_source IN ('health_connect','apple_health')) THEN
      RAISE EXCEPTION 'Device-health intake cannot be edited manually.' USING ERRCODE='23514';
    END IF;
    SELECT * INTO active FROM public.fasting_sessions WHERE user_id=p_user AND end_time IS NULL;
    food_time:=(data->>'logged_at')::timestamptz;
    applicable:=coalesce((payload->>'apply_fasting')::boolean AND active.id IS NOT NULL
      AND food_time>=active.start_time AND food_time<=decision_time
      AND (data->>'calories')::numeric*(data->>'quantity')::numeric>0,false);
    IF command='log_food' THEN
      IF applicable IS DISTINCT FROM (payload->'end_fast'<>'null'::jsonb) OR
        (applicable AND ((payload->'end_fast'->>'id')::uuid IS DISTINCT FROM active.id
          OR (payload->'end_fast'->>'end_time')::timestamptz IS DISTINCT FROM food_time)) THEN
        RAISE EXCEPTION 'Active fast changed; review intake and fasting together.' USING ERRCODE='P9N01';
      END IF;
      IF applicable AND food_time<=active.start_time THEN RAISE EXCEPTION 'Fast duration must be positive.' USING ERRCODE='23514'; END IF;
    ELSIF applicable AND food_time>active.start_time AND food_time<decision_time THEN
      RAISE EXCEPTION 'Intake cannot be moved into an active fast.' USING ERRCODE='23514';
    END IF;
    PERFORM private.saker_nutrition_write_row(p_user,'food_log',data,command='log_food');
    IF command='log_food' AND applicable THEN
      SELECT id INTO legacy FROM public.food_logs WHERE user_id=p_user AND sync_id=identity;
      UPDATE public.fasting_sessions SET end_time=food_time,ended_reason='food_log',ended_by_food_log_id=legacy
        WHERE user_id=p_user AND id=active.id;
    END IF;
  WHEN 'replace_health_food_logs' THEN
    FOR item IN SELECT e FROM jsonb_array_elements(payload->'deleted') e LOOP
      IF NOT EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_user AND sync_id=(item#>>'{}')::uuid AND log_source='health_connect') THEN
        RAISE EXCEPTION 'Health replacement cannot remove this intake.' USING ERRCODE='42501';
      END IF;
      DELETE FROM public.food_logs WHERE user_id=p_user AND sync_id=(item#>>'{}')::uuid;
    END LOOP;
    FOR data IN SELECT e FROM jsonb_array_elements(payload->'foods') e LOOP
      IF data->>'log_source' IS DISTINCT FROM 'health_connect' OR data->>'custom_food_id' IS NOT NULL THEN
        RAISE EXCEPTION 'Health replacement requires unlinked device-health intake.' USING ERRCODE='23514';
      END IF;
      PERFORM private.saker_nutrition_write_row(p_user,'food_log',data,true);
    END LOOP;
    IF payload->'end_fast'<>'null'::jsonb THEN
      SELECT * INTO active FROM public.fasting_sessions WHERE user_id=p_user AND end_time IS NULL;
      fast_end:=(payload->'end_fast'->>'end_time')::timestamptz;
      IF active.id IS DISTINCT FROM (payload->'end_fast'->>'id')::uuid THEN
        RAISE EXCEPTION 'Active fast changed.' USING ERRCODE='P9N01';
      END IF;
      IF fast_end<=active.start_time OR fast_end>decision_time OR NOT EXISTS(
        SELECT 1 FROM public.food_logs WHERE user_id=p_user AND log_source='health_connect'
          AND logged_at=fast_end AND calories>0) THEN
        RAISE EXCEPTION 'Health completion needs its retained intake.' USING ERRCODE='23514';
      END IF;
      UPDATE public.fasting_sessions SET end_time=fast_end,ended_reason='health_sync',ended_by_food_log_id=NULL
        WHERE user_id=p_user AND id=active.id;
    END IF;
  WHEN 'start_fast','end_fast','update_fasting_session' THEN
    fast_start:=(payload->>'start_time')::timestamptz;fast_end:=(payload->>'end_time')::timestamptz;
    IF command='start_fast' THEN
      IF EXISTS(SELECT 1 FROM public.fasting_sessions WHERE user_id=p_user AND end_time IS NULL) THEN
        RAISE EXCEPTION 'Another fast is active.' USING ERRCODE='P9N01';
      END IF;
      PERFORM private.saker_nutrition_require_window(p_user,fast_start,decision_time,decision_time);
      data:=(payload-'expected_effects')||'{"end_time":null,"ended_reason":null,"ended_by_food_log_id":null}';
      PERFORM private.saker_nutrition_write_row(p_user,'fasting_session',data,true);
    ELSE
      SELECT * INTO old_fast FROM public.fasting_sessions WHERE user_id=p_user AND id=identity;
      IF NOT FOUND THEN RAISE EXCEPTION 'Fast is unavailable.' USING ERRCODE='42501'; END IF;
      IF command='end_fast' THEN
        IF old_fast.end_time IS NOT NULL OR fast_end IS NULL OR fast_start<>old_fast.start_time
          OR (payload->>'goal_hours')::double precision<>old_fast.goal_hours THEN
          RAISE EXCEPTION 'Only the unchanged active fast may be ended.' USING ERRCODE='23514';
        END IF;
        UPDATE public.fasting_sessions SET end_time=fast_end,ended_reason='manual',ended_by_food_log_id=NULL WHERE user_id=p_user AND id=identity;
      ELSE
        IF (old_fast.end_time IS NULL) IS DISTINCT FROM (fast_end IS NULL)
          OR (old_fast.end_time IS NOT NULL AND (fast_start>decision_time OR fast_start>=fast_end))
          OR (fast_end IS DISTINCT FROM old_fast.end_time AND fast_end>decision_time)
          OR (old_fast.ended_reason IN ('food_log','health_sync') AND fast_end IS DISTINCT FROM old_fast.end_time) THEN
          RAISE EXCEPTION 'Invalid fasting history change.' USING ERRCODE='23514';
        END IF;
        PERFORM private.saker_nutrition_require_window(p_user,fast_start,coalesce(fast_end,decision_time),decision_time,identity);
        UPDATE public.fasting_sessions SET start_time=fast_start,end_time=fast_end,goal_hours=(payload->>'goal_hours')::double precision
          WHERE user_id=p_user AND id=identity;
      END IF;
    END IF;
  WHEN 'create_recipe','update_recipe','create_custom_food','update_custom_food' THEN
    data:=payload->kind;
    PERFORM private.saker_nutrition_write_row(p_user,kind,data,command LIKE 'create_%');
    IF kind='recipe' THEN PERFORM private.saker_nutrition_replace_children(p_user,'recipe_ingredient',identity,data->'ingredients'); END IF;
  WHEN 'delete_recipe','delete_custom_food' THEN
    IF kind='recipe' THEN
      SELECT array_agg(f.sync_id) INTO actual FROM public.library_favorites f JOIN public.recipes p ON p.id=f.recipe_id
        WHERE p.user_id=p_user AND f.user_id=p_user AND p.sync_id=identity;
    ELSE
      SELECT array_agg(f.sync_id) INTO actual FROM public.library_favorites f JOIN public.custom_foods p ON p.id=f.custom_food_id
        WHERE p.user_id=p_user AND f.user_id=p_user AND p.sync_id=identity;
    END IF;
    PERFORM private.saker_nutrition_require_members(payload->'favorites',actual);
    IF kind='custom_food' THEN
      SELECT array_agg(f.sync_id) INTO actual FROM public.food_logs f JOIN public.custom_foods p ON p.id=f.custom_food_id
        WHERE p.user_id=p_user AND f.user_id=p_user AND p.sync_id=identity;
      PERFORM private.saker_nutrition_require_members(payload->'clear_food_references',actual);
    END IF;
    tbl:=private.saker_nutrition_table(kind);
    EXECUTE format('DELETE FROM public.%I WHERE user_id=$1 AND sync_id=$2',tbl) USING p_user,identity;
  WHEN 'delete_food_log' THEN
    IF EXISTS(SELECT 1 FROM public.food_logs WHERE user_id=p_user AND sync_id=identity AND log_source IN ('health_connect','apple_health')) THEN
      RAISE EXCEPTION 'Device-health intake cannot be removed manually.' USING ERRCODE='23514';
    END IF;
    DELETE FROM public.food_logs WHERE user_id=p_user AND sync_id=identity;
  WHEN 'delete_fasting_session' THEN
    DELETE FROM public.fasting_sessions WHERE user_id=p_user AND id=identity;
  WHEN 'set_library_favorite' THEN
    data:=payload->'favorite';
    IF (payload->>'is_favorite')::boolean THEN
      PERFORM private.saker_nutrition_write_row(p_user,'library_favorite',data,
        private.saker_nutrition_canonical(p_user,'library_favorite',identity) IS NULL);
    ELSE
      prior:=private.saker_nutrition_canonical(p_user,'library_favorite',identity);
      IF prior->>'item_type' IS DISTINCT FROM data->>'item_type' OR prior->>'recipe_id' IS DISTINCT FROM data->>'recipe_id'
        OR prior->>'custom_food_id' IS DISTINCT FROM data->>'custom_food_id' THEN
        RAISE EXCEPTION 'Favorite target changed.' USING ERRCODE='P9N01';
      END IF;
      DELETE FROM public.library_favorites WHERE user_id=p_user AND sync_id=identity;
    END IF;
  WHEN 'save_nutrition_goal','record_nutrition_checkin' THEN
    data:=payload->'plan';
    IF command='save_nutrition_goal' THEN
      is_builder:=data->>'mode' IN ('builder_static','builder_dynamic');
      SELECT array_agg(sync_id) INTO actual FROM public.nutrition_goal_plans
        WHERE user_id=p_user AND sync_id<>identity AND is_active AND (data->>'is_active')::boolean
          AND (mode IN ('builder_static','builder_dynamic'))=is_builder;
      PERFORM private.saker_nutrition_require_members(payload->'deactivated',actual);
      IF ((data->>'is_active')::boolean AND NOT is_builder) IS DISTINCT FROM (payload ? 'preferences') OR
        (payload ? 'preferences' AND payload->'preferences'->'follow_builder_plan'<>'false'::jsonb) THEN
        RAISE EXCEPTION 'Goal activation must retain its preference decision.' USING ERRCODE='23514';
      END IF;
      UPDATE public.nutrition_goal_plans SET is_active=false WHERE user_id=p_user AND sync_id=ANY(actual);
    ELSE
      prior:=private.saker_nutrition_canonical(p_user,'nutrition_goal',identity);
      IF prior IS NULL OR prior->'mode' IS DISTINCT FROM data->'mode' OR prior->'is_active' IS DISTINCT FROM data->'is_active' THEN
        RAISE EXCEPTION 'A check-in cannot change plan activation or mode.' USING ERRCODE='23514';
      END IF;
    END IF;
    PERFORM private.saker_nutrition_write_row(p_user,'nutrition_goal',data,
      command='save_nutrition_goal' AND private.saker_nutrition_canonical(p_user,'nutrition_goal',identity) IS NULL);
    PERFORM private.saker_nutrition_replace_children(p_user,'nutrition_target',identity,payload->'targets');
    IF command='record_nutrition_checkin' THEN
      data:=payload->'checkin';
      PERFORM private.saker_nutrition_write_row(p_user,'nutrition_checkin',data,
        private.saker_nutrition_canonical(p_user,'nutrition_checkin',(data->>'id')::uuid) IS NULL);
    END IF;
  WHEN 'delete_nutrition_goal' THEN
    SELECT array_agg(c.sync_id) INTO actual FROM public.nutrition_checkins c JOIN public.nutrition_goal_plans p ON p.id=c.plan_id
      WHERE c.user_id=p_user AND p.user_id=p_user AND p.sync_id=identity;
    PERFORM private.saker_nutrition_require_members(payload->'checkins',actual);
    DELETE FROM public.nutrition_goal_plans WHERE user_id=p_user AND sync_id=identity;
  WHEN 'decide_effective_tdee' THEN
    IF payload ? 'plan' THEN
      data:=payload->'plan';prior:=private.saker_nutrition_canonical(p_user,'nutrition_goal',(data->>'id')::uuid);
      IF prior IS NULL OR prior->'mode' IS DISTINCT FROM data->'mode' OR prior->'is_active' IS DISTINCT FROM data->'is_active' THEN
        RAISE EXCEPTION 'A TDEE decision cannot change plan activation or mode.' USING ERRCODE='23514';
      END IF;
      PERFORM private.saker_nutrition_write_row(p_user,'nutrition_goal',data,false);
    END IF;
  WHEN 'set_nutrition_preferences' THEN NULL;
  WHEN 'set_tdee_day_decision' THEN
    PERFORM private.saker_nutrition_write_row(p_user,'tdee_day_decision',payload->'decision',
      private.saker_nutrition_canonical(p_user,'tdee_day_decision',identity) IS NULL);
  WHEN 'clear_tdee_day_decision' THEN
    IF NOT EXISTS(SELECT 1 FROM public.tdee_excluded_days WHERE user_id=p_user AND sync_id=identity
      AND excluded_date=(payload->>'excluded_date')::date) THEN
      RAISE EXCEPTION 'Day decision is unavailable.' USING ERRCODE='42501';
    END IF;
    DELETE FROM public.tdee_excluded_days WHERE user_id=p_user AND sync_id=identity;
  ELSE RAISE EXCEPTION 'Unsupported nutrition command.' USING ERRCODE='22023';
  END CASE;
  IF payload ? 'preferences' THEN
    PERFORM private.saker_nutrition_write_row(p_user,'nutrition_preferences',payload->'preferences',
      NOT EXISTS(SELECT 1 FROM public.nutrition_goal_preferences WHERE user_id=p_user));
  END IF;
  DELETE FROM private.nutrition_sync_write_context WHERE transaction_id=pg_current_xact_id() RETURNING nutrition_sync_write_context.touched INTO touched;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(touched) t WHERE NOT EXISTS(
    SELECT 1 FROM jsonb_array_elements(payload->'expected_effects') e
      WHERE e->>'entity_type'=t->>'entity_type' AND e->>'entity_id'=t->>'entity_id')) THEN
    RAISE EXCEPTION 'Nutrition write changed an unreviewed dependent record.' USING ERRCODE='P9N01';
  END IF;
  -- Publish dependencies first (including deactivation before activation).
  -- Each reviewed effect receives exactly one version despite row triggers.
  FOR effect IN SELECT e FROM jsonb_array_elements(payload->'expected_effects') e
    ORDER BY CASE e->>'entity_type'
      WHEN 'custom_food' THEN 0 WHEN 'recipe' THEN 1
      WHEN 'nutrition_goal' THEN CASE WHEN e->>'entity_id'=identity::text THEN 3 ELSE 2 END
      WHEN 'nutrition_preferences' THEN 4 WHEN 'food_log' THEN 5
      WHEN 'nutrition_checkin' THEN 6 WHEN 'library_favorite' THEN 7
      WHEN 'fasting_session' THEN 8 ELSE 9 END,e->>'entity_id'
  LOOP
    data:=private.saker_nutrition_canonical(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid);
    IF (data IS NULL) IS DISTINCT FROM (effect->>'change_type'='delete') THEN
      RAISE EXCEPTION 'Nutrition effect did not produce its declared state.' USING ERRCODE='23514';
    END IF;
    PERFORM private.saker_nutrition_capture(p_user,effect->>'entity_type',(effect->>'entity_id')::uuid,true);
  END LOOP;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_require_members(jsonb,uuid[]),
  private.saker_nutrition_require_window(uuid,timestamptz,timestamptz,timestamptz,uuid),
  private.saker_nutrition_write(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.saker_nutrition_apply_operation(p_user uuid,p_request uuid,p_client bigint,
  p_operation jsonb,p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_operation_id uuid:=(p_operation->>'operation_id')::uuid;
  device_id uuid:=(p_operation->>'device_id')::uuid; identity uuid:=(p_operation->>'entity_id')::uuid;
  kind text:=p_operation->>'entity_type'; command text:=p_operation->>'command';
  digest bytea:=private.saker_sync_token_digest(p_operation::text);
  prior_receipt private.sync_receipts%ROWTYPE; head private.sync_entities%ROWTYPE;
  effects jsonb; effect jsonb; conflicts jsonb:='[]'; result jsonb; changes jsonb;
  created timestamptz:=(p_operation->>'created_at')::timestamptz; conflict jsonb;
  expects_new boolean; allows_create boolean; allows_recreate boolean; conflict_needed boolean;
BEGIN
  PERFORM private.saker_sync_require_device(p_user,device_id,p_client);
  SELECT * INTO prior_receipt FROM private.sync_receipts WHERE user_id=p_user AND sync_receipts.operation_id=v_operation_id FOR UPDATE;
  IF FOUND THEN
    IF prior_receipt.request_digest<>digest THEN RETURN private.saker_sync_rejected_result(v_operation_id,'operation_id_reused','The operation ID was already used for different input.'); END IF;
    RETURN prior_receipt.operation_result||CASE WHEN prior_receipt.operation_result->>'operation_status'='applied'
      THEN '{"operation_status":"duplicate"}'::jsonb ELSE '{}'::jsonb END;
  END IF;
  effects:=private.saker_nutrition_validate(p_operation);
  IF created>p_now+interval '5 minutes' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_created_in_future','The operation timestamp is too far in the future.');
  ELSIF created<p_now-interval '365 days' THEN
    result:=private.saker_sync_rejected_result(v_operation_id,'operation_receipt_expired','The operation is outside the idempotency-retention window.');
  END IF;
  IF result IS NULL THEN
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
  END IF;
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
  PERFORM private.saker_sync_store_receipt(p_user,v_operation_id,device_id,p_request,digest,'nutrition',kind,identity,command,result,p_now);
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Reuse the reviewed Weight/Water/workout operation implementation unchanged.
ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz)
  RENAME TO saker_sync_apply_measurement_workout_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_operation->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision') THEN
    RETURN private.saker_nutrition_apply_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
  END IF;
  RETURN private.saker_sync_apply_measurement_workout_operation(p_user_id,p_request_id,p_client_version,p_operation,p_server_time);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz),
  private.saker_sync_apply_measurement_workout_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- Extend the existing bounded pull/snapshot and request engine.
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
    WHERE item ->> 'entity_type' NOT IN ('weight_entry', 'water_entry', 'workout', 'routine', 'custom_exercise','food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  IF octet_length(p_request::text)>1048576 OR EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE octet_length((c->'payload')::text)>65536) THEN
    RAISE EXCEPTION 'Sync request exceeds the payload budget.' USING ERRCODE='22023';
  END IF;
  IF operation_count<>1 AND EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c
    WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) THEN
    RAISE EXCEPTION 'Nutrition compound commands require a single-command push.' USING ERRCODE='22023';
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
        ELSE 'nutrition'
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
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workout', 'nutrition') THEN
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

  IF v_domain_name NOT IN ('weight', 'water', 'workout', 'nutrition') THEN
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


-- Fail safe on legacy ownership corruption before admitting any sync stream.
DO $ownership$ BEGIN
  IF EXISTS(SELECT 1 FROM public.food_logs f JOIN public.custom_foods c ON c.id=f.custom_food_id WHERE f.user_id IS DISTINCT FROM c.user_id)
    OR EXISTS(SELECT 1 FROM public.fasting_sessions f JOIN public.food_logs m ON m.id=f.ended_by_food_log_id WHERE f.user_id IS DISTINCT FROM m.user_id)
    OR EXISTS(SELECT 1 FROM public.nutrition_goal_targets c JOIN public.nutrition_goal_plans p ON p.id=c.plan_id WHERE c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.nutrition_checkins c JOIN public.nutrition_goal_plans p ON p.id=c.plan_id WHERE c.user_id IS DISTINCT FROM p.user_id)
    OR EXISTS(SELECT 1 FROM public.library_favorites f LEFT JOIN public.recipes r ON r.id=f.recipe_id LEFT JOIN public.custom_foods c ON c.id=f.custom_food_id
      WHERE (f.recipe_id IS NOT NULL AND f.user_id IS DISTINCT FROM r.user_id) OR (f.custom_food_id IS NOT NULL AND f.user_id IS DISTINCT FROM c.user_id)) THEN
    RAISE EXCEPTION 'Nutrition has cross-owner legacy relationships; migration requires explicit remediation.' USING ERRCODE='23514';
  END IF;
END; $ownership$;

DO $install$ DECLARE item record; root record; identity_column text; BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('custom_foods','custom_food'),('recipes','recipe'),('nutrition_goal_plans','nutrition_goal'),
    ('nutrition_goal_preferences','nutrition_preferences'),('food_logs','food_log'),
    ('fasting_sessions','fasting_session'),('library_favorites','library_favorite'),
    ('nutrition_checkins','nutrition_checkin'),('tdee_excluded_days','tdee_day_decision'),
    ('recipe_ingredients','recipe'),('nutrition_goal_targets','nutrition_goal')
  ) AS tables(table_name,entity_type) LOOP
    EXECUTE format('CREATE TRIGGER zz_saker_nutrition_prepare BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_nutrition_prepare_row()',item.table_name);
    EXECUTE format('CREATE TRIGGER zz_saker_nutrition_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION private.saker_nutrition_capture_row(%L)',item.table_name,item.entity_type);
    IF item.table_name IN ('recipe_ingredients','nutrition_goal_targets') THEN CONTINUE; END IF;
    identity_column:=CASE item.entity_type WHEN 'fasting_session' THEN 'id' WHEN 'nutrition_preferences' THEN 'user_id' ELSE 'sync_id' END;
    FOR root IN EXECUTE format('SELECT user_id,%I AS sync_id FROM public.%I ORDER BY user_id,%I',identity_column,item.table_name,identity_column) LOOP
      IF root.user_id IS NULL OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=root.user_id) THEN
        RAISE EXCEPTION 'Nutrition has orphaned legacy ownership; migration requires explicit remediation.' USING ERRCODE='23514';
      END IF;
      PERFORM private.saker_nutrition_capture(root.user_id,item.entity_type,root.sync_id);
    END LOOP;
  END LOOP;
END; $install$;

ALTER TABLE private.nutrition_sync_write_context OWNER TO postgres;
DO $owners$ DECLARE signature regprocedure; BEGIN
  FOR signature IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='private' AND p.proname LIKE 'saker_nutrition_%' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO postgres',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',signature);
  END LOOP;
END; $owners$;
CREATE OR REPLACE FUNCTION public.saker_sync_contract_version()
RETURNS integer LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path='' AS $function$ SELECT 3::integer; $function$;
ALTER FUNCTION public.saker_sync_contract_version() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.saker_sync_contract_version() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.saker_sync_contract_version() TO anon,authenticated,service_role;
COMMENT ON FUNCTION public.saker_sync_contract_version() IS
  'Installed Saker sync database contract: v3 adds atomic nutrition effects to v2 workout aggregates and v1 Weight/Water.';
NOTIFY pgrst, 'reload schema';
COMMIT;
