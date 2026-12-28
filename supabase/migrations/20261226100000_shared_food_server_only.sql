-- Forward only: one person's scan no longer decides a food's numbers for everyone (OP-DB-03).
--
-- Before: the first phone to scan a barcode sent the numbers it had read, and everybody else who
-- scanned that barcode got them. Nothing checked that they came from Open Food Facts.
--
-- After: a food_cache row is shown to other people only when
--   * is_shared: Saker's own server read it from Open Food Facts (the off-text-search function, with
--     public.share_open_food_facts_foods), or Saker loaded it (restaurant foods), or
--   * is_verified: Saker approved it in /ops, also when a person submitted it for review.
-- Anything a signed-in client sends is stored for that person only. Another person does not see it, so
-- their app reads Open Food Facts itself, and the server's copy replaces the row.
--
-- App versions from before this change keep working: their rows are simply not shared.
-- Rows from before December 24, 2026 stay shared. Production had only the owner's test accounts then.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.food_cache ADD COLUMN is_shared boolean NOT NULL DEFAULT true;
COMMENT ON COLUMN public.food_cache.is_shared IS
  'Saker''s server read or loaded these numbers, so everyone sees them. False: sent by a phone, seen only by created_by until is_verified.';

UPDATE public.food_cache AS f
   SET is_shared = false
 WHERE greatest(f.created_at, f.last_synced) >= '2026-12-24 00:00:00+00'
   AND NOT EXISTS (SELECT 1 FROM public.restaurant_food_sources AS s WHERE s.food_key = f.barcode);

-- A shared row belongs to nobody. This is also what stops its first contributor from changing it:
-- upsert_food_cache, contribute_food_to_cache and the write guard all require created_by = the caller.
UPDATE public.food_cache SET created_by = NULL WHERE is_shared AND created_by IS NOT NULL;
ALTER TABLE public.food_cache
  ADD CONSTRAINT food_cache_shared_has_no_owner CHECK (NOT is_shared OR created_by IS NULL);

COMMENT ON COLUMN public.food_cache.created_by IS
  'The person whose phone sent this row; NULL for shared rows and after that account is deleted.';

CREATE FUNCTION private.saker_food_cache_private_first()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF auth.role() = 'authenticated' OR NEW.created_by IS NOT NULL THEN
    NEW.is_shared := false;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_food_cache_private_first() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER saker_food_cache_private_first
  BEFORE INSERT ON public.food_cache
  FOR EACH ROW EXECUTE FUNCTION private.saker_food_cache_private_first();

ALTER POLICY fc_select ON public.food_cache
  USING (is_shared OR is_verified OR created_by = (SELECT auth.uid()));

-- The assistant logs a food by barcode in a SECURITY DEFINER function, which row security does not
-- cover, so it gets the same rule.
DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('private.saker_change_nutrition_food(uuid,jsonb)'::regprocedure), chr(13), '');
  v_from text := 'WHERE barcode=p_payload->>''barcode'' AND NOT is_quarantined;';
  v_to text := 'WHERE barcode=p_payload->>''barcode'' AND NOT is_quarantined
      AND (is_shared OR is_verified OR created_by=p_user);';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_from, ''))) / length(v_from) <> 1 THEN
    RAISE EXCEPTION 'saker_change_nutrition_food does not have the expected shape; patch it by hand';
  END IF;
  EXECUTE replace(v_def, v_from, v_to);
END
$patch$;

-- Foods the server itself read from Open Food Facts. Each item is a food_cache row; one that breaks a
-- table rule is skipped. Rows Saker approved, corrected or that are quarantined stay as they are.
CREATE FUNCTION public.share_open_food_facts_foods(p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_item jsonb;
  v_row public.food_cache;
  v_rows integer;
  v_shared integer := 0;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'p_items must be a list of at most 100 foods.' USING ERRCODE = '22023';
  END IF;
  -- In barcode order, so two calls with the same foods cannot deadlock.
  FOR v_item IN SELECT i.value FROM jsonb_array_elements(p_items) AS i ORDER BY i.value ->> 'barcode' LOOP
    CONTINUE WHEN coalesce(v_item ->> 'barcode', '') !~ '^[0-9]{6,24}$';
    BEGIN
      v_row := jsonb_populate_record(NULL::public.food_cache, v_item);
      INSERT INTO public.food_cache AS f (
        barcode, name, brand, image_url, nova_group, nutriscore_grade,
        calories_100g, protein_100g, carbs_100g, fat_100g, fiber_100g, sodium_100g, potassium_100g,
        iron_100g, calcium_100g, sugar_100g, added_sugar_100g, magnesium_100g, vitamin_d_100g,
        vitamin_b12_100g, serving_size_g, serving_description, serving_basis, serving_nutrition,
        off_categories, created_at, last_synced, is_shared
      ) VALUES (
        v_row.barcode, v_row.name, v_row.brand, v_row.image_url, v_row.nova_group, v_row.nutriscore_grade,
        v_row.calories_100g, v_row.protein_100g, v_row.carbs_100g, v_row.fat_100g, v_row.fiber_100g,
        v_row.sodium_100g, v_row.potassium_100g, v_row.iron_100g, v_row.calcium_100g, v_row.sugar_100g,
        v_row.added_sugar_100g, v_row.magnesium_100g, v_row.vitamin_d_100g, v_row.vitamin_b12_100g,
        v_row.serving_size_g, v_row.serving_description, coalesce(v_row.serving_basis, 'per_100g'),
        v_row.serving_nutrition, v_row.off_categories, now(), now(), true
      )
      ON CONFLICT (barcode) DO UPDATE SET
        name = EXCLUDED.name, brand = EXCLUDED.brand, image_url = EXCLUDED.image_url,
        nova_group = EXCLUDED.nova_group, nutriscore_grade = EXCLUDED.nutriscore_grade,
        calories_100g = EXCLUDED.calories_100g, protein_100g = EXCLUDED.protein_100g,
        carbs_100g = EXCLUDED.carbs_100g, fat_100g = EXCLUDED.fat_100g, fiber_100g = EXCLUDED.fiber_100g,
        sodium_100g = EXCLUDED.sodium_100g, potassium_100g = EXCLUDED.potassium_100g,
        iron_100g = EXCLUDED.iron_100g, calcium_100g = EXCLUDED.calcium_100g,
        sugar_100g = EXCLUDED.sugar_100g, added_sugar_100g = EXCLUDED.added_sugar_100g,
        magnesium_100g = EXCLUDED.magnesium_100g, vitamin_d_100g = EXCLUDED.vitamin_d_100g,
        vitamin_b12_100g = EXCLUDED.vitamin_b12_100g, serving_size_g = EXCLUDED.serving_size_g,
        serving_description = EXCLUDED.serving_description, serving_basis = EXCLUDED.serving_basis,
        serving_nutrition = EXCLUDED.serving_nutrition, off_categories = EXCLUDED.off_categories,
        last_synced = now(), is_shared = true, is_manual_contribution = false, created_by = NULL
      WHERE NOT f.is_verified
        AND NOT f.is_quarantined
        AND (NOT f.is_shared OR f.last_synced < now() - interval '1 day')
        AND NOT EXISTS (SELECT 1 FROM public.food_flag_reviews AS r
                         WHERE r.barcode = f.barcode AND r.status = 'resolved');
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      v_shared := v_shared + v_rows;
    EXCEPTION
      -- raise_exception: the banned-word check on the name and brand.
      WHEN integrity_constraint_violation OR data_exception OR raise_exception THEN
        NULL;
    END;
  END LOOP;
  RETURN v_shared;
END;
$function$;
REVOKE ALL ON FUNCTION public.share_open_food_facts_foods(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.share_open_food_facts_foods(jsonb) TO service_role;
COMMENT ON FUNCTION public.share_open_food_facts_foods(jsonb) IS
  'Stores foods the off-text-search function read from Open Food Facts itself. Service role only.';

COMMIT;

NOTIFY pgrst, 'reload schema';
