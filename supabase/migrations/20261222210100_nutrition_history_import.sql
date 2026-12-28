-- Food history from Cronometer and MyFitnessPal (saker.fit/migrate).
--
-- import_macrofactor_logs stays as it is: macros only, always at noon, always labelled
-- macrofactor_import. These two files hold more, and their entries should say where they came
-- from, so they get their own function with the same guarantees: the signed-in owner only, the
-- whole batch or nothing, the P9A lock order, the nutrition_import rate limit and the
-- content/occurrence receipts that make a second import of the same file add nothing.
--
-- What is new per row:
--   * log_time (HH:MM, optional): the time in the file, or the usual time of the meal the row
--     belongs to, which the website works out. Without it the entry lands at noon. The app groups
--     entries into meals by their time.
--   * serving_description: the amount as the file wrote it ("1.00 cup"). Values are for the whole
--     amount, so quantity is always 1 serving.
--   * The other nutrients a file lists, in grams like the food_logs columns. A nutrient that is
--     not in the file is left empty, never written as 0.
--
-- The 500 entries a day limit is for logging by hand, so it leaves these imports out, like the
-- MacroFactor one.
--
-- Undo: drop the function and put _food_log_counts_toward_daily_limit back without the two sources. Imported entries are ordinary food_logs rows the owner can delete.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.import_nutrition_logs(
  p_expected_user_id uuid,
  p_source text,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
SET lock_timeout = '3s'
AS $function$
DECLARE
  v_caller uuid := private.saker_sync_require_caller();
  c_required constant text[] := ARRAY[
    'log_date', 'food_name', 'calories', 'protein_g', 'carbs_g', 'fat_g', '_occurrence'];
  c_nutrients constant text[] := ARRAY[
    'fiber_g', 'sugar_g', 'added_sugar_g', 'sodium_g', 'potassium_g', 'calcium_g', 'iron_g',
    'magnesium_g', 'zinc_g', 'phosphorus_g', 'copper_g', 'manganese_g', 'selenium_g',
    'iodine_g', 'chromium_g', 'molybdenum_g', 'chloride_g', 'cholesterol_g', 'choline_g',
    'caffeine_g', 'water_g', 'fat_saturated_g', 'fat_unsaturated_g', 'fat_monounsaturated_g',
    'fat_polyunsaturated_g', 'fat_trans_monoenoic_g', 'vitamin_a_g', 'vitamin_c_g',
    'vitamin_d_g', 'vitamin_e_g', 'vitamin_k_g', 'b1_thiamine_g', 'b2_riboflavin_g',
    'b3_niacin_g', 'b5_pantothenic_acid_g', 'b6_pyridoxine_g', 'b7_biotin_g', 'b9_folate_g',
    'vitamin_b12_g'];
  v_rules jsonb := '{"log_date":"date","log_time":"string?","food_name":"string","serving_description":"string?","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","_occurrence":"integer"}';
  v_log_source text;
  v_zone text;
  v_item jsonb;
  v_row jsonb;
  v_prepared jsonb := '[]'::jsonb;
  v_day date;
  v_clock text;
  v_occurrence integer;
  v_digest bytea;
  v_stamp timestamptz;
  v_food_id bigint;
  v_inserted integer := 0;
  v_duplicates integer := 0;
BEGIN
  IF v_caller IS DISTINCT FROM p_expected_user_id
    OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'The import account changed.' USING ERRCODE = '42501';
  END IF;
  v_log_source := CASE p_source
    WHEN 'cronometer' THEN 'cronometer_import'
    WHEN 'myfitnesspal' THEN 'myfitnesspal_import'
  END;
  IF v_log_source IS NULL THEN
    RAISE EXCEPTION 'Unsupported import source.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500
    OR octet_length(p_rows::text) > 1048576 THEN
    RAISE EXCEPTION 'Reduce the import batch.' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(nullif(timezone, ''), 'UTC') INTO v_zone
    FROM public.user_profiles WHERE id = v_caller;
  v_zone := coalesce(v_zone, 'UTC');
  IF NOT EXISTS (SELECT 1 FROM private.timezone_names WHERE name = v_zone) THEN
    RAISE EXCEPTION 'Update the account timezone before importing.' USING ERRCODE = '22023';
  END IF;
  SELECT v_rules || jsonb_object_agg(nutrient, 'number?') INTO v_rules
    FROM unnest(c_nutrients) AS nutrient;

  -- Validated and normalized before the rate token and the table locks (DBF4-02).
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    PERFORM private.saker_nutrition_fields(v_item, v_rules, c_required);
    v_day := (v_item ->> 'log_date')::date;
    v_clock := coalesce(v_item ->> 'log_time', '12:00');
    v_occurrence := (v_item ->> '_occurrence')::integer;
    IF v_day < DATE '1970-01-01'
      OR v_day > (clock_timestamp() AT TIME ZONE v_zone)::date
      OR v_clock !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR length(btrim(v_item ->> 'food_name')) NOT BETWEEN 1 AND 200
      OR length(btrim(coalesce(v_item ->> 'serving_description', ''))) > 100
      OR v_occurrence NOT BETWEEN 1 AND 1000000
      OR (v_item ->> 'calories')::numeric NOT BETWEEN 0 AND 10000
      OR (v_item ->> 'protein_g')::numeric NOT BETWEEN 0 AND 1000
      OR (v_item ->> 'carbs_g')::numeric NOT BETWEEN 0 AND 1000
      OR (v_item ->> 'fat_g')::numeric NOT BETWEEN 0 AND 1000
      OR EXISTS (SELECT 1 FROM unnest(c_nutrients) AS nutrient
                  WHERE (v_item ->> nutrient)::numeric NOT BETWEEN 0 AND 100000) THEN
      RAISE EXCEPTION 'Invalid historical nutrition row.' USING ERRCODE = '22023';
    END IF;
    v_row := jsonb_strip_nulls(v_item - '_occurrence') || jsonb_build_object(
      'source', p_source,
      'log_time', v_clock,
      'food_name', btrim(v_item ->> 'food_name'),
      'serving_description', nullif(btrim(coalesce(v_item ->> 'serving_description', '')), ''));
    v_prepared := v_prepared || jsonb_build_array(
      jsonb_build_object('row', v_row, 'occurrence', v_occurrence));
  END LOOP;

  PERFORM private.saker_take_lock_rate_token('nutrition_import');
  PERFORM private.saker_sync_lock_account(v_caller);
  -- The canonical nutrition barrier, as in import_macrofactor_logs.
  LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods,
    public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins,
    public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients,
    public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_catalog.set_config('lock_timeout', '0', true);
  INSERT INTO private.sync_streams (user_id, domain) VALUES (v_caller, 'nutrition')
    ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams
    WHERE user_id = v_caller AND domain = 'nutrition' FOR UPDATE;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_prepared) LOOP
    v_row := v_item -> 'row';
    v_occurrence := (v_item ->> 'occurrence')::integer;
    v_digest := extensions.digest(convert_to(v_row::text, 'UTF8'), 'sha256');
    INSERT INTO private.history_nutrition_import_receipts (user_id, row_digest, occurrence)
      VALUES (v_caller, v_digest, v_occurrence) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      v_duplicates := v_duplicates + 1;
      CONTINUE;
    END IF;
    v_stamp := ((v_row ->> 'log_date')::date + (v_row ->> 'log_time')::time) AT TIME ZONE v_zone;
    -- Entries of the same minute keep the order of the file.
    SELECT v_stamp + count(*) * interval '1 microsecond' INTO v_stamp
      FROM public.food_logs
     WHERE user_id = v_caller AND log_source = v_log_source
       AND logged_at >= v_stamp AND logged_at < v_stamp + interval '1 second';
    INSERT INTO public.food_logs (
      user_id, food_name, calories, protein_g, carbs_g, fat_g,
      quantity, quantity_unit, serving_basis, serving_description, log_source, logged_at,
      fiber_g, sugar_g, added_sugar_g, sodium_g, potassium_g, calcium_g, iron_g, magnesium_g,
      zinc_g, phosphorus_g, copper_g, manganese_g, selenium_g, iodine_g, chromium_g,
      molybdenum_g, chloride_g, cholesterol_g, choline_g, caffeine_g, water_g, fat_saturated_g,
      fat_unsaturated_g, fat_monounsaturated_g, fat_polyunsaturated_g, fat_trans_monoenoic_g,
      vitamin_a_g, vitamin_c_g, vitamin_d_g, vitamin_e_g, vitamin_k_g, b1_thiamine_g,
      b2_riboflavin_g, b3_niacin_g, b5_pantothenic_acid_g, b6_pyridoxine_g, b7_biotin_g,
      b9_folate_g, vitamin_b12_g)
    VALUES (
      v_caller, v_row ->> 'food_name', (v_row ->> 'calories')::float8,
      (v_row ->> 'protein_g')::float8, (v_row ->> 'carbs_g')::float8, (v_row ->> 'fat_g')::float8,
      1, 'serving', 'serving', v_row ->> 'serving_description', v_log_source, v_stamp,
      (v_row->>'fiber_g')::float8, (v_row->>'sugar_g')::float8,
      (v_row->>'added_sugar_g')::float8, (v_row->>'sodium_g')::float8,
      (v_row->>'potassium_g')::float8, (v_row->>'calcium_g')::float8,
      (v_row->>'iron_g')::float8, (v_row->>'magnesium_g')::float8, (v_row->>'zinc_g')::float8,
      (v_row->>'phosphorus_g')::float8, (v_row->>'copper_g')::float8,
      (v_row->>'manganese_g')::float8, (v_row->>'selenium_g')::float8,
      (v_row->>'iodine_g')::float8, (v_row->>'chromium_g')::float8,
      (v_row->>'molybdenum_g')::float8, (v_row->>'chloride_g')::float8,
      (v_row->>'cholesterol_g')::float8, (v_row->>'choline_g')::float8,
      (v_row->>'caffeine_g')::float8, (v_row->>'water_g')::float8,
      (v_row->>'fat_saturated_g')::float8, (v_row->>'fat_unsaturated_g')::float8,
      (v_row->>'fat_monounsaturated_g')::float8, (v_row->>'fat_polyunsaturated_g')::float8,
      (v_row->>'fat_trans_monoenoic_g')::float8, (v_row->>'vitamin_a_g')::float8,
      (v_row->>'vitamin_c_g')::float8, (v_row->>'vitamin_d_g')::float8,
      (v_row->>'vitamin_e_g')::float8, (v_row->>'vitamin_k_g')::float8,
      (v_row->>'b1_thiamine_g')::float8, (v_row->>'b2_riboflavin_g')::float8,
      (v_row->>'b3_niacin_g')::float8, (v_row->>'b5_pantothenic_acid_g')::float8,
      (v_row->>'b6_pyridoxine_g')::float8, (v_row->>'b7_biotin_g')::float8,
      (v_row->>'b9_folate_g')::float8, (v_row->>'vitamin_b12_g')::float8)
    RETURNING id INTO v_food_id;
    UPDATE private.history_nutrition_import_receipts SET food_log_id = v_food_id
     WHERE user_id = v_caller AND row_digest = v_digest AND occurrence = v_occurrence;
    v_inserted := v_inserted + 1;
  END LOOP;
  RETURN jsonb_build_object('inserted', v_inserted, 'duplicates', v_duplicates);
END;
$function$;

COMMENT ON FUNCTION public.import_nutrition_logs(uuid, text, jsonb) IS
  'Owner-only food history import for Cronometer and MyFitnessPal exports read by saker.fit/migrate. '
  'Up to 500 rows, all or nothing; importing the same rows again adds nothing.';

CREATE OR REPLACE FUNCTION public._food_log_counts_toward_daily_limit(p_log_source text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT COALESCE(NULLIF(trim(lower(p_log_source)), ''), 'manual')
         NOT IN ('health_connect', 'apple_health', 'macrofactor_import',
                 'cronometer_import', 'myfitnesspal_import');
$function$;

REVOKE ALL ON FUNCTION public.import_nutrition_logs(uuid, text, jsonb)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.import_nutrition_logs(uuid, text, jsonb) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
