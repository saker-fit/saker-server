-- Forward only: post media cost controls (cost plan Phase 0, item 3).
--
-- Production runs on the Supabase Free plan (1 GB Storage, 5 GB egress a
-- month). This migration adds the server side of three client changes:
--
-- (1) Thumbnails. New post photos are stored with a small JPEG next to the
--     original at `<original path>.thumb.jpg` in private-post-passport-media.
--     The thumbnail is never written into a post row, so the read helper maps
--     a `.thumb.jpg` name back to its original and grants exactly what the
--     original grants: the owner always, others only when they can view a
--     live post that references the original. Insert, update and delete stay
--     owner-folder policies, unchanged.
-- (2) Delete objects with the post. delete_post(uuid) returned void and left
--     every photo in Storage. It now returns the caller's own media objects
--     that only this post used (originals and thumbnail names), and the app
--     removes them through the Storage API under the owner's delete policy.
--     SQL cannot remove Storage bytes (storage.protect_delete), so the
--     database never deletes them itself. A repeated call on an already
--     deleted post returns the same list, so a failed cleanup can be retried.
--     Older apps ignore the result and keep working; their objects stay until
--     a later sweep. A caller that does not own the post now gets an error
--     instead of a silent no-op. remove_post_image(uuid, text) likewise
--     returned the remaining refs (text[]) and left the removed photo in
--     Storage, still counted against the quota below. It now returns
--     {post_id, image_urls, media_objects} with the same rules, so removing
--     one photo frees its bytes too. Both share
--     private.post_media_unreferenced_objects.
-- (3) Per-account quota. A BEFORE INSERT OR UPDATE trigger on storage.objects
--     sums the folder owner's bytes in post-images and
--     private-post-passport-media and refuses a write that would pass the
--     allowance (300 MB today, private.media_storage_quota_bytes). Storage
--     first probes permission with a row whose metadata is still empty; the
--     trigger then refuses only when the owner is already at the allowance, so
--     a full account fails before any bytes are sent. The final row carries
--     metadata.size and is checked exactly. An overwrite of the same object
--     does not count the old copy. get_my_media_storage_usage() lets the app
--     show the usage and a clear message.
--
-- Sizing: at 2026-11-15 the two buckets held 206 objects, 52 MB in total, so
-- no single account can be over 300 MB. The preflight below re-checks this at
-- apply time and stops if any account is over.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regclass('storage.objects') IS NULL
     OR to_regclass('public.user_posts') IS NULL
     OR to_regclass('public.user_event_participations') IS NULL
     OR to_regclass('public.user_profiles') IS NULL
     OR to_regprocedure('public.delete_post(uuid)') IS NULL
     OR to_regprocedure('public.remove_post_image(uuid,text)') IS NULL
     OR to_regprocedure('public.post_media_storage_paths(text[])') IS NULL
     OR to_regprocedure('public._can_view_post(uuid,uuid)') IS NULL
     OR to_regprocedure('public._can_see_user(uuid,uuid)') IS NULL
     OR to_regprocedure('public._can_see_section(uuid,uuid,text)') IS NULL
     OR to_regprocedure('public._post_images_ref_matches(text,text)') IS NULL
     OR to_regprocedure('public._can_read_private_post_passport_media_path(uuid,text)') IS NULL
     OR to_regnamespace('private') IS NULL
  THEN
    RAISE EXCEPTION 'post media quota requires the released storage contract and private-media helpers';
  END IF;

  IF (SELECT count(*) FROM storage.buckets
       WHERE id IN ('post-images', 'private-post-passport-media')) <> 2 THEN
    RAISE EXCEPTION 'post media quota expects the post-images and private-post-passport-media buckets';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM storage.objects o
     WHERE o.bucket_id IN ('post-images', 'private-post-passport-media')
     GROUP BY split_part(o.name, '/', 1)
    HAVING sum(CASE WHEN o.metadata ->> 'size' ~ '^[0-9]{1,18}$'
                    THEN (o.metadata ->> 'size')::bigint ELSE 0 END)
           > 314572800
  ) THEN
    RAISE EXCEPTION 'an account already stores more than 300 MB of post media; resize the allowance first';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- Quota lookup and usage
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.media_storage_quota_bytes(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  -- One allowance for every account today. A later plan lookup (for example
  -- 5 GB for Pro) replaces this body; callers already pass the account.
  SELECT 314572800::bigint;
$$;

COMMENT ON FUNCTION private.media_storage_quota_bytes(uuid) IS
  'Per-account post media allowance in bytes (300 MB for every account). The single place a future plan entitlement plugs in.';

REVOKE ALL ON FUNCTION private.media_storage_quota_bytes(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.media_storage_quota_bytes(uuid) TO service_role;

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
     AND o.bucket_id IN ('post-images', 'private-post-passport-media')
     -- Every name that starts with '<uuid>/' and nothing else ('0' follows '/').
     AND o.name COLLATE "C" >= (p_user_id::text || '/') COLLATE "C"
     AND o.name COLLATE "C" < (p_user_id::text || '0') COLLATE "C"
     AND o.id IS DISTINCT FROM p_exclude_id
     AND NOT COALESCE(
       o.bucket_id = p_exclude_bucket AND o.name = p_exclude_name,
       false
     );
$$;

COMMENT ON FUNCTION private.media_storage_used_bytes(uuid, uuid, text, text) IS
  'Bytes stored in the account''s post-images and private-post-passport-media folders, optionally leaving out one object (the row being written or replaced).';

REVOKE ALL ON FUNCTION private.media_storage_used_bytes(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.media_storage_used_bytes(uuid, uuid, text, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.get_my_media_storage_usage()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'used_bytes', private.media_storage_used_bytes(_caller),
    'quota_bytes', private.media_storage_quota_bytes(_caller)
  );
END;
$$;

COMMENT ON FUNCTION public.get_my_media_storage_usage() IS
  'The signed-in account''s post media usage and allowance in bytes: {used_bytes, quota_bytes}.';

REVOKE ALL ON FUNCTION public.get_my_media_storage_usage() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_media_storage_usage()
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Quota enforcement on storage.objects
-- ---------------------------------------------------------------------------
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
     OR NEW.bucket_id NOT IN ('post-images', 'private-post-passport-media') THEN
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

COMMENT ON FUNCTION private.enforce_media_storage_quota() IS
  'BEFORE INSERT/UPDATE on storage.objects: refuses post-images and private-post-passport-media writes that would take the folder owner past private.media_storage_quota_bytes. Rows without metadata.size (Storage''s permission probe) are refused only once the account is full.';

REVOKE ALL ON FUNCTION private.enforce_media_storage_quota()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS b_saker_media_storage_quota ON storage.objects;
CREATE TRIGGER b_saker_media_storage_quota
BEFORE INSERT OR UPDATE OF bucket_id, name, metadata ON storage.objects
FOR EACH ROW
EXECUTE FUNCTION private.enforce_media_storage_quota();

-- ---------------------------------------------------------------------------
-- Thumbnails read like their original
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._can_read_private_post_passport_media_path(
  p_caller_id uuid,
  p_storage_path text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _trimmed_path TEXT := NULLIF(pg_catalog.btrim(p_storage_path), '');
BEGIN
  IF p_caller_id IS NULL OR p_caller_id IS DISTINCT FROM auth.uid()
     OR _trimmed_path IS NULL OR p_storage_path IS DISTINCT FROM _trimmed_path THEN
    RETURN false;
  END IF;

  -- A post photo's thumbnail is stored at '<original>.thumb.jpg' and is never
  -- referenced by a row: it is readable exactly when its original is.
  IF pg_catalog.right(_trimmed_path, 10) = '.thumb.jpg'
     AND pg_catalog.length(_trimmed_path) > 10 THEN
    _trimmed_path := pg_catalog.left(_trimmed_path, -10);
  END IF;

  IF pg_catalog.split_part(_trimmed_path, '/', 1) = p_caller_id::TEXT THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.user_posts up
     WHERE up.deleted = false
       AND pg_catalog.split_part(_trimmed_path, '/', 1) = up.user_id::text
       AND public._can_view_post(p_caller_id, up.id)
       AND (
         _trimmed_path = ANY(COALESCE(up.media_storage_paths, '{}'::TEXT[]))
         OR _trimmed_path = ANY(COALESCE(up.image_urls, '{}'::TEXT[]))
         OR _trimmed_path = NULLIF(pg_catalog.btrim(up.image_url), '')
         OR COALESCE(
           up.passport_payload -> 'passport_media' ->> 'storage_path',
           ''
         ) = _trimmed_path
         OR COALESCE(
           NULLIF(up.passport_payload ->> 'passport_image_url', ''),
           ''
         ) = _trimmed_path
       )
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.user_event_participations uep
     WHERE uep.deleted_at IS NULL
       AND pg_catalog.split_part(_trimmed_path, '/', 1) = uep.user_id::text
       AND NULLIF(pg_catalog.btrim(uep.passport_image_storage_path), '') = _trimmed_path
       AND public._can_see_user(p_caller_id, uep.user_id)
       AND public._can_see_section(p_caller_id, uep.user_id, 'show_hardware')
  );
END;
$$;

COMMENT ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
IS 'Current authenticated subject only; visible post/Passport refs must belong to their author. A ''<path>.thumb.jpg'' thumbnail is readable exactly when its original is. Existing foreign refs are quarantined without rewriting history.';
REVOKE ALL ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Unreferenced media of one account, for delete_post and remove_post_image
-- ---------------------------------------------------------------------------
-- p_refs are post media refs the caller just stopped using (raw private
-- paths or post-images public URLs). Returns the objects among them that:
--   * lie in p_owner's own folder, with no '.', '..' or empty segment;
--   * no live post of p_owner references (the caller updates or soft-deletes
--     its post first, so that post's remaining refs still count);
--   * no live Event Passport entry of p_owner uses;
--   * are not p_owner's current profile photo;
-- plus '<path>.thumb.jpg' for each private-bucket original. Called only from
-- the DEFINER functions below, after their auth.uid() owner check.
CREATE OR REPLACE FUNCTION private.post_media_unreferenced_objects(
  p_owner uuid,
  p_refs text[]
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH refs AS (
    SELECT DISTINCT pg_catalog.btrim(ref) AS ref
      FROM pg_catalog.unnest(COALESCE(p_refs, '{}'::text[])) AS ref
     WHERE NULLIF(pg_catalog.btrim(ref), '') IS NOT NULL
  ),
  candidates AS (
    SELECT CASE WHEN r.ref ~* '^https?://' THEN 'post-images'
                ELSE 'private-post-passport-media' END AS bucket_id,
           CASE WHEN r.ref ~* '^https?://'
                THEN pg_catalog.substring(
                       pg_catalog.split_part(r.ref, '?', 1),
                       '/storage/v1/object/public/post-images/(.+)$')
                ELSE r.ref END AS name
      FROM refs r
  ),
  owned AS (
    SELECT DISTINCT c.bucket_id, c.name
      FROM candidates c
     WHERE p_owner IS NOT NULL
       AND c.name IS NOT NULL
       AND pg_catalog.split_part(c.name, '/', 1) = p_owner::text
       AND pg_catalog.length(c.name) > pg_catalog.length(p_owner::text) + 1
       AND c.name !~ '(^|/)\.\.?(/|$)'
       AND c.name !~ '//'
  ),
  unshared AS (
    SELECT o.bucket_id, o.name
      FROM owned o
     -- A live post of the owner still shows it.
     WHERE NOT EXISTS (
             SELECT 1
               FROM public.user_posts other
               CROSS JOIN LATERAL pg_catalog.unnest(
                 COALESCE(other.image_urls, '{}'::text[])
                 || COALESCE(other.media_storage_paths, '{}'::text[])
                 || ARRAY[
                      other.image_url,
                      other.passport_payload -> 'passport_media' ->> 'storage_path',
                      other.passport_payload -> 'passport_media' ->> 'legacy_public_url',
                      other.passport_payload ->> 'passport_image_url'
                    ]
               ) AS other_ref
              WHERE other.user_id = p_owner
                AND other.deleted = false
                AND other_ref IS NOT NULL
                AND CASE WHEN o.bucket_id = 'post-images'
                         THEN public._post_images_ref_matches(other_ref, o.name)
                         ELSE pg_catalog.btrim(other_ref) = o.name END
           )
       -- A live Event Passport entry still uses it.
       AND NOT EXISTS (
             SELECT 1
               FROM public.user_event_participations uep
              WHERE uep.user_id = p_owner
                AND uep.deleted_at IS NULL
                AND (
                  NULLIF(pg_catalog.btrim(uep.passport_image_storage_path), '') = o.name
                  OR (o.bucket_id = 'post-images'
                      AND public._post_images_ref_matches(
                            uep.metadata_payload ->> 'passport_image_url', o.name))
                  OR (o.bucket_id <> 'post-images'
                      AND NULLIF(pg_catalog.btrim(
                            uep.metadata_payload ->> 'passport_image_url'), '') = o.name)
                )
           )
       -- It is the owner's current profile photo.
       AND NOT (
             o.bucket_id = 'post-images'
             AND EXISTS (
               SELECT 1
                 FROM public.user_profiles profile
                WHERE profile.id = p_owner
                  AND public._post_images_ref_matches(profile.avatar_url, o.name)
             )
           )
  ),
  expanded AS (
    SELECT u.bucket_id, u.name FROM unshared u
    UNION
    -- Post photo thumbnails live next to the original (private bucket only).
    SELECT u.bucket_id, u.name || '.thumb.jpg'
      FROM unshared u
     WHERE u.bucket_id = 'private-post-passport-media'
       AND pg_catalog.right(u.name, 10) <> '.thumb.jpg'
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('bucket_id', e.bucket_id, 'name', e.name)
             ORDER BY e.bucket_id, e.name
           ),
           '[]'::jsonb
         )
    FROM expanded e;
$$;

COMMENT ON FUNCTION private.post_media_unreferenced_objects(uuid, text[]) IS
  'Of the given post media refs, the owner''s own Storage objects (and private thumbnails) that no live post, live Passport entry or the current profile photo uses: [{bucket_id, name}]. For delete_post and remove_post_image after their owner check.';

REVOKE ALL ON FUNCTION private.post_media_unreferenced_objects(uuid, text[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.post_media_unreferenced_objects(uuid, text[])
  TO service_role;

-- ---------------------------------------------------------------------------
-- delete_post returns the media objects only this post used
-- ---------------------------------------------------------------------------
-- The return type changes (void -> jsonb), which CREATE OR REPLACE cannot do.
-- Drop and create in this transaction; PostgREST keeps the same name and
-- argument, and callers that ignore the result are unaffected.
DROP FUNCTION public.delete_post(uuid);

CREATE FUNCTION public.delete_post(target_post_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _caller uuid := auth.uid();
  _refs text[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(up.image_urls, '{}'::text[])
         || COALESCE(up.media_storage_paths, '{}'::text[])
         || ARRAY[up.image_url]
    INTO _refs
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.user_id = _caller
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found or not owned by caller' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.user_posts
     SET deleted = true,
         updated_at = pg_catalog.now()
   WHERE id = target_post_id
     AND user_id = _caller;

  -- The post is soft-deleted above, so its own refs no longer count.
  RETURN pg_catalog.jsonb_build_object(
    'post_id', target_post_id,
    'deleted', true,
    'media_objects', private.post_media_unreferenced_objects(_caller, _refs)
  );
END;
$$;

COMMENT ON FUNCTION public.delete_post(uuid) IS
  'Soft-deletes the caller''s post and returns {post_id, deleted, media_objects: [{bucket_id, name}]}: the caller''s own Storage objects (and private thumbnails) that no other live post, live Passport entry or the current profile photo uses. The app removes them through the Storage API. Repeatable; refuses posts the caller does not own.';

REVOKE ALL ON FUNCTION public.delete_post(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_post(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- remove_post_image returns the media object the post no longer uses
-- ---------------------------------------------------------------------------
-- Same body as before (drop every occurrence of the ref, keep image_url the
-- first remaining ref, recompute media_storage_paths), with search_path
-- pinned. The return type changes (text[] -> jsonb): DROP and CREATE in this
-- transaction, then the same grants as before (authenticated, service_role).
-- Apps before this migration ignore the result. image_urls in the result is
-- what the old text[] result held.
DROP FUNCTION public.remove_post_image(uuid, text);

CREATE FUNCTION public.remove_post_image(target_post_id uuid, url_to_remove text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _caller uuid := auth.uid();
  _before text[];
  _result text[];
  _objects jsonb := '[]'::jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT up.image_urls
    INTO _before
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.user_id = _caller
     AND up.deleted = false
   FOR UPDATE;

  UPDATE public.user_posts
     SET image_urls = pg_catalog.array_remove(image_urls, url_to_remove),
         image_url = CASE
           WHEN pg_catalog.array_length(
                  pg_catalog.array_remove(image_urls, url_to_remove), 1) > 0
           THEN (pg_catalog.array_remove(image_urls, url_to_remove))[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(
           pg_catalog.array_remove(image_urls, url_to_remove)
         ),
         updated_at = pg_catalog.now()
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
  RETURNING image_urls INTO _result;

  IF _result IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  -- Only a ref the post actually held. The update above already counts: the
  -- post's remaining refs keep an object that is still shown.
  IF url_to_remove = ANY(COALESCE(_before, '{}'::text[])) THEN
    _objects := private.post_media_unreferenced_objects(
      _caller,
      ARRAY[url_to_remove]
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'post_id', target_post_id,
    'image_urls', pg_catalog.to_jsonb(_result),
    'media_objects', _objects
  );
END;
$$;

COMMENT ON FUNCTION public.remove_post_image(uuid, text) IS
  'Removes one media ref from the caller''s live post and returns {post_id, image_urls, media_objects: [{bucket_id, name}]}: the remaining refs, and the removed ref''s Storage object (and private thumbnail) when it is the caller''s own and no live post, live Passport entry or the current profile photo still uses it. The app removes those through the Storage API.';

REVOKE ALL ON FUNCTION public.remove_post_image(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_post_image(uuid, text)
  TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
