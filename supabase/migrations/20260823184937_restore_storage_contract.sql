-- Restore Saker-owned Storage state that a schema-only pg_dump intentionally
-- omits. Values and policy definitions were read from production project
-- yhjrpgjglzzwgzvffjmv on 2026-08-23.

BEGIN;

INSERT INTO storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
VALUES
  (
    'post-images',
    'post-images',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
  ),
  (
    'private-post-passport-media',
    'private-post-passport-media',
    false,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
  )
ON CONFLICT (id) DO UPDATE
SET name = EXCLUDED.name,
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Public read post-images" ON storage.objects;
DROP POLICY IF EXISTS "Users upload own images" ON storage.objects;
DROP POLICY IF EXISTS "Users update own images" ON storage.objects;
DROP POLICY IF EXISTS "Users delete own images" ON storage.objects;
DROP POLICY IF EXISTS "Private upload own post/passport media" ON storage.objects;
DROP POLICY IF EXISTS "Private update own post/passport media" ON storage.objects;
DROP POLICY IF EXISTS "Private delete own post/passport media" ON storage.objects;
DROP POLICY IF EXISTS "Private read visible post/passport media" ON storage.objects;

CREATE POLICY "Public read post-images"
ON storage.objects
FOR SELECT
TO PUBLIC
USING (bucket_id = 'post-images');

CREATE POLICY "Users upload own images"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'post-images'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Users update own images"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'post-images'
  AND (storage.foldername(name))[1] = auth.uid()::text
)
WITH CHECK (
  bucket_id = 'post-images'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Users delete own images"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'post-images'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Private upload own post/passport media"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'private-post-passport-media'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Private update own post/passport media"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
  bucket_id = 'private-post-passport-media'
  AND (storage.foldername(name))[1] = auth.uid()::text
)
WITH CHECK (
  bucket_id = 'private-post-passport-media'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Private delete own post/passport media"
ON storage.objects
FOR DELETE
TO authenticated
USING (
  bucket_id = 'private-post-passport-media'
  AND (storage.foldername(name))[1] = auth.uid()::text
);

CREATE POLICY "Private read visible post/passport media"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'private-post-passport-media'
  AND public._can_read_private_post_passport_media_path(auth.uid(), name)
);

COMMIT;
