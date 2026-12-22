-- Forward only: the route behind an activity post's map picture, so it opens as a real map.
--
-- What this adds
--   private.post_routes                the stretch of route one map picture shows. The app cuts
--                                      the hidden start and end off before sending it, so the
--                                      points the owner hides never reach this table.
--   public.set_post_route(uuid, text, text, jsonb)
--                                      the post's owner attaches the route to a map picture
--                                      that is already in the post.
--   public.get_post_route(uuid)        the route, for anyone who may see the post.
--
-- Who sees it
--   * exactly the people who see the map picture: the same post check, nothing without an
--     account, and nothing once the picture has left the post. Removing the picture or deleting
--     the post also deletes the route (trigger on user_posts).
--   * the full recorded route in health_activity_streams stays readable by its owner only, and
--     get_post_activity_details still returns no coordinates.
--
-- Garmin data is shown inside Saker Cloud only. Nothing here is reachable by the federation
-- API, and posts with Garmin data already stay off other servers (4.1).
--
-- Additive: older app builds do not call these and keep posting the picture alone.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.post_routes (
  post_id    uuid PRIMARY KEY REFERENCES public.user_posts (id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  image_path text NOT NULL,
  style      text NOT NULL CHECK (style ~ '^[a-z][a-z0-9_]{0,31}$'),
  segments   jsonb NOT NULL CHECK (jsonb_typeof(segments) = 'array'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX post_routes_user_id_idx ON private.post_routes (user_id);
ALTER TABLE private.post_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.post_routes
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- p_segments is [[[lat, lng], ...], ...]: at most 100 stretches and 5,000 points in all.
CREATE FUNCTION public.set_post_route(
  target_post_id uuid, p_image_path text, p_style text, p_segments jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_segments jsonb;
  v_points integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_style IS NULL OR p_style !~ '^[a-z][a-z0-9_]{0,31}$'
     OR jsonb_typeof(p_segments) IS DISTINCT FROM 'array'
     OR pg_column_size(p_segments) > 524288
     OR jsonb_array_length(p_segments) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid route' USING ERRCODE = '22023';
  END IF;

  -- The row lock keeps the picture in the post until the route is stored.
  PERFORM 1 FROM public.user_posts AS up
   WHERE up.id = target_post_id
     AND up.user_id = v_caller
     AND up.post_type = 'activity'
     AND up.deleted = false
     AND p_image_path = ANY (up.image_urls)
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found or not owned by caller' USING ERRCODE = '42501';
  END IF;

  -- Each step is checked before the next one relies on it.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_segments) AS s(v)
              WHERE jsonb_typeof(s.v) <> 'array') THEN
    RAISE EXCEPTION 'Invalid route' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO v_points
    FROM jsonb_array_elements(p_segments) AS s(v), jsonb_array_elements(s.v) AS p(v);
  IF v_points NOT BETWEEN 2 AND 5000
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_segments) AS s(v)
                 WHERE jsonb_array_length(s.v) < 2)
     OR EXISTS (SELECT 1
                  FROM jsonb_array_elements(p_segments) AS s(v), jsonb_array_elements(s.v) AS p(v)
                 WHERE CASE WHEN jsonb_typeof(p.v) <> 'array' THEN true
                            WHEN jsonb_array_length(p.v) <> 2 THEN true
                            WHEN jsonb_typeof(p.v -> 0) <> 'number'
                              OR jsonb_typeof(p.v -> 1) <> 'number' THEN true
                            ELSE abs((p.v ->> 0)::numeric) > 90
                              OR abs((p.v ->> 1)::numeric) > 180 END) THEN
    RAISE EXCEPTION 'Invalid route' USING ERRCODE = '22023';
  END IF;

  -- Five decimals, about a metre.
  SELECT jsonb_agg(x.points ORDER BY x.ord) INTO v_segments
    FROM (SELECT s.ord, jsonb_agg(jsonb_build_array(
                   round((p.v ->> 0)::numeric, 5), round((p.v ->> 1)::numeric, 5)) ORDER BY p.ord) AS points
            FROM jsonb_array_elements(p_segments) WITH ORDINALITY AS s(v, ord),
                 jsonb_array_elements(s.v) WITH ORDINALITY AS p(v, ord)
           GROUP BY s.ord) AS x;

  INSERT INTO private.post_routes AS r (post_id, user_id, image_path, style, segments)
  VALUES (target_post_id, v_caller, p_image_path, p_style, v_segments)
  ON CONFLICT (post_id) DO UPDATE
     SET image_path = EXCLUDED.image_path, style = EXCLUDED.style,
         segments = EXCLUDED.segments, created_at = now();
END;
$function$;

CREATE FUNCTION public.get_post_route(target_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_route jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT public._can_view_post(v_caller, target_post_id) THEN
    RETURN NULL;
  END IF;
  -- The credit a Garmin route needs comes from the activity's own data.
  SELECT jsonb_strip_nulls(jsonb_build_object(
           'style', r.style,
           'segments', r.segments,
           'source', s.source,
           'device_name', ha.summary ->> 'device_name'))
    INTO v_route
    FROM private.post_routes AS r
    JOIN public.user_posts AS up ON up.id = r.post_id AND up.user_id = r.user_id
    LEFT JOIN public.health_activities AS ha ON ha.id = up.activity_id AND ha.user_id = up.user_id
    LEFT JOIN public.health_activity_streams AS s ON s.activity_id = ha.id AND s.user_id = ha.user_id
   WHERE r.post_id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false
     AND r.image_path = ANY (up.image_urls);
  RETURN v_route;
END;
$function$;

CREATE FUNCTION private.post_routes_follow_picture()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM private.post_routes AS r
   WHERE r.post_id = NEW.id
     AND (NEW.deleted OR (r.image_path = ANY (NEW.image_urls)) IS NOT TRUE);
  RETURN NULL;
END;
$function$;

CREATE TRIGGER user_posts_route_follows_picture
  AFTER UPDATE OF image_urls, deleted ON public.user_posts
  FOR EACH ROW
  WHEN (NEW.deleted IS DISTINCT FROM OLD.deleted OR NEW.image_urls IS DISTINCT FROM OLD.image_urls)
  EXECUTE FUNCTION private.post_routes_follow_picture();

REVOKE ALL ON FUNCTION private.post_routes_follow_picture() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.set_post_route(uuid, text, text, jsonb) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_post_route(uuid) FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.set_post_route(uuid, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_post_route(uuid) TO authenticated;

COMMENT ON TABLE private.post_routes IS
  'The stretch of route shown by a post''s map picture, with the hidden start and end already cut off by the app. Deleted with the picture.';
COMMENT ON FUNCTION public.get_post_route(uuid) IS
  'The route behind a post''s map picture, for people who may see the post.';

COMMIT;
