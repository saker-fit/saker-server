-- Forward only: make the post-images bucket private (privacy finding P11,
-- launch item P1-S3). Step 2 of 2; step 1 is
-- 20261104120000_post_images_visibility_read_policy.sql, applied in
-- production on 2026-11-06. This replaces the staged copy that sat in
-- supabase/staged/20261104120100_post_images_private_cutover.sql.
--
-- What changes: only storage.buckets.public for 'post-images'. After it,
-- `/storage/v1/object/public/post-images/...` stops serving bytes, for every
-- caller. Reads go through signed URLs (`/object/sign/...`) or authenticated
-- downloads (`/object/authenticated/...`), which Storage allows only when the
-- "Visible read post-images" SELECT policy admits the signed-in caller: the
-- folder owner always; others for the owner's current profile photo when the
-- profile is visible to them (or the private owner follows or asked to follow
-- them), and for a legacy public-URL post or Passport photo when they can view
-- the post. Blocks and social suspension refuse. No policy or function
-- changes here.
--
-- What stays the same:
--   * Insert, update (upsert) and delete stay owner-folder policies ("Users
--     upload own images", "Users update own images", "Users delete own
--     images", "Users read own image metadata"), so uploads, profile-photo
--     replacement and delete_post cleanup keep working for the owner.
--   * The per-account quota trigger (20261116110000) is bucket-agnostic of
--     visibility.
--   * Thumbnails: the app writes `<path>.thumb.jpg` only next to new post
--     photos in private-post-passport-media, where
--     _can_read_private_post_passport_media_path maps a thumbnail to its
--     original (20261116110000). post-images holds profile photos and legacy
--     photos and has no thumbnails; a stray `.thumb.jpg` there is referenced
--     by no row, so only its folder owner can read it (fails closed).
--   * Stored references: user_profiles.avatar_url and the legacy user_posts
--     image columns keep their public-URL form. It is an identifier: the app
--     (PostImagesUrlResolver, selected_post_images_access.dart) signs it at
--     display time, and the website serves avatars through
--     /api/profile-avatar, an authenticated download under the caller's
--     session. delete_post still parses that form.
--
-- Who breaks: an app build that loads the stored public URL directly shows
-- initials instead of profile photos and blank legacy post photos. The
-- signing reader is commit afeed92b (merged 006d26ea, 2026-11-04). The first
-- Android build that contains it is versionCode 13 (built 2026-11-06 from
-- main 69d5b624 on the build host). Builds 12 and earlier do not sign.
--
-- WHAT THE GUARD CANNOT DO. Builds 12 and earlier also predate the
-- minimum-build check (20261117150000), so raising the minimum does not stop
-- them: they never ask. Any install still on them shows broken photos after
-- this migration until it is updated. They were only ever sideloaded test
-- APKs; the owner confirms no tester is still on one before applying.
-- Builds from 13 up to the first build with the check sign but ignore the
-- minimum; they keep working.
--
-- GUARD. On a database that holds post-images objects the migration refuses
-- unless:
--   1. public.get_min_supported_build(text) exists (20261117150000, launch
--      item P1-R4), and
--   2. the session setting saker.post_images_cutover_min_android_build is a
--      whole number of at least 13 (the first signing build; a smaller value
--      is refused, so a placeholder like '1' cannot satisfy the guard), and
--   3. public.get_min_supported_build('android') ->> 'min_build' is at least
--      that number, so the owner has deliberately raised the minimum and every
--      build that checks it and is let through signs.
-- Raise the minimum first (docs/release/MIN_SUPPORTED_BUILD_RUNBOOK.md), then
-- apply this file alone with the setting in the same session. The exact steps
-- are in docs/release/SUPABASE_RELEASE_MANIFEST.md. A plain `supabase db push`
-- has no setting, so it stops here instead of cutting over early.
-- iOS is not checked: every iOS build (TestFlight from build 47, 2026-11-12)
-- postdates the signing reader.
--
-- It also refuses when the applying role is subject to row-level security
-- (the object count below must see every row), when step 1's policy is
-- missing, and when any permissive SELECT policy on storage.objects is open to
-- anon or PUBLIC, except the allow-listed website policy
-- profile_avatars_select_public with its exact bucket filter.
--
-- A database with no post-images objects (a fresh replay, CI, a new local
-- stack) has nothing a public URL could serve and no client that could lose a
-- photo, so the minimum-build part lets it through with a NOTICE.
--
-- Rollback: a new forward migration setting public = true for 'post-images'.
-- The step 1 policy can stay either way.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guard$
DECLARE
  _objects bigint;
  _setting text;
  _required integer;
  _reply jsonb;
  _min_text text;
  _android_min bigint;
  _open_policies text;
  -- First Android versionCode with the signing reader (afeed92b).
  c_first_signing_build constant integer := 13;
BEGIN
  -- The count below must not be filtered by storage.objects' row-level
  -- security, or a non-empty bucket could look empty.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_roles
     WHERE rolname = current_user
       AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'post-images cutover refused: run it as a role that bypasses row-level security (postgres), not %', current_user;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'post-images') THEN
    RAISE EXCEPTION 'post-images cutover: the post-images bucket does not exist';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_policies
     WHERE schemaname = 'storage'
       AND tablename = 'objects'
       AND policyname = 'Visible read post-images'
       AND cmd = 'SELECT'
       AND roles = ARRAY['authenticated']::name[]
       AND qual LIKE '%_can_read_post_images_object%'
  ) OR pg_catalog.to_regprocedure('public._can_read_post_images_object(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'post-images cutover: apply 20261104120000_post_images_visibility_read_policy.sql first';
  END IF;

  -- Fail closed: any permissive SELECT policy open to anon or PUBLIC could
  -- keep post-images objects downloadable without a session through
  -- /object/authenticated. Only allow-listed policies with their exact,
  -- other-bucket filter are accepted.
  SELECT pg_catalog.string_agg(pol.policyname, ', ' ORDER BY pol.policyname)
    INTO _open_policies
    FROM pg_catalog.pg_policies AS pol
   WHERE pol.schemaname = 'storage'
     AND pol.tablename = 'objects'
     AND pol.cmd IN ('SELECT', 'ALL')
     AND pol.permissive = 'PERMISSIVE'
     AND ('public' = ANY (pol.roles) OR 'anon' = ANY (pol.roles))
     AND (pol.policyname::text, COALESCE(pol.qual, '')) NOT IN (
       ('profile_avatars_select_public', '(bucket_id = ''profile-avatars''::text)')
     );
  IF _open_policies IS NOT NULL THEN
    RAISE EXCEPTION 'post-images cutover refused: SELECT policies on storage.objects open to anon or PUBLIC: %', _open_policies
      USING HINT = 'Drop them, or confirm each is limited to another bucket and add it to this allow-list in a reviewed change.';
  END IF;

  SELECT pg_catalog.count(*) INTO _objects
    FROM storage.objects
   WHERE bucket_id = 'post-images';

  IF _objects = 0 THEN
    RAISE NOTICE 'post-images cutover: no post-images objects, so no client can lose a photo; minimum-build guard skipped';
    RETURN;
  END IF;

  IF pg_catalog.to_regprocedure('public.get_min_supported_build(text)') IS NULL THEN
    RAISE EXCEPTION 'post-images cutover refused: public.get_min_supported_build(text) does not exist'
      USING HINT = 'Apply 20261117150000_min_supported_build.sql and raise the Android minimum to the first build that signs post-images URLs (docs/release/MIN_SUPPORTED_BUILD_RUNBOOK.md) before this migration.';
  END IF;

  _setting := pg_catalog.current_setting('saker.post_images_cutover_min_android_build', true);
  IF COALESCE(_setting, '') !~ '^[0-9]{1,9}$' THEN
    RAISE EXCEPTION 'post-images cutover refused: saker.post_images_cutover_min_android_build is not set'
      USING HINT = 'In the applying session run SET saker.post_images_cutover_min_android_build = ''<the Android minimum you raised to, at least 13>''; then apply this file. See docs/release/SUPABASE_RELEASE_MANIFEST.md.';
  END IF;
  _required := _setting::integer;
  IF _required < c_first_signing_build THEN
    RAISE EXCEPTION 'post-images cutover refused: saker.post_images_cutover_min_android_build is %, below the first signing build %',
      _required, c_first_signing_build;
  END IF;

  _reply := public.get_min_supported_build('android');
  _min_text := _reply ->> 'min_build';
  IF _reply IS NULL
     OR pg_catalog.jsonb_typeof(_reply -> 'min_build') IS DISTINCT FROM 'number'
     OR _min_text !~ '^[0-9]{1,18}$' THEN
    RAISE EXCEPTION 'post-images cutover refused: get_min_supported_build(''android'') returned no whole min_build (%)',
      COALESCE(_reply::text, 'null');
  END IF;
  _android_min := _min_text::bigint;

  IF _android_min < _required THEN
    RAISE EXCEPTION 'post-images cutover refused: the Android minimum supported build is %, below %', _android_min, _required
      USING HINT = 'Raise it first (docs/release/MIN_SUPPORTED_BUILD_RUNBOOK.md), wait for the replacement build to be live, then apply this file.';
  END IF;

  RAISE NOTICE 'post-images cutover: % objects; Android minimum % >= required %', _objects, _android_min, _required;
END
$guard$;

UPDATE storage.buckets
   SET public = false
 WHERE id = 'post-images';

DO $postcheck$
BEGIN
  IF (SELECT public FROM storage.buckets WHERE id = 'post-images') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'post-images cutover: the bucket is still public';
  END IF;
END
$postcheck$;

COMMIT;
