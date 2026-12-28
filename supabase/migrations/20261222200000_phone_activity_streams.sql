-- Forward only: routes, pace and elevation the phone's own health store recorded.
--
-- What this adds
--   health_activity_streams.source     now also 'apple_health' and 'health_connect'. The stored
--                                      shape is the one Garmin uses, so splits, graphs, best
--                                      efforts and route maps work on it unchanged.
--   public.save_my_activity_streams(bigint, jsonb, jsonb)
--                                      the owner's app stores what the phone recorded for one
--                                      of their own Apple Health or Health Connect activities.
--   public.get_my_activity_streams(bigint)
--                                      the owner reads it back, on any phone and any server.
--
-- Rules
--   * Garmin first (SPEC-06): an activity Garmin supplied, or a manual one, is refused, and when
--     Garmin takes a phone activity over, the phone's samples and best efforts go. Otherwise
--     Garmin's samples would be stored under the phone's name, without the credit they need.
--   * Heart rate is refused: it stays on the phone, as before.
--   * The full route stays readable by its owner only. get_post_activity_details still returns no
--     coordinates, and a post still gets only the stretch set_post_route is given.
--
-- Additive: older app builds do not call these.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.health_activity_streams
  DROP CONSTRAINT health_activity_streams_source_check,
  ADD CONSTRAINT health_activity_streams_source_check
    CHECK (source IN ('garmin', 'apple_health', 'health_connect'));

-- p_streams is {"t":[seconds],"dist":[m],"speed":[m/s],"elev":[m],"lat":[],"lng":[]}: "t" goes up,
-- every other list is as long as "t" and may hold nulls. p_laps is a list of
-- {index,start_offset_s,duration_s,distance_m,avg_speed_mps}.
CREATE FUNCTION public.save_my_activity_streams(p_activity_id bigint, p_streams jsonb, p_laps jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_source text;
  v_points integer;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  -- The row lock keeps Garmin from taking the activity over halfway.
  SELECT ha.source INTO v_source FROM public.health_activities AS ha
   WHERE ha.id = p_activity_id AND ha.user_id = v_caller
     FOR UPDATE;
  IF NOT FOUND OR v_source NOT IN ('apple_health', 'health_connect') THEN
    RAISE EXCEPTION 'Not a phone activity of the caller' USING ERRCODE = '42501';
  END IF;

  -- Each step is checked before the next one relies on it.
  IF jsonb_typeof(p_streams) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_laps) IS DISTINCT FROM 'array'
     OR octet_length(p_streams::text) + octet_length(p_laps::text) > 1048576
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v)
                 WHERE e.k NOT IN ('t', 'dist', 'speed', 'elev', 'lat', 'lng')
                    OR jsonb_typeof(e.v) <> 'array')
     OR NOT p_streams ?& ARRAY['t', 'dist'] THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;
  v_points := jsonb_array_length(p_streams -> 't');
  IF v_points NOT BETWEEN 2 AND 5000
     OR jsonb_array_length(p_laps) > 500
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v)
                 WHERE jsonb_array_length(e.v) <> v_points)
     OR EXISTS (SELECT 1 FROM jsonb_each(p_streams) AS e(k, v), jsonb_array_elements(e.v) AS x(v)
                 WHERE CASE jsonb_typeof(x.v)
                         WHEN 'null' THEN e.k = 't'
                         WHEN 'number' THEN abs((x.v #>> '{}')::numeric) > CASE e.k
                           WHEN 'lat' THEN 90 WHEN 'lng' THEN 180 WHEN 'speed' THEN 200
                           WHEN 'elev' THEN 20000 ELSE 10000000 END
                         ELSE true END) THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1
               FROM (SELECT (x.v #>> '{}')::numeric AS s,
                            lag((x.v #>> '{}')::numeric, 1, -1) OVER (ORDER BY x.ord) AS before
                       FROM jsonb_array_elements(p_streams -> 't') WITH ORDINALITY AS x(v, ord)) AS q
              WHERE q.s <= q.before)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_laps) AS l(v)
                 WHERE CASE WHEN jsonb_typeof(l.v) <> 'object' THEN true
                            ELSE EXISTS (SELECT 1 FROM jsonb_each(l.v) AS f(k, v)
                                          WHERE f.k NOT IN ('index', 'start_offset_s', 'duration_s',
                                                            'distance_m', 'avg_speed_mps')
                                             OR jsonb_typeof(f.v) NOT IN ('number', 'null')) END) THEN
    RAISE EXCEPTION 'Invalid samples' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.health_activity_streams AS s (activity_id, user_id, source, streams, laps, updated_at)
  VALUES (p_activity_id, v_caller, v_source, p_streams, p_laps, now())
  ON CONFLICT (activity_id) DO UPDATE
     SET source = EXCLUDED.source, streams = EXCLUDED.streams, laps = EXCLUDED.laps,
         updated_at = EXCLUDED.updated_at
   WHERE s.user_id = EXCLUDED.user_id;
END;
$function$;

CREATE FUNCTION public.get_my_activity_streams(p_activity_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT jsonb_build_object('source', s.source, 'streams', s.streams, 'laps', s.laps)
    FROM public.health_activity_streams AS s
   WHERE s.activity_id = p_activity_id AND s.user_id = auth.uid();
$function$;

-- Runs before saker_semantic.garmin_upsert_activity stores Garmin's own samples.
CREATE FUNCTION private.health_activities_drop_phone_streams()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM public.health_activity_streams AS s
   WHERE s.activity_id = NEW.id AND s.source <> 'garmin';
  IF FOUND THEN
    DELETE FROM private.activity_best_efforts AS e WHERE e.activity_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER health_activities_drop_phone_streams
  AFTER UPDATE OF source ON public.health_activities
  FOR EACH ROW
  WHEN (NEW.source = 'garmin' AND OLD.source IS DISTINCT FROM 'garmin')
  EXECUTE FUNCTION private.health_activities_drop_phone_streams();

REVOKE ALL ON FUNCTION private.health_activities_drop_phone_streams() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.save_my_activity_streams(bigint, jsonb, jsonb) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_my_activity_streams(bigint) FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.save_my_activity_streams(bigint, jsonb, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_activity_streams(bigint) TO authenticated;

COMMENT ON FUNCTION public.save_my_activity_streams(bigint, jsonb, jsonb) IS
  'Stores the route, pace, elevation and laps the phone recorded for the caller''s own Apple Health or Health Connect activity. Never heart rate.';
COMMENT ON FUNCTION public.get_my_activity_streams(bigint) IS
  'The caller''s own samples and laps for one activity, or null.';

COMMIT;
