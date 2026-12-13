-- Forward only: NUT-03a legacy snapshot retention (owner migration window 1).
-- docs/nutrition/NUT-03_VERIFIED_FOOD_CATALOG.md section 3a.
--
-- The legacy Supabase-direct RPCs insert_food_log_entry and
-- log_food_with_fast_handling both write through
-- public._insert_food_log_from_json (production baseline). That function
-- never inserted the six serving snapshot columns that
-- 20260920220333_nutrition_compound_sync added to public.food_logs, so
-- serving_basis fell back to its column default 'per_100g' while the app's
-- default is 'serving'. This replaces the function body with the six columns:
--   serving_description   trimmed, empty -> NULL, at most 200 characters;
--   serving_basis         'serving' or 'per_100g'; an omitted or JSON-null key
--                         now means 'serving' (the app default); any other
--                         value is rejected (22023);
--   nutrition_per_100g,   JSON objects with the closed 13-key nutrient set,
--   serving_nutrition     checked by private.saker_nutrition_fields (the
--                         compound-sync validator); other shapes are rejected;
--   image_front_small_url https:// only, at most 500 characters, else NULL;
--   is_verified           JSON boolean or NULL; other types are rejected.
-- Signature, return type, owner, unique-violation dedupe and the ACL are
-- unchanged (re-asserted below). The function now pins search_path=''.
--
-- History is not rewritten. Rows written before this migration by the legacy
-- path keep serving_basis='per_100g' and NULL snapshot columns: there is no
-- safe way to infer which of them really had trusted serving nutrition, so
-- they keep reading as per-100 g in the app.
BEGIN;

CREATE FUNCTION private.saker_food_log_snapshot_object(p_value jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF p_value IS NULL OR p_value = 'null'::jsonb THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_value) <> 'object' THEN
    RAISE EXCEPTION 'Food log nutrition snapshot must be an object.' USING ERRCODE = '22023';
  END IF;
  -- Same closed key set and number typing as the compound-sync food_log writer.
  PERFORM private.saker_nutrition_fields(
    p_value,
    '{"calories":"number?","protein_g":"number?","carbs_g":"number?","fat_g":"number?","fiber_g":"number?","sugar_g":"number?","added_sugar_g":"number?","iron_g":"number?","vitamin_d_g":"number?","calcium_g":"number?","magnesium_g":"number?","potassium_g":"number?","vitamin_b12_g":"number?"}'::jsonb,
    '{}'::text[]
  );
  -- Same portable-number bound the canonical validator applies on capture.
  IF EXISTS (
    SELECT 1 FROM jsonb_each(p_value) item
     WHERE jsonb_typeof(item.value) = 'number'
       AND abs((item.value #>> '{}')::numeric) > 1.7976931348623157e308::numeric
  ) THEN
    RAISE EXCEPTION 'Food log nutrition snapshot exceeds portable JSON limits.' USING ERRCODE = '22023';
  END IF;
  RETURN p_value;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_food_log_snapshot_object(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
COMMENT ON FUNCTION private.saker_food_log_snapshot_object(jsonb) IS
  'NUT-03a: validates a legacy food_logs nutrition snapshot object (closed 13-key set) or returns NULL.';

CREATE OR REPLACE FUNCTION public._insert_food_log_from_json(
  p_user_id uuid,
  p_entry jsonb,
  p_logged_at timestamptz
) RETURNS public.food_logs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  _row public.food_logs%ROWTYPE;
  _food_name text := COALESCE(NULLIF(trim(p_entry->>'food_name'), ''), 'Unknown');
  _source text := COALESCE(NULLIF(trim(p_entry->>'log_source'), ''), 'manual');
  _serving_description text := left(NULLIF(trim(p_entry->>'serving_description'), ''), 200);
  _serving_basis text := COALESCE(p_entry->>'serving_basis', 'serving');
  _nutrition_per_100g jsonb;
  _serving_nutrition jsonb;
  _image_url text := NULLIF(trim(p_entry->>'image_front_small_url'), '');
  _is_verified boolean;
BEGIN
  IF _serving_basis NOT IN ('serving', 'per_100g') THEN
    RAISE EXCEPTION 'Unsupported food log serving basis.' USING ERRCODE = '22023';
  END IF;
  _nutrition_per_100g := private.saker_food_log_snapshot_object(p_entry->'nutrition_per_100g');
  _serving_nutrition := private.saker_food_log_snapshot_object(p_entry->'serving_nutrition');
  IF _image_url IS NOT NULL
     AND (length(_image_url) > 500 OR lower(_image_url) NOT LIKE 'https://%') THEN
    _image_url := NULL;
  END IF;
  IF COALESCE(jsonb_typeof(p_entry->'is_verified'), 'null') NOT IN ('boolean', 'null') THEN
    RAISE EXCEPTION 'Food log is_verified must be a boolean.' USING ERRCODE = '22023';
  END IF;
  _is_verified := (p_entry->>'is_verified')::boolean;

  BEGIN
    INSERT INTO public.food_logs (
      user_id,
      food_name,
      calories,
      protein_g,
      carbs_g,
      fat_g,
      fiber_g,
      sugar_g,
      added_sugar_g,
      iron_g,
      vitamin_d_g,
      calcium_g,
      magnesium_g,
      potassium_g,
      vitamin_b12_g,
      caffeine_g,
      vitamin_a_g,
      b1_thiamine_g,
      b2_riboflavin_g,
      b3_niacin_g,
      b5_pantothenic_acid_g,
      b6_pyridoxine_g,
      b7_biotin_g,
      b9_folate_g,
      vitamin_c_g,
      vitamin_e_g,
      vitamin_k_g,
      chloride_g,
      cholesterol_g,
      choline_g,
      chromium_g,
      copper_g,
      fat_unsaturated_g,
      fat_monounsaturated_g,
      fat_polyunsaturated_g,
      fat_saturated_g,
      fat_trans_monoenoic_g,
      iodine_g,
      manganese_g,
      molybdenum_g,
      phosphorus_g,
      selenium_g,
      sodium_g,
      water_g,
      zinc_g,
      barcode,
      brand,
      serving_size_g,
      quantity,
      quantity_unit,
      nutriscore_grade,
      nova_group,
      log_source,
      logged_at,
      icon_category,
      serving_description,
      serving_basis,
      nutrition_per_100g,
      serving_nutrition,
      image_front_small_url,
      is_verified
    )
    VALUES (
      p_user_id,
      _food_name,
      COALESCE((p_entry->>'calories')::double precision, 0),
      COALESCE((p_entry->>'protein_g')::double precision, 0),
      COALESCE((p_entry->>'carbs_g')::double precision, 0),
      COALESCE((p_entry->>'fat_g')::double precision, 0),
      (p_entry->>'fiber_g')::double precision,
      (p_entry->>'sugar_g')::double precision,
      (p_entry->>'added_sugar_g')::double precision,
      (p_entry->>'iron_g')::double precision,
      (p_entry->>'vitamin_d_g')::double precision,
      (p_entry->>'calcium_g')::double precision,
      (p_entry->>'magnesium_g')::double precision,
      (p_entry->>'potassium_g')::double precision,
      (p_entry->>'vitamin_b12_g')::double precision,
      (p_entry->>'caffeine_g')::double precision,
      (p_entry->>'vitamin_a_g')::double precision,
      (p_entry->>'b1_thiamine_g')::double precision,
      (p_entry->>'b2_riboflavin_g')::double precision,
      (p_entry->>'b3_niacin_g')::double precision,
      (p_entry->>'b5_pantothenic_acid_g')::double precision,
      (p_entry->>'b6_pyridoxine_g')::double precision,
      (p_entry->>'b7_biotin_g')::double precision,
      (p_entry->>'b9_folate_g')::double precision,
      (p_entry->>'vitamin_c_g')::double precision,
      (p_entry->>'vitamin_e_g')::double precision,
      (p_entry->>'vitamin_k_g')::double precision,
      (p_entry->>'chloride_g')::double precision,
      (p_entry->>'cholesterol_g')::double precision,
      (p_entry->>'choline_g')::double precision,
      (p_entry->>'chromium_g')::double precision,
      (p_entry->>'copper_g')::double precision,
      (p_entry->>'fat_unsaturated_g')::double precision,
      (p_entry->>'fat_monounsaturated_g')::double precision,
      (p_entry->>'fat_polyunsaturated_g')::double precision,
      (p_entry->>'fat_saturated_g')::double precision,
      (p_entry->>'fat_trans_monoenoic_g')::double precision,
      (p_entry->>'iodine_g')::double precision,
      (p_entry->>'manganese_g')::double precision,
      (p_entry->>'molybdenum_g')::double precision,
      (p_entry->>'phosphorus_g')::double precision,
      (p_entry->>'selenium_g')::double precision,
      (p_entry->>'sodium_g')::double precision,
      (p_entry->>'water_g')::double precision,
      (p_entry->>'zinc_g')::double precision,
      NULLIF(p_entry->>'barcode', ''),
      NULLIF(p_entry->>'brand', ''),
      (p_entry->>'serving_size_g')::double precision,
      COALESCE((p_entry->>'quantity')::double precision, 1.0),
      COALESCE(NULLIF(p_entry->>'quantity_unit', ''), 'serving'),
      NULLIF(p_entry->>'nutriscore_grade', ''),
      (p_entry->>'nova_group')::integer,
      _source,
      p_logged_at,
      (p_entry->>'icon_category')::integer,
      _serving_description,
      _serving_basis,
      _nutrition_per_100g,
      _serving_nutrition,
      _image_url,
      _is_verified
    )
    RETURNING * INTO _row;
  EXCEPTION
    WHEN unique_violation THEN
      IF _source NOT IN ('health_connect', 'apple_health') THEN
        RAISE;
      END IF;

      SELECT *
        INTO _row
        FROM public.food_logs fl
       WHERE fl.user_id = p_user_id
         AND fl.food_name = _food_name
         AND fl.logged_at = p_logged_at
         AND fl.log_source = _source
       ORDER BY fl.id DESC
       LIMIT 1;

      IF _row.id IS NULL THEN
        RAISE;
      END IF;
  END;

  RETURN _row;
END;
$function$;

-- Internal helper: only the SECURITY DEFINER callers insert_food_log_entry and
-- log_food_with_fast_handling (owner postgres) reach it. Same ACL as before.
REVOKE ALL ON FUNCTION public._insert_food_log_from_json(uuid, jsonb, timestamptz)
  FROM PUBLIC, anon, authenticated, saker_semantic;
GRANT EXECUTE ON FUNCTION public._insert_food_log_from_json(uuid, jsonb, timestamptz) TO service_role;
COMMENT ON FUNCTION public._insert_food_log_from_json(uuid, jsonb, timestamptz) IS
  'Legacy food log insert behind insert_food_log_entry and log_food_with_fast_handling. Since 20261108120000 it keeps the six serving snapshot columns; an omitted serving_basis means ''serving''. Rows written earlier are not rewritten and keep ''per_100g''.';

NOTIFY pgrst, 'reload schema';
COMMIT;
