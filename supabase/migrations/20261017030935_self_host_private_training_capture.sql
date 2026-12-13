-- Disposable local self-host restoration of historical root v106, with explicit
-- caller-derived allowlist checks and controlled function paths. No production application.
-- ============================================================================
-- Forward 30 — restore omitted private training-capture contracts
-- ============================================================================
-- Purpose:
--   1. keep public release AI scan UI disabled while adding a private capture lane
--   2. store internal-only training examples tied to manual food logs
--   3. keep later export into ml/datasets/owned/... straightforward

BEGIN;

-- ────────────────────────────────────────────────────────────────────────────
-- 1. Per-user toggle on user_settings
-- ────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS food_scan_training_mode_enabled BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.user_settings.food_scan_training_mode_enabled IS
  'Hidden internal-only toggle. Enables Food Scan Training Mode capture surfaces for approved builds/testers only. Does not enable any public inference UI.';

-- ────────────────────────────────────────────────────────────────────────────
-- 2. Server-side internal access allowlist
-- ────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.internal_feature_access (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  food_scan_training_enabled BOOLEAN NOT NULL DEFAULT false,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  granted_by UUID NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  notes TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.internal_feature_access IS
  'Server-managed allowlist for hidden internal features. Client-visible build flags are not sufficient for access control.';

COMMENT ON COLUMN public.internal_feature_access.food_scan_training_enabled IS
  'When true, the user may insert/read Food Scan Training captures and upload into the private Food Scan Training bucket.';

ALTER TABLE public.internal_feature_access ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.update_internal_feature_access_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_internal_feature_access_updated_at
  ON public.internal_feature_access;

CREATE TRIGGER set_internal_feature_access_updated_at
  BEFORE UPDATE ON public.internal_feature_access
  FOR EACH ROW
  EXECUTE FUNCTION public.update_internal_feature_access_updated_at();

REVOKE ALL ON TABLE public.internal_feature_access FROM PUBLIC;
REVOKE ALL ON TABLE public.internal_feature_access FROM anon;
REVOKE ALL ON TABLE public.internal_feature_access FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.internal_feature_access TO service_role;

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
     AND auth.role() IS DISTINCT FROM 'service_role') THEN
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

COMMENT ON FUNCTION public.is_food_scan_training_allowed(UUID) IS
  'Server-side allowlist gate for internal Food Scan Training Mode.';

REVOKE ALL ON FUNCTION public.update_internal_feature_access_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_internal_feature_access_updated_at() FROM anon;
REVOKE ALL ON FUNCTION public.update_internal_feature_access_updated_at() FROM authenticated;

REVOKE ALL ON FUNCTION public.is_food_scan_training_allowed(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_food_scan_training_allowed(UUID) FROM anon;
GRANT EXECUTE ON FUNCTION public.is_food_scan_training_allowed(UUID) TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. Private bucket for captured training photos
-- ────────────────────────────────────────────────────────────────────────────

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'private-food-scan-training',
  'private-food-scan-training',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Private read own food scan training media" ON storage.objects;
  DROP POLICY IF EXISTS "Private upload own food scan training media" ON storage.objects;
  DROP POLICY IF EXISTS "Private update own food scan training media" ON storage.objects;
  DROP POLICY IF EXISTS "Private delete own food scan training media" ON storage.objects;
END $$;

CREATE POLICY "Private read own food scan training media"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND
    bucket_id = 'private-food-scan-training'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND public.is_food_scan_training_allowed(auth.uid())
  );

CREATE POLICY "Private upload own food scan training media"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND
    bucket_id = 'private-food-scan-training'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND public.is_food_scan_training_allowed(auth.uid())
  );

-- ────────────────────────────────────────────────────────────────────────────
-- 4. Training example table
-- ────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.food_scan_training_examples (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  meal_log_id BIGINT NULL REFERENCES public.food_logs(id) ON DELETE SET NULL,
  source_food_log_ids BIGINT[] NOT NULL DEFAULT '{}'::BIGINT[],
  capture_session_id TEXT NOT NULL,
  foods_logged_manually JSONB NOT NULL DEFAULT '[]'::JSONB,
  scene_tags TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  device_family TEXT NOT NULL DEFAULT 'unknown',
  device_info JSONB NOT NULL DEFAULT '{}'::JSONB,
  storage_bucket_id TEXT NOT NULL DEFAULT 'private-food-scan-training',
  image_storage_path TEXT NULL,
  upload_status TEXT NOT NULL DEFAULT 'pending_upload',
  annotation_status TEXT NOT NULL DEFAULT 'pending_annotation',
  export_status TEXT NOT NULL DEFAULT 'pending_export',
  export_manifest_path TEXT NULL,
  exported_at TIMESTAMPTZ NULL,
  consent_internal_only BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT food_scan_training_examples_foods_logged_manually_array_check
    CHECK (
      CASE
        WHEN jsonb_typeof(foods_logged_manually) = 'array'
        THEN jsonb_array_length(foods_logged_manually) > 0
        ELSE false
      END
    ),
  CONSTRAINT food_scan_training_examples_device_info_object_check
    CHECK (jsonb_typeof(device_info) = 'object'),
  CONSTRAINT food_scan_training_examples_bucket_check
    CHECK (storage_bucket_id = 'private-food-scan-training'),
  CONSTRAINT food_scan_training_examples_upload_status_check
    CHECK (upload_status IN ('pending_upload', 'uploaded', 'upload_failed')),
  CONSTRAINT food_scan_training_examples_uploaded_path_check
    CHECK (
      upload_status <> 'uploaded'
      OR NULLIF(btrim(image_storage_path), '') IS NOT NULL
    ),
  CONSTRAINT food_scan_training_examples_annotation_status_check
    CHECK (
      annotation_status IN (
        'pending_annotation',
        'annotated',
        'reviewed',
        'approved',
        'qa_rework'
      )
    ),
  CONSTRAINT food_scan_training_examples_export_status_check
    CHECK (export_status IN ('pending_export', 'exported')),
  CONSTRAINT food_scan_training_examples_scene_tags_check
    CHECK (
      scene_tags <@ ARRAY[
        'mixed_plate',
        'meal_prep_container',
        'poor_lighting',
        'overhead_table',
        'cluttered_background'
      ]::TEXT[]
    )
);

COMMENT ON TABLE public.food_scan_training_examples IS
  'Internal-only meal photo captures for future Food Scan annotation and training. No public inference contract depends on this table.';

COMMENT ON COLUMN public.food_scan_training_examples.foods_logged_manually IS
  'Manual food-log payload captured at save time. Preserves user-entered labels, quantities, and source metadata for later annotation/export.';

COMMENT ON COLUMN public.food_scan_training_examples.capture_session_id IS
  'Stable session key used by ml export to keep related captures on the same split later.';

COMMENT ON COLUMN public.food_scan_training_examples.consent_internal_only IS
  'True when the sample is collected only under hidden internal Food Scan Training Mode and not via any public AI scan UI.';

CREATE INDEX IF NOT EXISTS food_scan_training_examples_user_captured_idx
  ON public.food_scan_training_examples (user_id, captured_at DESC);

CREATE INDEX IF NOT EXISTS food_scan_training_examples_export_queue_idx
  ON public.food_scan_training_examples (export_status, annotation_status, upload_status, captured_at);

ALTER TABLE public.food_scan_training_examples ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.prepare_food_scan_training_example_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  _caller UUID := auth.uid();
BEGIN
  IF auth.role() = 'service_role' THEN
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

COMMENT ON FUNCTION public.prepare_food_scan_training_example_insert() IS
  'Normalizes authenticated client inserts for Food Scan Training captures and validates referenced food logs belong to the caller.';

REVOKE ALL ON FUNCTION public.prepare_food_scan_training_example_insert() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prepare_food_scan_training_example_insert() FROM anon;
REVOKE ALL ON FUNCTION public.prepare_food_scan_training_example_insert() FROM authenticated;

DROP TRIGGER IF EXISTS prepare_food_scan_training_example_insert
  ON public.food_scan_training_examples;

CREATE TRIGGER prepare_food_scan_training_example_insert
  BEFORE INSERT ON public.food_scan_training_examples
  FOR EACH ROW
  EXECUTE FUNCTION public.prepare_food_scan_training_example_insert();

DO $$
BEGIN
  DROP POLICY IF EXISTS "Users can view own food scan training examples" ON public.food_scan_training_examples;
  DROP POLICY IF EXISTS "Users can insert own food scan training examples" ON public.food_scan_training_examples;
  DROP POLICY IF EXISTS "Users can update own food scan training examples" ON public.food_scan_training_examples;
  DROP POLICY IF EXISTS "Users can delete own food scan training examples" ON public.food_scan_training_examples;
END $$;

CREATE POLICY "Users can view own food scan training examples"
  ON public.food_scan_training_examples FOR SELECT
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND public.is_food_scan_training_allowed(auth.uid())
  );

CREATE POLICY "Users can insert own food scan training examples"
  ON public.food_scan_training_examples FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND public.is_food_scan_training_allowed(auth.uid())
  );

REVOKE ALL ON public.food_scan_training_examples FROM PUBLIC;
REVOKE ALL ON public.food_scan_training_examples FROM anon;
REVOKE ALL ON public.food_scan_training_examples FROM authenticated;
GRANT SELECT, INSERT ON public.food_scan_training_examples TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.food_scan_training_examples TO service_role;

CREATE POLICY "Private delete own food scan training media"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND
    bucket_id = 'private-food-scan-training'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND public.is_food_scan_training_allowed(auth.uid())
    AND NOT EXISTS (
      SELECT 1
        FROM public.food_scan_training_examples example
       WHERE example.user_id = auth.uid()
         AND example.storage_bucket_id = bucket_id
         AND example.image_storage_path = name
    )
  );

CREATE OR REPLACE FUNCTION public.update_food_scan_training_examples_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_food_scan_training_examples_updated_at
  ON public.food_scan_training_examples;

CREATE TRIGGER set_food_scan_training_examples_updated_at
  BEFORE UPDATE ON public.food_scan_training_examples
  FOR EACH ROW
  EXECUTE FUNCTION public.update_food_scan_training_examples_updated_at();

REVOKE ALL ON FUNCTION public.update_food_scan_training_examples_updated_at() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_food_scan_training_examples_updated_at() FROM anon;
REVOKE ALL ON FUNCTION public.update_food_scan_training_examples_updated_at() FROM authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
