-- Local self-host forward correction. Historical raw refs remain stored, but a
-- visible surface can grant private Storage access only to its author's paths.
-- Legacy HTTP references stay compatible; this never makes public bytes private.
BEGIN;

CREATE OR REPLACE FUNCTION public._can_read_private_post_passport_media_path(p_caller_id uuid, p_storage_path text) RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  _trimmed_path TEXT := NULLIF(btrim(p_storage_path), '');
BEGIN
  IF p_caller_id IS NULL OR p_caller_id IS DISTINCT FROM auth.uid()
     OR _trimmed_path IS NULL OR p_storage_path IS DISTINCT FROM _trimmed_path THEN
    RETURN false;
  END IF;

  IF split_part(_trimmed_path, '/', 1) = p_caller_id::TEXT THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.user_posts up
     WHERE up.deleted = false
       AND split_part(_trimmed_path, '/', 1) = up.user_id::text
       AND public._can_view_post(p_caller_id, up.id)
       AND (
         _trimmed_path = ANY(COALESCE(up.media_storage_paths, '{}'::TEXT[]))
         OR _trimmed_path = ANY(COALESCE(up.image_urls, '{}'::TEXT[]))
         OR _trimmed_path = NULLIF(btrim(up.image_url), '')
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
       AND split_part(_trimmed_path, '/', 1) = uep.user_id::text
       AND NULLIF(btrim(uep.passport_image_storage_path), '') = _trimmed_path
       AND public._can_see_user(p_caller_id, uep.user_id)
       AND public._can_see_section(p_caller_id, uep.user_id, 'show_hardware')
  );
END;
$$;

COMMENT ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
IS 'Current authenticated subject only; visible post/Passport refs must belong to their author. Existing foreign refs are quarantined without rewriting history.';
REVOKE ALL ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
 FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._can_read_private_post_passport_media_path(uuid,text)
 TO authenticated, service_role;

-- Serialize read/modify/write attachment operations. An exact duplicate at
-- capacity is a no-op, not a second attachment or a capacity failure.
CREATE OR REPLACE FUNCTION public.append_post_image(
  target_post_id UUID,
  new_url TEXT
)
RETURNS TEXT[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _result TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NULLIF(btrim(new_url), '') IS NULL THEN
    RAISE EXCEPTION 'Media reference required';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
   FOR UPDATE;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  IF new_url = ANY(_current) THEN
    RETURN _current;
  END IF;

  IF array_length(_current, 1) >= 5 THEN
    RAISE EXCEPTION 'Maximum 5 images per post';
  END IF;

  _result := _current || ARRAY[new_url];

  UPDATE public.user_posts
     SET image_urls = _result,
         image_url = _result[1],
         media_storage_paths = public.post_media_storage_paths(_result),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN _result;
END;
$$;
REVOKE ALL ON FUNCTION public.append_post_image(uuid,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.append_post_image(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reorder_post_images(
  target_post_id UUID,
  new_order TEXT[]
)
RETURNS TEXT[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _sorted TEXT[];
  _new_sorted TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
   FOR UPDATE;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  SELECT array_agg(u ORDER BY u) INTO _sorted FROM unnest(_current) AS u;
  SELECT array_agg(u ORDER BY u) INTO _new_sorted FROM unnest(new_order) AS u;

  IF _sorted IS DISTINCT FROM _new_sorted THEN
    RAISE EXCEPTION 'new_order must contain exactly the same URLs';
  END IF;

  UPDATE public.user_posts
     SET image_urls = new_order,
         image_url = CASE
           WHEN array_length(new_order, 1) > 0 THEN new_order[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(new_order),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN new_order;
END;
$$;
REVOKE ALL ON FUNCTION public.reorder_post_images(uuid,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reorder_post_images(uuid,text[]) TO authenticated;

-- Trigger execution itself needs no callable client API or privileged helper.
-- Validate additions only: legacy malformed refs may be detached incrementally,
-- and unrelated caption/metric updates remain available after this correction.
CREATE FUNCTION public.guard_post_private_media_ownership()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  _new_refs text[];
  _old_refs text[] := '{}'::text[];
  _ref text;
BEGIN
  _new_refs := COALESCE(NEW.image_urls, '{}'::text[])
    || COALESCE(NEW.media_storage_paths, '{}'::text[])
    || ARRAY[NEW.image_url,
      NEW.passport_payload -> 'passport_media' ->> 'storage_path',
      NEW.passport_payload ->> 'passport_image_url'];
  IF TG_OP = 'UPDATE' THEN
    _old_refs := COALESCE(OLD.image_urls, '{}'::text[])
      || COALESCE(OLD.media_storage_paths, '{}'::text[])
      || ARRAY[OLD.image_url,
        OLD.passport_payload -> 'passport_media' ->> 'storage_path',
        OLD.passport_payload ->> 'passport_image_url'];
  END IF;
  FOR _ref IN SELECT DISTINCT ref FROM unnest(_new_refs) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND NOT (ref ~* '^https?://')
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL OR _ref IS DISTINCT FROM btrim(_ref)
       OR split_part(_ref, '/', 1) <> NEW.user_id::text
       OR length(_ref) <= length(NEW.user_id::text) + 1 THEN
      RAISE EXCEPTION 'Private media must belong to the surface owner'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_post_private_media_ownership()
 FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.guard_post_private_media_ownership()
IS 'Validates newly introduced raw private refs for RPC and table writes; no grants or RLS relaxation.';
CREATE TRIGGER zz_guard_post_private_media_ownership
BEFORE INSERT OR UPDATE OF user_id,image_url,image_urls,media_storage_paths,passport_payload
ON public.user_posts FOR EACH ROW
EXECUTE FUNCTION public.guard_post_private_media_ownership();

CREATE FUNCTION public.guard_passport_private_media_ownership()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  _old_refs text[] := '{}'::text[];
  _ref text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    _old_refs := ARRAY[OLD.passport_image_storage_path,
      OLD.metadata_payload ->> 'passport_image_url'];
  END IF;
  FOR _ref IN SELECT DISTINCT ref FROM unnest(ARRAY[
      NEW.passport_image_storage_path, NEW.metadata_payload ->> 'passport_image_url']) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND NOT (ref ~* '^https?://')
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL OR _ref IS DISTINCT FROM btrim(_ref)
       OR split_part(_ref, '/', 1) <> NEW.user_id::text
       OR length(_ref) <= length(NEW.user_id::text) + 1 THEN
      RAISE EXCEPTION 'Private media must belong to the surface owner'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_passport_private_media_ownership()
 FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION public.guard_passport_private_media_ownership()
IS 'Runs after canonical participation preparation; validates only new raw private media refs.';
CREATE TRIGGER zz_guard_passport_private_media_ownership
BEFORE INSERT OR UPDATE OF user_id,passport_image_storage_path,metadata_payload
ON public.user_event_participations FOR EACH ROW
EXECUTE FUNCTION public.guard_passport_private_media_ownership();

NOTIFY pgrst, 'reload schema';
COMMIT;
