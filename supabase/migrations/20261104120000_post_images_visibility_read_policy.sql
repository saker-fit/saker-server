-- Profile photos and legacy post photos in the `post-images` bucket follow the
-- owner's profile and post visibility instead of being readable by anyone who
-- has the link.
--
-- Phase 1 of 2 (this file) is additive: it adds an authenticated SELECT policy
-- so the app can mint short-lived signed URLs for objects the caller may see.
-- The bucket stays public, so builds that still load the stored public URL keep
-- working. Phase 2, `supabase/staged/20261104120100_post_images_private_cutover.sql`,
-- flips the bucket to private once the signed-URL build is the minimum
-- supported app version. See docs/release/SUPABASE_RELEASE_MANIFEST.md.
--
-- `user_profiles.avatar_url` and legacy `user_posts` image columns keep their
-- stored public-URL form. After the cutover that form is an identifier, not a
-- fetchable address: clients derive the object path from it and sign it.
--
-- Authorization looks only at rows owned by the object's folder owner, so a
-- caller cannot gain access by pasting someone else's path into their own
-- profile or post (the SEC-MEDIA-01 forged-reference pattern).

BEGIN;

CREATE OR REPLACE FUNCTION public._post_images_ref_matches(
  p_ref TEXT,
  p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    NULLIF(btrim(p_ref), '') = p_object_name
    OR right(
      split_part(btrim(p_ref), '?', 1),
      length('/storage/v1/object/public/post-images/' || p_object_name)
    ) = '/storage/v1/object/public/post-images/' || p_object_name,
    false
  );
$$;

COMMENT ON FUNCTION public._post_images_ref_matches(TEXT, TEXT)
IS 'True when a stored media reference (bare object path or legacy public URL) names exactly this post-images object.';

REVOKE ALL ON FUNCTION public._post_images_ref_matches(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._post_images_ref_matches(TEXT, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public._post_images_ref_matches(TEXT, TEXT) FROM authenticated;

CREATE OR REPLACE FUNCTION public._can_read_post_images_object(
  p_caller_id UUID,
  p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _name TEXT := NULLIF(btrim(p_object_name), '');
  _folder TEXT;
  _owner UUID;
BEGIN
  -- Only the current subject may ask, so the RPC is not a visibility oracle.
  IF p_caller_id IS NULL OR p_caller_id IS DISTINCT FROM auth.uid()
     OR _name IS NULL OR p_object_name IS DISTINCT FROM _name THEN
    RETURN false;
  END IF;

  _folder := split_part(_name, '/', 1);
  IF _folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  _owner := _folder::UUID;

  IF _owner = p_caller_id THEN
    RETURN true;
  END IF;

  -- The owner's current profile photo.
  IF EXISTS (
    SELECT 1
      FROM public.user_profiles profile
     WHERE profile.id = _owner
       AND public._post_images_ref_matches(profile.avatar_url, _name)
  ) THEN
    -- Anyone the profile is visible to: public profiles and accepted
    -- followers, minus blocks and social suspension.
    IF public._can_see_user(p_caller_id, _owner) THEN
      RETURN true;
    END IF;

    -- A private owner who follows the caller, or asked to, already shows the
    -- caller their profile card in follow requests, followers and
    -- notifications.
    IF NOT public._is_user_socially_suspended(_owner)
       AND NOT EXISTS (
         SELECT 1
           FROM public.user_blocks block
          WHERE (block.blocker_id = p_caller_id AND block.blocked_id = _owner)
             OR (block.blocker_id = _owner AND block.blocked_id = p_caller_id)
       )
       AND EXISTS (
         SELECT 1
           FROM public.user_follows follow
          WHERE follow.follower_id = _owner
            AND follow.following_id = p_caller_id
            AND follow.status IN ('pending', 'accepted')
       ) THEN
      RETURN true;
    END IF;
  END IF;

  -- Post and Passport photos written as public URLs before the
  -- private-post-passport-media bucket existed.
  RETURN EXISTS (
    SELECT 1
      FROM public.user_posts post
     WHERE post.user_id = _owner
       AND post.deleted = false
       AND (
         public._post_images_ref_matches(post.image_url, _name)
         OR EXISTS (
           SELECT 1
             FROM unnest(COALESCE(post.image_urls, '{}'::TEXT[])) AS ref
            WHERE public._post_images_ref_matches(ref, _name)
         )
         OR public._post_images_ref_matches(
           post.passport_payload ->> 'passport_image_url',
           _name
         )
         OR public._post_images_ref_matches(
           post.passport_payload -> 'passport_media' ->> 'legacy_public_url',
           _name
         )
       )
       AND public._can_view_post(p_caller_id, post.id)
  );
END;
$$;

COMMENT ON FUNCTION public._can_read_post_images_object(UUID, TEXT)
IS 'Storage helper for post-images, current authenticated subject only. The folder owner can read every object; others can read the owner''s current profile photo when the profile is visible to them (or the owner follows or asked to follow them), and a legacy public-URL post photo when they can view the post.';

REVOKE ALL ON FUNCTION public._can_read_post_images_object(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public._can_read_post_images_object(UUID, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION public._can_read_post_images_object(UUID, TEXT)
  TO authenticated, service_role;

DROP POLICY IF EXISTS "Visible read post-images" ON storage.objects;
CREATE POLICY "Visible read post-images"
ON storage.objects
FOR SELECT
TO authenticated
USING (
  bucket_id = 'post-images'
  AND public._can_read_post_images_object(auth.uid(), name)
);

COMMIT;
