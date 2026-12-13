-- Forward 31: preserve applied forward 30 and remove its deprecated role helper.
-- Service authority comes from PostgreSQL's admitted SET ROLE, never editable
-- metadata, a requested owner UUID, or the SECURITY DEFINER's current_user.
BEGIN;

CREATE OR REPLACE FUNCTION public.is_food_scan_training_allowed(
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_user_id IS NULL OR (p_user_id IS DISTINCT FROM auth.uid()
     AND current_setting('role', true) IS DISTINCT FROM 'service_role') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.internal_feature_access ifa
     WHERE ifa.user_id = p_user_id
       AND ifa.food_scan_training_enabled = true
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.prepare_food_scan_training_example_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF current_setting('role', true) = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public.is_food_scan_training_allowed(_caller) THEN
    RAISE EXCEPTION 'Food Scan Training Mode is not enabled for this account';
  END IF;

  IF NEW.user_id IS NULL THEN
    NEW.user_id := _caller;
  ELSIF NEW.user_id IS DISTINCT FROM _caller THEN
    RAISE EXCEPTION 'user_id must match auth.uid()';
  END IF;

  IF NULLIF(btrim(NEW.image_storage_path), '') IS NULL THEN
    RAISE EXCEPTION 'image_storage_path is required';
  END IF;

  IF split_part(NEW.image_storage_path, '/', 1) IS DISTINCT FROM _caller::text THEN
    RAISE EXCEPTION 'image_storage_path must be inside the caller folder';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM storage.objects object_row
     WHERE object_row.bucket_id = 'private-food-scan-training'
       AND object_row.name = NEW.image_storage_path
  ) THEN
    RAISE EXCEPTION 'uploaded image not found in private-food-scan-training bucket';
  END IF;

  IF NEW.meal_log_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.food_logs fl
        WHERE fl.id = NEW.meal_log_id
          AND fl.user_id = _caller
     ) THEN
    RAISE EXCEPTION 'meal_log_id is not owned by caller';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM unnest(COALESCE(NEW.source_food_log_ids, '{}'::BIGINT[])) AS source_id
      LEFT JOIN public.food_logs fl
        ON fl.id = source_id
       AND fl.user_id = _caller
     WHERE fl.id IS NULL
  ) THEN
    RAISE EXCEPTION 'source_food_log_ids must all belong to caller';
  END IF;

  NEW.storage_bucket_id := 'private-food-scan-training';
  NEW.upload_status := 'uploaded';
  NEW.annotation_status := 'pending_annotation';
  NEW.export_status := 'pending_export';
  NEW.export_manifest_path := NULL;
  NEW.exported_at := NULL;
  NEW.consent_internal_only := true;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.is_food_scan_training_allowed(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_food_scan_training_allowed(UUID) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.prepare_food_scan_training_example_insert() FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
