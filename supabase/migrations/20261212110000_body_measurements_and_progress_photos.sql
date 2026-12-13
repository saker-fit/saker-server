-- Forward only: private body measurements and progress photos.
--
-- Both are owner-only. Nobody but the owner (and the service role, for
-- account deletion and backups) can read, add, change or remove a row or a
-- photo: no anon grant, no follower or friend read, no feed, profile, search
-- or federation path reads these tables or the bucket. Progress photos are
-- never federated and never shown in any feed.
--
-- body_measurements: one row per measuring session. Every measurement is
-- optional, but a row must carry at least one. Lengths are centimetres,
-- body fat is a percentage. user_id defaults to auth.uid(), so the client
-- inserts the measurements only.
--
-- progress_photos: one row per photo, pointing at an object in the private
-- bucket private-progress-photos. The object lives under the owner's own
-- folder (<user id>/<file>), and the row's storage_path must name that
-- folder, so a row can never point at someone else's photo.
--
-- private-progress-photos: private bucket, 10 MB, JPEG/PNG/WebP. Storage
-- policies let a signed-in caller read, upload, replace and delete only
-- objects in their own folder. The delete-account Edge Function removes the
-- folder (STORAGE_BUCKETS), and the auth.users cascade removes the rows.
-- Both deletion paths treat a missing bucket as empty, so the function and
-- the website can ship before or after this migration.
BEGIN;

CREATE TABLE IF NOT EXISTS public.body_measurements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  measured_on date NOT NULL,
  neck_cm numeric(5, 1),
  shoulders_cm numeric(5, 1),
  chest_cm numeric(5, 1),
  waist_cm numeric(5, 1),
  hips_cm numeric(5, 1),
  left_arm_cm numeric(5, 1),
  right_arm_cm numeric(5, 1),
  left_forearm_cm numeric(5, 1),
  right_forearm_cm numeric(5, 1),
  left_thigh_cm numeric(5, 1),
  right_thigh_cm numeric(5, 1),
  left_calf_cm numeric(5, 1),
  right_calf_cm numeric(5, 1),
  body_fat_percent numeric(4, 1),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT body_measurements_pkey PRIMARY KEY (id),
  CONSTRAINT body_measurements_lengths_check CHECK (
    (neck_cm IS NULL OR neck_cm BETWEEN 5 AND 400)
    AND (shoulders_cm IS NULL OR shoulders_cm BETWEEN 5 AND 400)
    AND (chest_cm IS NULL OR chest_cm BETWEEN 5 AND 400)
    AND (waist_cm IS NULL OR waist_cm BETWEEN 5 AND 400)
    AND (hips_cm IS NULL OR hips_cm BETWEEN 5 AND 400)
    AND (left_arm_cm IS NULL OR left_arm_cm BETWEEN 5 AND 400)
    AND (right_arm_cm IS NULL OR right_arm_cm BETWEEN 5 AND 400)
    AND (left_forearm_cm IS NULL OR left_forearm_cm BETWEEN 5 AND 400)
    AND (right_forearm_cm IS NULL OR right_forearm_cm BETWEEN 5 AND 400)
    AND (left_thigh_cm IS NULL OR left_thigh_cm BETWEEN 5 AND 400)
    AND (right_thigh_cm IS NULL OR right_thigh_cm BETWEEN 5 AND 400)
    AND (left_calf_cm IS NULL OR left_calf_cm BETWEEN 5 AND 400)
    AND (right_calf_cm IS NULL OR right_calf_cm BETWEEN 5 AND 400)
  ),
  CONSTRAINT body_measurements_body_fat_check CHECK (
    body_fat_percent IS NULL OR body_fat_percent BETWEEN 1 AND 75
  ),
  CONSTRAINT body_measurements_note_check CHECK (
    note IS NULL OR char_length(note) <= 500
  ),
  CONSTRAINT body_measurements_not_empty CHECK (
    num_nonnulls(
      neck_cm, shoulders_cm, chest_cm, waist_cm, hips_cm,
      left_arm_cm, right_arm_cm, left_forearm_cm, right_forearm_cm,
      left_thigh_cm, right_thigh_cm, left_calf_cm, right_calf_cm,
      body_fat_percent
    ) > 0
  )
);

CREATE INDEX IF NOT EXISTS idx_body_measurements_user_day
  ON public.body_measurements (user_id, measured_on DESC, id);

COMMENT ON TABLE public.body_measurements IS
  'Private body measurements (cm) and body fat (%). Owner-only: never shared, federated or shown to anyone else.';

DROP TRIGGER IF EXISTS body_measurements_set_updated_at ON public.body_measurements;
CREATE TRIGGER body_measurements_set_updated_at
  BEFORE UPDATE ON public.body_measurements
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.body_measurements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS body_measurements_select_own ON public.body_measurements;
CREATE POLICY body_measurements_select_own
  ON public.body_measurements FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS body_measurements_insert_own ON public.body_measurements;
CREATE POLICY body_measurements_insert_own
  ON public.body_measurements FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS body_measurements_update_own ON public.body_measurements;
CREATE POLICY body_measurements_update_own
  ON public.body_measurements FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS body_measurements_delete_own ON public.body_measurements;
CREATE POLICY body_measurements_delete_own
  ON public.body_measurements FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.body_measurements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.body_measurements TO authenticated;
-- Only the measurements themselves change; id, owner and timestamps don't.
GRANT UPDATE (
  measured_on, neck_cm, shoulders_cm, chest_cm, waist_cm, hips_cm,
  left_arm_cm, right_arm_cm, left_forearm_cm, right_forearm_cm,
  left_thigh_cm, right_thigh_cm, left_calf_cm, right_calf_cm,
  body_fat_percent, note
) ON TABLE public.body_measurements TO authenticated;
GRANT ALL ON TABLE public.body_measurements TO service_role;

CREATE TABLE IF NOT EXISTS public.progress_photos (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  taken_on date NOT NULL,
  pose text NOT NULL DEFAULT 'front',
  storage_path text NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT progress_photos_pkey PRIMARY KEY (id),
  CONSTRAINT progress_photos_storage_path_key UNIQUE (storage_path),
  CONSTRAINT progress_photos_pose_check CHECK (
    pose IN ('front', 'side', 'back', 'other')
  ),
  -- <owner id>/<file name>: one level, the owner's own folder, no traversal.
  CONSTRAINT progress_photos_owner_folder CHECK (
    storage_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$'
    AND split_part(storage_path, '/', 1) = user_id::text
    AND storage_path !~ '\.\.'
  ),
  CONSTRAINT progress_photos_note_check CHECK (
    note IS NULL OR char_length(note) <= 500
  )
);

CREATE INDEX IF NOT EXISTS idx_progress_photos_user_day
  ON public.progress_photos (user_id, taken_on DESC, id);

COMMENT ON TABLE public.progress_photos IS
  'Private progress photos in the private-progress-photos bucket. Owner-only: never shared, federated or shown in any feed.';

ALTER TABLE public.progress_photos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS progress_photos_select_own ON public.progress_photos;
CREATE POLICY progress_photos_select_own
  ON public.progress_photos FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS progress_photos_insert_own ON public.progress_photos;
CREATE POLICY progress_photos_insert_own
  ON public.progress_photos FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS progress_photos_update_own ON public.progress_photos;
CREATE POLICY progress_photos_update_own
  ON public.progress_photos FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS progress_photos_delete_own ON public.progress_photos;
CREATE POLICY progress_photos_delete_own
  ON public.progress_photos FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.progress_photos FROM PUBLIC, anon, authenticated;
-- No UPDATE of storage_path or user_id: a photo is re-uploaded, not moved.
GRANT SELECT, INSERT, DELETE ON TABLE public.progress_photos TO authenticated;
GRANT UPDATE (taken_on, pose, note) ON TABLE public.progress_photos TO authenticated;
GRANT ALL ON TABLE public.progress_photos TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'private-progress-photos',
  'private-progress-photos',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Private read own progress photos" ON storage.objects;
DROP POLICY IF EXISTS "Private upload own progress photos" ON storage.objects;
DROP POLICY IF EXISTS "Private update own progress photos" ON storage.objects;
DROP POLICY IF EXISTS "Private delete own progress photos" ON storage.objects;

CREATE POLICY "Private read own progress photos"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'private-progress-photos'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

CREATE POLICY "Private upload own progress photos"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'private-progress-photos'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    -- Same shape progress_photos.storage_path accepts: one file directly in
    -- the owner's folder, so no object can exist that no row may point to.
    AND name ~ '^[0-9a-f-]{36}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$'
  );

CREATE POLICY "Private update own progress photos"
  ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'private-progress-photos'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'private-progress-photos'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND name ~ '^[0-9a-f-]{36}/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$'
  );

CREATE POLICY "Private delete own progress photos"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'private-progress-photos'
    AND (SELECT auth.uid()) IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

-- Progress photos share the account's photo allowance (300 MB free, 5 GB
-- with Saker Pro; private.media_storage_quota_bytes), so the bucket can't
-- grow without bound. Both functions are copied from
-- 20261116110000_post_media_quota_and_cleanup.sql with the bucket added;
-- the trigger on storage.objects already calls the second one.
CREATE OR REPLACE FUNCTION private.media_storage_used_bytes(
  p_user_id uuid,
  p_exclude_id uuid DEFAULT NULL,
  p_exclude_bucket text DEFAULT NULL,
  p_exclude_name text DEFAULT NULL
)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT COALESCE(sum(
           CASE WHEN o.metadata ->> 'size' ~ '^[0-9]{1,18}$'
                THEN (o.metadata ->> 'size')::bigint ELSE 0 END
         ), 0)::bigint
    FROM storage.objects o
   WHERE p_user_id IS NOT NULL
     AND o.bucket_id IN ('post-images', 'private-post-passport-media', 'private-progress-photos')
     -- Every name that starts with '<uuid>/' and nothing else ('0' follows '/').
     AND o.name COLLATE "C" >= (p_user_id::text || '/') COLLATE "C"
     AND o.name COLLATE "C" < (p_user_id::text || '0') COLLATE "C"
     AND o.id IS DISTINCT FROM p_exclude_id
     AND NOT COALESCE(
       o.bucket_id = p_exclude_bucket AND o.name = p_exclude_name,
       false
     );
$$;

CREATE OR REPLACE FUNCTION private.enforce_media_storage_quota()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _folder text;
  _owner uuid;
  _size bigint;
  _used bigint;
  _quota bigint;
BEGIN
  IF NEW.bucket_id IS NULL
     OR NEW.bucket_id NOT IN ('post-images', 'private-post-passport-media', 'private-progress-photos') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.bucket_id IS NOT DISTINCT FROM OLD.bucket_id
     AND NEW.name IS NOT DISTINCT FROM OLD.name
     AND NEW.metadata IS NOT DISTINCT FROM OLD.metadata THEN
    RETURN NEW;
  END IF;

  _folder := split_part(COALESCE(NEW.name, ''), '/', 1);
  -- Names outside an account folder are refused by the Storage policies.
  IF _folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NEW;
  END IF;
  _owner := _folder::uuid;

  -- A signed-in or anonymous caller writing outside their own folder is
  -- refused by the Storage policies, which run after this trigger. Leave the
  -- refusal to them so the error never reveals another account's usage.
  IF COALESCE(auth.jwt() ->> 'role', '') IN ('anon', 'authenticated')
     AND auth.uid() IS DISTINCT FROM _owner THEN
    RETURN NEW;
  END IF;

  _size := CASE WHEN NEW.metadata ->> 'size' ~ '^[0-9]{1,18}$'
                THEN (NEW.metadata ->> 'size')::bigint END;

  -- Serialize one account's writes until commit, so parallel uploads cannot
  -- each pass on the same committed total (namespaced key, as the
  -- 'saker-publication-*:' locks do).
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('saker-media-storage-quota:' || _owner::text, 0)
  );

  _used := private.media_storage_used_bytes(
    _owner,
    NEW.id,
    NEW.bucket_id,
    NEW.name
  );
  _quota := private.media_storage_quota_bytes(_owner);

  IF (_size IS NULL AND _used >= _quota)
     OR (_size IS NOT NULL AND _used + _size > _quota) THEN
    RAISE EXCEPTION 'media_storage_quota_exceeded'
      USING ERRCODE = '53400',
            DETAIL = pg_catalog.format('quota_bytes=%s', _quota),
            HINT = 'Delete older photo posts to free space.';
  END IF;

  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
