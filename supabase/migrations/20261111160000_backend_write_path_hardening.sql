-- Forward only: backend write-path hardening.
--
-- Production logs (2026-11-08 .. 2026-11-11) showed app writes failing with
-- raw Postgres errors that reached the user. Each item below fixes the root
-- cause on the server, so builds already installed stop failing without an
-- app update.
--
-- (1) Event Passport delete. soft_delete_passport_entry (v68) clears
--     passport_entry_id and sets deleted = true on the entry's passport post.
--     user_posts_integrity_guard (v79) requires passport_entry_id on every
--     post_type = 'passport' row and had no exemption for soft-deleted rows,
--     so every delete of an entry with a post raised P0001 "Passport posts
--     require passport_entry_id". sync_passport_claim_post hits the same check
--     when it retires duplicate passport posts, and delete_post could raise
--     "post_date must match" after a workout/activity date or time-zone
--     change. The guard now validates links and dates only for rows that
--     stay visible: an UPDATE whose result is deleted = true keeps only the
--     user_id rules. A restore (deleted true -> false) is validated in full.
-- (2) The soft-delete step on user_event_participations re-ran the whole
--     prepare trigger: event-instance access, metrics shape, pin limit and
--     the verification decision, so deleting an entry for an unpublished
--     event failed and a verified entry was downgraded on its way out. The
--     transition live -> deleted now keeps the stored identity and
--     verification fields and skips re-validation. All other paths are
--     unchanged from 20261111120000_progression_integrity.
-- (3) user_posts.passport_entry_id was ON DELETE SET NULL. Only passport
--     posts can carry the column (the guard rejects it on other post types),
--     so a hard delete of a participation produced an invalid live passport
--     post and the guard aborted the delete. It now cascades, matching
--     user_posts.workout_id and user_posts.activity_id.
-- (4) food_logs.chk_icon_category allowed 0..10. The app's FoodIconCategory
--     enum has had 18 values (0..17) since 2026-03-05, so logging an
--     OpenFoodFacts result categorised as nuts, seafood, legumes, condiments,
--     soup, baby food or alcohol failed with 23514. Widened to 0..17; existing
--     rows are 0..10 or NULL.
-- (5) _sync_activity_hr_zone_data_to_posts ran as the caller. authenticated
--     has no privileges on user_posts, so every Health Connect re-sync that
--     changed hr_zone_data on an activity with a post failed with 42501 and
--     the row was dropped. It is now SECURITY DEFINER with an empty
--     search_path and is scoped to the activity owner's posts.
-- (6) upsert_food_cache aborted the whole batch with P0001 "Daily global
--     contribution limit reached." once a caller passed the 50-rows-per-day
--     cap enforced by trg_food_cache_rate_limit. The cap still applies; the
--     RPC now stops inserting quietly when it is reached.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
DECLARE
  v_src text;
BEGIN
  IF to_regclass('public.user_posts') IS NULL
     OR to_regclass('public.user_event_participations') IS NULL
     OR to_regclass('public.food_logs') IS NULL
     OR to_regclass('public.food_cache') IS NULL
     OR to_regclass('public.health_activities') IS NULL
     OR to_regprocedure('public.user_posts_integrity_guard()') IS NULL
     OR to_regprocedure('public.user_event_participation_prepare()') IS NULL
     OR to_regprocedure('public._sync_activity_hr_zone_data_to_posts()') IS NULL
     OR to_regprocedure('public.upsert_food_cache(jsonb)') IS NULL
     OR to_regprocedure('public._can_use_event_instance(uuid,uuid)') IS NULL
     OR to_regprocedure('public._assert_owned_passport_entry(uuid,uuid)') IS NULL
     OR to_regprocedure('public._assert_social_account_not_suspended(uuid)') IS NULL
     OR to_regprocedure('public.health_activity_local_date(uuid,timestamp with time zone)') IS NULL
     OR to_regprocedure('private.passport_activity_match(uuid,uuid,uuid,bigint,jsonb)') IS NULL
  THEN
    RAISE EXCEPTION 'write-path hardening requires the released baseline and progression objects';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'public.user_posts_integrity_guard()'::regprocedure;
  IF position('Passport posts require passport_entry_id' IN v_src) = 0
     OR position('_assert_social_account_not_suspended' IN v_src) = 0
     OR position('health_activity_local_date' IN v_src) = 0 THEN
    RAISE EXCEPTION 'user_posts_integrity_guard is not the expected v109 definition';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'public.user_event_participation_prepare()'::regprocedure;
  IF position('passport_activity_match' IN v_src) = 0 THEN
    RAISE EXCEPTION 'user_event_participation_prepare predates 20261111120000_progression_integrity';
  END IF;

  SELECT prosrc INTO v_src FROM pg_catalog.pg_proc
   WHERE oid = 'public.upsert_food_cache(jsonb)'::regprocedure;
  IF position('serving_nutrition' IN v_src) = 0 THEN
    RAISE EXCEPTION 'upsert_food_cache is not the expected serving-basis definition';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.food_logs'::regclass
       AND conname = 'chk_icon_category'
  ) THEN
    RAISE EXCEPTION 'food_logs.chk_icon_category is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.user_posts'::regclass
       AND conname = 'user_posts_passport_entry_id_fkey'
  ) THEN
    RAISE EXCEPTION 'user_posts_passport_entry_id_fkey is missing';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_posts
     WHERE passport_entry_id IS NOT NULL AND post_type IS DISTINCT FROM 'passport'
  ) THEN
    RAISE EXCEPTION 'non-passport posts carry passport_entry_id; cascade would delete them';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- (1) user_posts_integrity_guard: soft-deleted rows keep only user_id rules
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_posts_integrity_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
DECLARE
  _linked_post_date DATE;
BEGIN
  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  -- A row that is (or stays) soft-deleted is never shown, so its links and
  -- dates are not re-validated. Deleting must always succeed even when the
  -- linked entry is being removed in the same transaction or a linked date
  -- has changed since the post was written. Restoring a post (deleted
  -- true -> false) falls through to the full check below.
  IF TG_OP = 'UPDATE' AND COALESCE(NEW.deleted, false) = true THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT'
     OR (
       TG_OP = 'UPDATE'
       AND COALESCE(OLD.deleted, false) = true
       AND COALESCE(NEW.deleted, false) = false
     ) THEN
    PERFORM public._assert_social_account_not_suspended(NEW.user_id);
  END IF;

  IF COALESCE(NEW.moderation_hidden, false) THEN
    IF NEW.moderation_hidden_reason IS NULL
       OR NEW.moderation_hidden_source IS NULL
       OR NEW.moderation_hidden_at IS NULL THEN
      RAISE EXCEPTION 'Moderation-hidden posts require reason, source, and timestamp';
    END IF;
  END IF;

  CASE COALESCE(NEW.post_type, 'daily')
    WHEN 'daily' THEN
      IF NEW.workout_id IS NOT NULL
         OR NEW.activity_id IS NOT NULL
         OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Daily posts cannot link workouts, activities, or passport entries';
      END IF;

    WHEN 'workout' THEN
      IF NEW.workout_id IS NULL THEN
        RAISE EXCEPTION 'Workout posts require workout_id';
      END IF;
      IF NEW.activity_id IS NOT NULL OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Workout posts may not link activities or passport entries';
      END IF;

      PERFORM public._assert_owned_workout(NEW.workout_id, NEW.user_id);

      SELECT (w.logged_at AT TIME ZONE 'UTC')::date
        INTO _linked_post_date
        FROM public.workouts w
       WHERE w.id = NEW.workout_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Workout post_date must match the linked workout date';
      END IF;

    WHEN 'activity' THEN
      IF NEW.activity_id IS NULL THEN
        RAISE EXCEPTION 'Activity posts require activity_id';
      END IF;
      IF NEW.workout_id IS NOT NULL OR NEW.passport_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Activity posts may not link workouts or passport entries';
      END IF;

      PERFORM public._assert_owned_activity(NEW.activity_id, NEW.user_id);

      SELECT public.health_activity_local_date(ha.user_id, ha.start_time)
        INTO _linked_post_date
        FROM public.health_activities ha
       WHERE ha.id = NEW.activity_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Activity post_date must match the linked activity date';
      END IF;

    WHEN 'passport' THEN
      IF NEW.passport_entry_id IS NULL THEN
        RAISE EXCEPTION 'Passport posts require passport_entry_id';
      END IF;
      IF NEW.workout_id IS NOT NULL OR NEW.activity_id IS NOT NULL THEN
        RAISE EXCEPTION 'Passport posts may not link workouts or activities';
      END IF;

      PERFORM public._assert_owned_passport_entry(NEW.passport_entry_id, NEW.user_id);

      SELECT ei.date
        INTO _linked_post_date
        FROM public.user_event_participations uep
        JOIN public.event_instances ei ON ei.id = uep.event_instance_id
       WHERE uep.id = NEW.passport_entry_id;

      IF NEW.post_date IS DISTINCT FROM _linked_post_date THEN
        RAISE EXCEPTION 'Passport post_date must match the linked event date';
      END IF;

    ELSE
      RAISE EXCEPTION 'Unsupported post_type: %', NEW.post_type;
  END CASE;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.user_posts_integrity_guard()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_posts_integrity_guard()
  TO service_role;

COMMENT ON FUNCTION public.user_posts_integrity_guard() IS
  'BEFORE INSERT/UPDATE guard for user_posts: owner rules always; link, '
  'ownership and post_date rules only for rows that are visible after the '
  'write (soft-deleted rows are exempt so deletes always succeed).';

-- ---------------------------------------------------------------------------
-- (2) user_event_participation_prepare: the soft-delete transition keeps the
--     stored row and skips re-validation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.user_event_participation_prepare()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _resolved_metrics_type TEXT;
  _instance_sport_key TEXT;
  _pin_count INT;
  _tagged_workout_id INT;
  _tagged_activity_id BIGINT;
  _match jsonb;
BEGIN
  NEW.metrics_payload := COALESCE(NEW.metrics_payload, '{}'::JSONB);
  NEW.metadata_payload := COALESCE(NEW.metadata_payload, '{}'::JSONB);
  NEW.tagged_workout_ids := COALESCE(NEW.tagged_workout_ids, '{}'::INT[]);
  NEW.tagged_activity_ids := COALESCE(NEW.tagged_activity_ids, '{}'::BIGINT[]);

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  -- Soft delete (live -> deleted). The entry is leaving the passport: keep
  -- its identity and stored verification exactly as they were and do not
  -- re-check event access, metrics or the pin limit, so a delete cannot fail
  -- because the event was unpublished or the rules changed since it was
  -- logged. Restoring (deleted -> live) is a normal UPDATE and is validated.
  IF TG_OP = 'UPDATE'
     AND OLD.deleted_at IS NULL
     AND NEW.deleted_at IS NOT NULL THEN
    NEW.user_id := OLD.user_id;
    NEW.event_instance_id := OLD.event_instance_id;
    NEW.sport_key := OLD.sport_key;
    NEW.metrics_type := OLD.metrics_type;
    NEW.verification_status := OLD.verification_status;
    NEW.verified_at := OLD.verified_at;
    NEW.proof_source := OLD.proof_source;
    NEW.proof_ref := OLD.proof_ref;
    RETURN NEW;
  END IF;

  IF (auth.jwt() ->> 'role') = 'authenticated' THEN
    NEW.user_id := auth.uid();
  END IF;

  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF NOT public._can_use_event_instance(NEW.user_id, NEW.event_instance_id) THEN
    RAISE EXCEPTION 'Event instance not found or not accessible';
  END IF;

  SELECT ei.sport_key
    INTO _instance_sport_key
    FROM public.event_instances AS ei
   WHERE ei.id = NEW.event_instance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event instance not found';
  END IF;

  NEW.sport_key := _instance_sport_key;

  SELECT st.metrics_type
    INTO _resolved_metrics_type
    FROM public.sport_types AS st
   WHERE st.key = NEW.sport_key;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown sport_key: %', NEW.sport_key;
  END IF;

  NEW.metrics_type := _resolved_metrics_type;

  IF jsonb_typeof(NEW.metrics_payload) <> 'object' THEN
    RAISE EXCEPTION 'metrics_payload must be a JSON object';
  END IF;

  IF jsonb_typeof(NEW.metadata_payload) <> 'object' THEN
    RAISE EXCEPTION 'metadata_payload must be a JSON object';
  END IF;

  PERFORM public._assert_owned_workout(NEW.linked_workout_id, NEW.user_id);
  PERFORM public._assert_owned_activity(NEW.linked_activity_id, NEW.user_id);

  FOREACH _tagged_workout_id IN ARRAY NEW.tagged_workout_ids LOOP
    PERFORM public._assert_owned_workout(_tagged_workout_id, NEW.user_id);
  END LOOP;

  FOREACH _tagged_activity_id IN ARRAY NEW.tagged_activity_ids LOOP
    PERFORM public._assert_owned_activity(_tagged_activity_id, NEW.user_id);
  END LOOP;

  CASE NEW.metrics_type
    WHEN 'endurance' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'endurance metrics require numeric timeSeconds and distanceMeters';
      END IF;

    WHEN 'multisport' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'segments') <> 'array' THEN
        RAISE EXCEPTION
          'multisport metrics require numeric totalTimeSeconds and array segments';
      END IF;

    WHEN 'obstacle_race' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number' THEN
        RAISE EXCEPTION 'obstacle_race metrics require numeric timeSeconds';
      END IF;
      IF NEW.metrics_payload ? 'distanceMeters'
         AND jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'obstacle_race distanceMeters must be numeric when provided';
      END IF;

    WHEN 'hyrox' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'roxzoneTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'division') <> 'string' THEN
        RAISE EXCEPTION
          'hyrox metrics require totalTimeSeconds, roxzoneTimeSeconds, and division';
      END IF;

    WHEN 'powerlifting' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'squatKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'benchKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'deadliftKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'totalKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'federation') <> 'string' THEN
        RAISE EXCEPTION
          'powerlifting metrics require squatKg, benchKg, deadliftKg, totalKg, and federation';
      END IF;

    WHEN 'generic' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'primaryLabel') <> 'string'
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryUnit') <> 'string'
         OR NOT (NEW.metrics_payload ? 'primaryValue')
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryValue') = 'null' THEN
        RAISE EXCEPTION
          'generic metrics require primaryLabel, primaryUnit, and primaryValue';
      END IF;
  END CASE;

  -- Verification is decided here, never by the client. metadata_payload.
  -- distance_source is kept as the client's own label but no longer matters.
  IF NEW.verification_status = 'rejected' THEN
    NULL; -- a rejection stands (baseline behaviour)
  ELSIF NEW.deleted_at IS NULL AND NEW.linked_activity_id IS NOT NULL THEN
    _match := private.passport_activity_match(
      NEW.user_id, NEW.id, NEW.event_instance_id,
      NEW.linked_activity_id, NEW.metrics_payload
    );
    IF coalesce((_match ->> 'matched')::boolean, false) THEN
      NEW.verification_status := 'verified';
      NEW.proof_source := 'activity_match';
      NEW.proof_ref := NEW.linked_activity_id::text;
      NEW.verified_at := CASE
        WHEN TG_OP = 'UPDATE' AND OLD.verification_status = 'verified'
          THEN coalesce(OLD.verified_at, pg_catalog.now())
        ELSE pg_catalog.now()
      END;
    ELSE
      NEW.verification_status := 'claimed';
      NEW.verified_at := NULL;
    END IF;
  ELSE
    NEW.verification_status := 'claimed';
    NEW.verified_at := NULL;
  END IF;

  IF NEW.is_pinned_highlight THEN
    -- The invoker definition ran this count under the caller's RLS, which
    -- hides soft-deleted rows from an authenticated caller (uep_select). As
    -- SECURITY DEFINER it must exclude them explicitly for that caller;
    -- privileged callers (service role, definer functions) bypassed RLS and
    -- keep counting them.
    SELECT count(*)
      INTO _pin_count
      FROM public.user_event_participations AS uep
     WHERE uep.user_id = NEW.user_id
       AND uep.is_pinned_highlight = true
       AND uep.id IS DISTINCT FROM NEW.id
       AND (uep.deleted_at IS NULL
            OR (auth.jwt() ->> 'role') IS DISTINCT FROM 'authenticated');

    IF _pin_count >= 3 THEN
      RAISE EXCEPTION 'Cannot pin more than 3 highlights';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.user_event_participation_prepare()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_event_participation_prepare()
  TO service_role;

-- ---------------------------------------------------------------------------
-- (3) Hard-deleting a participation removes its passport posts
-- ---------------------------------------------------------------------------
ALTER TABLE public.user_posts
  DROP CONSTRAINT user_posts_passport_entry_id_fkey;
ALTER TABLE public.user_posts
  ADD CONSTRAINT user_posts_passport_entry_id_fkey
  FOREIGN KEY (passport_entry_id)
  REFERENCES public.user_event_participations(id)
  ON DELETE CASCADE;

-- ---------------------------------------------------------------------------
-- (4) food_logs.icon_category covers every FoodIconCategory value (0..17)
-- ---------------------------------------------------------------------------
ALTER TABLE public.food_logs DROP CONSTRAINT chk_icon_category;
ALTER TABLE public.food_logs
  ADD CONSTRAINT chk_icon_category
  CHECK (icon_category IS NULL OR (icon_category >= 0 AND icon_category <= 17));

COMMENT ON CONSTRAINT chk_icon_category ON public.food_logs IS
  'Mirrors lib/widgets/saker_food_icons.dart FoodIconCategory (0..17). '
  'test/food_icon_category_contract_test.dart fails when the enum outgrows it.';

-- ---------------------------------------------------------------------------
-- (5) Health activity zone data reaches the owner's activity posts
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._sync_activity_hr_zone_data_to_posts()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.hr_zone_data IS NOT NULL
     AND NEW.hr_zone_data IS DISTINCT FROM OLD.hr_zone_data THEN
    UPDATE public.user_posts AS up
       SET hr_zone_data = NEW.hr_zone_data
     WHERE up.user_id = NEW.user_id
       AND up.post_type = 'activity'
       AND up.activity_id = NEW.id
       AND up.deleted = false
       AND up.hr_zone_data IS NULL;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public._sync_activity_hr_zone_data_to_posts()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sync_activity_hr_zone_data_to_posts()
  TO service_role;

-- ---------------------------------------------------------------------------
-- (6) upsert_food_cache stops quietly at the daily contribution cap
-- ---------------------------------------------------------------------------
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
        AND food_cache.is_quarantined = false;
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

REVOKE ALL ON FUNCTION public.upsert_food_cache(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_food_cache(jsonb)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
