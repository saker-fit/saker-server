-- Wave 2, package A, item F (audit P1-S6): a client can never change what
-- another user sees for an existing barcode in the shared food cache.
--
-- Before: upsert_food_cache and contribute_food_to_cache overwrote the name,
-- brand, macros and image of any existing barcode once the row was a day
-- old, the daily cap counted inserts only, and barcode scans read this
-- table before Open Food Facts.
--
-- After:
--   1. A BEFORE UPDATE trigger, private.saker_food_cache_write_guard, refuses
--      (42501) any update in an end-user request (JWT role authenticated)
--      unless the row was created by that user, is not verified and not
--      quarantined, and the update leaves created_by, created_at, barcode,
--      is_verified, is_quarantined and is_manual_contribution alone. One
--      exception keeps auto-quarantine working: an update that only sets
--      is_quarantined from false to true (public._auto_quarantine_food,
--      fired by another user's flag) is allowed. Service role, jobs without
--      a JWT and the owner are not affected.
--   2. Owner refreshes count toward the same daily cap as inserts (50 per
--      day): the guard records each refresh in private.social_rate_events
--      (action food_cache_update) and refuses at the cap with the existing
--      message 'Daily global contribution limit reached.'; the insert cap
--      trigger (_enforce_food_cache_daily_limit, latest: baseline) now adds
--      those refreshes to its count of rows created in the last day.
--   3. upsert_food_cache (latest: 20261111160000_backend_write_path_hardening)
--      and contribute_food_to_cache (latest: baseline) only attempt the
--      ON CONFLICT update for the caller's own unverified, unquarantined row,
--      so another user's barcode is left untouched without an error.
--      upsert_food_cache keeps its signature and its quiet stop at the cap,
--      and now drops an image URL that is not on an Open Food Facts image
--      host (the food is still cached, without a picture).
--   4. food_cache.image_url must match
--      ^https://(images|static)\.openfoodfacts\.(org|net)/ (check constraint
--      food_cache_image_url_host, insert and update). All 1,538 production
--      rows already matched (read-only check, 2026-11-14); added NOT VALID,
--      then validated.
--   5. authenticated keeps only SELECT on food_cache (the app reads it and
--      writes through the two RPCs above). DELETE, TRUNCATE, REFERENCES,
--      TRIGGER and MAINTAIN are revoked. anon has no privileges.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.food_cache
  DROP CONSTRAINT IF EXISTS food_cache_image_url_host;
ALTER TABLE public.food_cache
  ADD CONSTRAINT food_cache_image_url_host
  CHECK (
    image_url IS NULL
    OR image_url ~ '^https://(images|static)\.openfoodfacts\.(org|net)/'
  )
  NOT VALID;
ALTER TABLE public.food_cache
  VALIDATE CONSTRAINT food_cache_image_url_host;

COMMENT ON CONSTRAINT food_cache_image_url_host ON public.food_cache IS
  'Shared food images come only from the Open Food Facts image hosts.';

-- Refreshes of the caller's own rows in the last day.
CREATE OR REPLACE FUNCTION private.saker_food_cache_update_count(p_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT count(*)::integer
    FROM private.social_rate_events e
   WHERE e.user_id = p_user_id
     AND e.action = 'food_cache_update'
     AND e.created_at > now() - interval '1 day';
$$;

REVOKE ALL ON FUNCTION private.saker_food_cache_update_count(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.saker_food_cache_write_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _uid uuid := auth.uid();
  _count integer;
BEGIN
  IF coalesce(auth.role(), '') <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  -- Auto-quarantine from another user's flag: only is_quarantined changes,
  -- and only from false to true.
  IF (to_jsonb(NEW) - 'is_quarantined') = (to_jsonb(OLD) - 'is_quarantined')
     AND (NEW.is_quarantined OR NOT OLD.is_quarantined) THEN
    RETURN NEW;
  END IF;

  IF _uid IS NULL
     OR OLD.created_by IS DISTINCT FROM _uid
     OR OLD.is_verified
     OR OLD.is_quarantined
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.barcode IS DISTINCT FROM OLD.barcode
     OR NEW.is_verified IS DISTINCT FROM OLD.is_verified
     OR NEW.is_quarantined IS DISTINCT FROM OLD.is_quarantined
     OR NEW.is_manual_contribution IS DISTINCT FROM OLD.is_manual_contribution
  THEN
    RAISE EXCEPTION 'Only the contributor can change this shared food entry.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('saker_food_cache_daily_cap'),
    pg_catalog.hashtext(_uid::text)
  );

  SELECT (
           SELECT count(*)::integer
             FROM public.food_cache fc
            WHERE fc.created_by = _uid
              AND fc.created_at > now() - interval '1 day'
         )
       + private.saker_food_cache_update_count(_uid)
    INTO _count;

  IF _count >= 50 THEN
    RAISE EXCEPTION 'Daily global contribution limit reached.';
  END IF;

  INSERT INTO private.social_rate_events (user_id, action, subject_id)
  VALUES (_uid, 'food_cache_update', NULL);

  PERFORM private.saker_prune_social_rate_events(_uid, 'food_cache_update');
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.saker_food_cache_write_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS saker_food_cache_write_guard ON public.food_cache;
CREATE TRIGGER saker_food_cache_write_guard
  BEFORE UPDATE ON public.food_cache
  FOR EACH ROW EXECUTE FUNCTION private.saker_food_cache_write_guard();

CREATE OR REPLACE FUNCTION public._enforce_food_cache_daily_limit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _count INT;
BEGIN
  -- Skip rate-limiting for service_role and for system-level cache writes
  -- (the upsert_food_cache RPC sets this flag)
  IF (auth.jwt() ->> 'role') != 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF current_setting('app.bypass_cache_limit', true) = 'on' THEN
    NEW.created_by := auth.uid();
    RETURN NEW;
  END IF;

  -- Stamp the contributor
  NEW.created_by := auth.uid();

  -- Inserts and owner refreshes share one daily cap (wave 2, P1-S6).
  PERFORM pg_advisory_xact_lock(
    hashtext('saker_food_cache_daily_cap'),
    hashtext(auth.uid()::text)
  );
  SELECT (
           SELECT count(*)::int
             FROM food_cache
            WHERE created_by = auth.uid()
              AND created_at > now() - interval '1 day'
         )
       + private.saker_food_cache_update_count(auth.uid())
    INTO _count;

  IF _count >= 50 THEN
    RAISE EXCEPTION 'Daily global contribution limit reached.';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_food_cache(items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  item jsonb;
  cats text[];
  v_barcode text;
  v_name text;
  v_brand text;
  v_image_url text;
  v_nova_group integer;
  v_nutriscore_grade text;
  v_calories_100g double precision;
  v_protein_100g double precision;
  v_carbs_100g double precision;
  v_fat_100g double precision;
  v_fiber_100g double precision;
  v_sodium_100g double precision;
  v_potassium_100g double precision;
  v_iron_100g double precision;
  v_calcium_100g double precision;
  v_sugar_100g double precision;
  v_added_sugar_100g double precision;
  v_magnesium_100g double precision;
  v_vitamin_d_100g double precision;
  v_vitamin_b12_100g double precision;
  v_serving_size_g double precision;
  v_serving_description text;
  v_serving_basis text;
  v_serving_nutrition jsonb;
  computed_calories double precision;
  v_cap_reached boolean := false;
BEGIN
  FOR item IN SELECT * FROM jsonb_array_elements(items)
  LOOP
    BEGIN
      cats := null;
      v_barcode := nullif(trim(item->>'barcode'), '');
      v_name := nullif(trim(item->>'name'), '');
      v_brand := nullif(trim(item->>'brand'), '');
      v_image_url := nullif(trim(item->>'image_url'), '');
      -- Only Open Food Facts image hosts (wave 2, P1-S6). Any other URL
      -- is dropped so the food is still cached, without a picture.
      IF v_image_url IS NOT NULL
         AND v_image_url !~ '^https://(images|static)\.openfoodfacts\.(org|net)/' THEN
        v_image_url := NULL;
      END IF;
      v_nova_group := nullif(item->>'nova_group', '')::integer;
      v_nutriscore_grade := lower(nullif(trim(item->>'nutriscore_grade'), ''));
      v_calories_100g := nullif(item->>'calories_100g', '')::double precision;
      v_protein_100g := nullif(item->>'protein_100g', '')::double precision;
      v_carbs_100g := nullif(item->>'carbs_100g', '')::double precision;
      v_fat_100g := nullif(item->>'fat_100g', '')::double precision;
      v_fiber_100g := nullif(item->>'fiber_100g', '')::double precision;
      v_sodium_100g := nullif(item->>'sodium_100g', '')::double precision;
      v_potassium_100g := nullif(item->>'potassium_100g', '')::double precision;
      v_iron_100g := nullif(item->>'iron_100g', '')::double precision;
      v_calcium_100g := nullif(item->>'calcium_100g', '')::double precision;
      v_sugar_100g := nullif(item->>'sugar_100g', '')::double precision;
      v_added_sugar_100g := nullif(item->>'added_sugar_100g', '')::double precision;
      v_magnesium_100g := nullif(item->>'magnesium_100g', '')::double precision;
      v_vitamin_d_100g := nullif(item->>'vitamin_d_100g', '')::double precision;
      v_vitamin_b12_100g := nullif(item->>'vitamin_b12_100g', '')::double precision;
      v_serving_size_g := nullif(item->>'serving_size_g', '')::double precision;
      v_serving_description := nullif(item->>'serving_description', '');
      v_serving_basis := CASE lower(nullif(trim(item->>'serving_basis'), ''))
        WHEN 'serving' THEN 'serving'
        ELSE 'per_100g'
      END;
      v_serving_nutrition := CASE
        WHEN item ? 'serving_nutrition'
         AND jsonb_typeof(item->'serving_nutrition') = 'object'
         AND item->'serving_nutrition' <> '{}'::jsonb
        THEN item->'serving_nutrition'
        ELSE NULL
      END;

      IF item->'off_categories' IS NOT NULL
         AND jsonb_typeof(item->'off_categories') = 'array' THEN
        SELECT array_agg(elem)
          INTO cats
          FROM jsonb_array_elements_text(item->'off_categories') AS elem;
      END IF;

      IF v_barcode IS NULL OR v_name IS NULL THEN
        CONTINUE;
      END IF;
      IF char_length(v_name) > 100 THEN
        CONTINUE;
      END IF;
      IF v_brand IS NOT NULL AND char_length(v_brand) > 50 THEN
        CONTINUE;
      END IF;
      IF v_nova_group IS NOT NULL AND (v_nova_group < 1 OR v_nova_group > 4) THEN
        CONTINUE;
      END IF;
      IF v_nutriscore_grade IS NOT NULL
         AND v_nutriscore_grade NOT IN ('a', 'b', 'c', 'd', 'e') THEN
        CONTINUE;
      END IF;
      IF v_calories_100g IS NOT NULL
         AND (v_calories_100g < 0 OR v_calories_100g > 902) THEN
        CONTINUE;
      END IF;
      IF v_protein_100g IS NOT NULL
         AND (v_protein_100g < 0 OR v_protein_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_carbs_100g IS NOT NULL
         AND (v_carbs_100g < 0 OR v_carbs_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_fat_100g IS NOT NULL
         AND (v_fat_100g < 0 OR v_fat_100g > 100) THEN
        CONTINUE;
      END IF;
      IF v_fiber_100g IS NOT NULL
         AND (v_fiber_100g < 0 OR v_fiber_100g > 100) THEN
        CONTINUE;
      END IF;

      IF v_calories_100g IS NOT NULL
         AND v_protein_100g IS NOT NULL
         AND v_carbs_100g IS NOT NULL
         AND v_fat_100g IS NOT NULL THEN
        computed_calories :=
          v_protein_100g * 4 + v_carbs_100g * 4 + v_fat_100g * 9;
        IF v_calories_100g < computed_calories * 0.8 - 5
           OR v_calories_100g > computed_calories * 1.2 + 5 THEN
          CONTINUE;
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
        FROM public.food_cache
        WHERE barcode = v_barcode
          AND is_quarantined = true
      ) THEN
        CONTINUE;
      END IF;

      INSERT INTO public.food_cache (
        barcode, name, brand, image_url,
        nova_group, nutriscore_grade,
        calories_100g, protein_100g, carbs_100g, fat_100g, fiber_100g,
        sodium_100g, potassium_100g, iron_100g, calcium_100g,
        sugar_100g, added_sugar_100g, magnesium_100g, vitamin_d_100g,
        vitamin_b12_100g, serving_size_g, serving_description,
        serving_basis, serving_nutrition, off_categories, last_synced
      ) VALUES (
        v_barcode, v_name, v_brand, v_image_url,
        v_nova_group, v_nutriscore_grade,
        v_calories_100g, v_protein_100g, v_carbs_100g, v_fat_100g,
        v_fiber_100g, v_sodium_100g, v_potassium_100g, v_iron_100g,
        v_calcium_100g, v_sugar_100g, v_added_sugar_100g, v_magnesium_100g,
        v_vitamin_d_100g, v_vitamin_b12_100g, v_serving_size_g,
        v_serving_description, v_serving_basis, v_serving_nutrition, cats, now()
      )
      ON CONFLICT (barcode) DO UPDATE SET
        name = EXCLUDED.name,
        brand = EXCLUDED.brand,
        image_url = EXCLUDED.image_url,
        nova_group = EXCLUDED.nova_group,
        nutriscore_grade = EXCLUDED.nutriscore_grade,
        calories_100g = EXCLUDED.calories_100g,
        protein_100g = EXCLUDED.protein_100g,
        carbs_100g = EXCLUDED.carbs_100g,
        fat_100g = EXCLUDED.fat_100g,
        fiber_100g = EXCLUDED.fiber_100g,
        sodium_100g = EXCLUDED.sodium_100g,
        potassium_100g = EXCLUDED.potassium_100g,
        iron_100g = EXCLUDED.iron_100g,
        calcium_100g = EXCLUDED.calcium_100g,
        sugar_100g = EXCLUDED.sugar_100g,
        added_sugar_100g = EXCLUDED.added_sugar_100g,
        magnesium_100g = EXCLUDED.magnesium_100g,
        vitamin_d_100g = EXCLUDED.vitamin_d_100g,
        vitamin_b12_100g = EXCLUDED.vitamin_b12_100g,
        serving_size_g = EXCLUDED.serving_size_g,
        serving_description = EXCLUDED.serving_description,
        serving_basis = EXCLUDED.serving_basis,
        serving_nutrition = EXCLUDED.serving_nutrition,
        off_categories = EXCLUDED.off_categories,
        last_synced = now()
      WHERE food_cache.last_synced < now() - interval '1 day'
        AND food_cache.is_quarantined = false
        -- Only the contributor may refresh an unverified row (wave 2,
        -- P1-S6); anyone else's existing row is left untouched, quietly.
        AND food_cache.created_by = auth.uid()
        AND food_cache.is_verified = false;
    EXCEPTION
      WHEN check_violation OR invalid_text_representation
        OR numeric_value_out_of_range THEN
        CONTINUE;
      WHEN raise_exception THEN
        -- trg_food_cache_rate_limit: the caller's daily contribution cap.
        -- The cache is a best-effort shared index, so stop contributing for
        -- this call instead of failing it. Any other raised error propagates.
        IF SQLERRM = 'Daily global contribution limit reached.' THEN
          v_cap_reached := true;
        ELSE
          RAISE;
        END IF;
    END;
    EXIT WHEN v_cap_reached;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public.contribute_food_to_cache(p_barcode text, p_name text, p_brand text DEFAULT NULL::text, p_calories double precision DEFAULT NULL::double precision, p_protein_g double precision DEFAULT NULL::double precision, p_carbs_g double precision DEFAULT NULL::double precision, p_fat_g double precision DEFAULT NULL::double precision, p_serving_size_g double precision DEFAULT NULL::double precision, p_serving_description text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller    UUID := auth.uid();
  _scale     FLOAT;
  _cal_100g  FLOAT;
  _pro_100g  FLOAT;
  _carb_100g FLOAT;
  _fat_100g  FLOAT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_barcode IS NULL OR trim(p_barcode) = '' THEN
    RAISE EXCEPTION 'Barcode is required for global contribution';
  END IF;

  -- Convert per-serving to per-100g
  IF p_serving_size_g IS NOT NULL AND p_serving_size_g > 0 THEN
    _scale := 100.0 / p_serving_size_g;
  ELSE
    _scale := 1.0; -- Assume already per-100g if no serving weight
  END IF;

  _cal_100g  := COALESCE(p_calories, 0) * _scale;
  _pro_100g  := COALESCE(p_protein_g, 0) * _scale;
  _carb_100g := COALESCE(p_carbs_g, 0) * _scale;
  _fat_100g  := COALESCE(p_fat_g, 0) * _scale;

  -- Insert (or update if stale). The table-level CHECK constraints
  -- (thermodynamic, name length, etc.) will enforce data quality.
  INSERT INTO food_cache (
    barcode, name, brand,
    calories_100g, protein_100g, carbs_100g, fat_100g,
    serving_size_g, serving_description,
    created_by, created_at, last_synced
  ) VALUES (
    trim(p_barcode), trim(p_name), p_brand,
    _cal_100g, _pro_100g, _carb_100g, _fat_100g,
    p_serving_size_g, p_serving_description,
    _caller, now(), now()
  )
  ON CONFLICT (barcode) DO UPDATE SET
    name              = EXCLUDED.name,
    brand             = EXCLUDED.brand,
    calories_100g     = EXCLUDED.calories_100g,
    protein_100g      = EXCLUDED.protein_100g,
    carbs_100g        = EXCLUDED.carbs_100g,
    fat_100g          = EXCLUDED.fat_100g,
    serving_size_g    = EXCLUDED.serving_size_g,
    serving_description = EXCLUDED.serving_description,
    last_synced       = now()
  WHERE food_cache.last_synced < now() - interval '1 day'
    -- Only the contributor may change an unverified, unquarantined row
    -- (wave 2, P1-S6); an existing row of anyone else is left untouched.
    AND food_cache.created_by = _caller
    AND food_cache.is_verified = false
    AND food_cache.is_quarantined = false;

  RETURN true;
END;
$function$;

REVOKE ALL ON TABLE public.food_cache FROM authenticated;
REVOKE ALL ON TABLE public.food_cache FROM anon;
GRANT SELECT ON TABLE public.food_cache TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
