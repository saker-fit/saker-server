-- Forward only: splits, graphs and best efforts for the people who may see an activity.
--
-- What this adds
--   private.activity_best_efforts      the fastest time over each standard distance inside one
--                                      recorded run (400 m to 50K), from its GPS samples.
--                                      Written only by a trigger on health_activity_streams.
--   public.get_my_activity_best_efforts(bigint)
--                                      the caller's own best efforts with their rank.
--   public.get_post_activity_details(uuid)
--                                      samples, laps and best efforts behind an activity post,
--                                      for anyone who may see that post.
--
-- What a viewer gets (the author's existing switches, private.saker_post_viewer_visibility)
--   * nothing unless the post is visible to them and activity_visibility reaches them;
--   * heart rate (samples and laps) only with share_heart_rate;
--   * best efforts only with share_run_performances;
--   * never latitude or longitude, not even for the author: the route is shared only as the
--     picture its owner chose. Cadence and power are not returned either.
--   The answer never says that something was held back.
--
-- Best efforts
--   * Runs with GPS only (a treadmill's distance is an estimate). Elapsed time, so a pause
--     inside the distance counts, interpolated between samples. A run with any effort faster
--     than a world record is a GPS fault and stores none.
--   * Rank 1 to 3 is judged as of the run, against earlier runs only. It needs one real earlier
--     time over that distance: an effort from samples, or a whole run of about that length (the
--     buckets the PR badges use). A longer earlier run without samples can only lower the rank,
--     by its average pace. A first time over a distance has no rank.
--
-- Garmin data is shown inside Saker Cloud only. Nothing here is reachable by the federation
-- API, and posts with Garmin data already stay off other servers (4.1).
--
-- Additive: older app builds do not call these. Rows cascade from the activity.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.activity_best_efforts (
  activity_id bigint NOT NULL REFERENCES public.health_activities (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  label       text NOT NULL,
  meters      double precision NOT NULL CHECK (meters > 0),
  seconds     double precision NOT NULL CHECK (seconds > 0),
  PRIMARY KEY (activity_id, label)
);
CREATE INDEX activity_best_efforts_user_label_idx
  ON private.activity_best_efforts (user_id, label);
ALTER TABLE private.activity_best_efforts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.activity_best_efforts
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- The distances, and a floor a little under each men's world record.
CREATE FUNCTION private.activity_best_effort_distances()
RETURNS TABLE (label text, meters double precision, floor_seconds double precision)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  VALUES
    ('400 m'::text, 400::double precision, 42::double precision),
    ('1/2 mile', 804.672, 99),
    ('1K', 1000, 130),
    ('1 mile', 1609.344, 220),
    ('2 mile', 3218.688, 470),
    ('5K', 5000, 750),
    ('10K', 10000, 1560),
    ('15K', 15000, 2450),
    ('10 mile', 16093.44, 2620),
    ('20K', 20000, 3290),
    ('Half marathon', 21097.5, 3400),
    ('30K', 30000, 5150),
    ('Marathon', 42195, 7150),
    ('50K', 50000, 9300);
$function$;

CREATE FUNCTION private.activity_best_efforts_from_streams(p_streams jsonb)
RETURNS TABLE (label text, meters double precision, seconds double precision)
LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  t double precision[];
  d double precision[];
  n integer;
  i integer;
  j integer;
  r record;
  v_goal double precision;
  v_time double precision;
  v_best double precision;
  v_labels text[] := '{}';
  v_meters double precision[] := '{}';
  v_seconds double precision[] := '{}';
BEGIN
  IF jsonb_typeof(p_streams -> 't') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_streams -> 'dist') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_streams -> 'lat') IS DISTINCT FROM 'array' THEN
    RETURN;
  END IF;

  -- Samples with both a time and a distance, one per second, distance never going back.
  WITH raw AS (
    SELECT (a.v #>> '{}')::double precision AS s, max((b.v #>> '{}')::double precision) AS m
      FROM jsonb_array_elements(p_streams -> 't') WITH ORDINALITY AS a(v, ord)
      JOIN jsonb_array_elements(p_streams -> 'dist') WITH ORDINALITY AS b(v, ord) USING (ord)
     WHERE jsonb_typeof(a.v) = 'number' AND jsonb_typeof(b.v) = 'number'
     GROUP BY 1
  ), clean AS (
    SELECT raw.s, max(raw.m) OVER (ORDER BY raw.s) AS m FROM raw
  )
  SELECT array_agg(clean.s ORDER BY clean.s), array_agg(clean.m ORDER BY clean.s)
    INTO t, d FROM clean;
  n := COALESCE(cardinality(t), 0);
  IF n < 10 THEN RETURN; END IF;

  FOR r IN SELECT * FROM private.activity_best_effort_distances() AS x ORDER BY x.meters LOOP
    EXIT WHEN d[n] - d[1] < r.meters;
    v_best := NULL;
    j := 1;
    FOR i IN 1..n LOOP
      v_goal := d[i] + r.meters;
      WHILE j <= n AND d[j] < v_goal LOOP
        j := j + 1;
      END LOOP;
      EXIT WHEN j > n;
      -- d[j - 1] < v_goal <= d[j], so the divisor is above zero.
      v_time := t[j - 1] + (v_goal - d[j - 1]) / (d[j] - d[j - 1]) * (t[j] - t[j - 1]) - t[i];
      IF v_best IS NULL OR v_time < v_best THEN
        v_best := v_time;
      END IF;
    END LOOP;
    CONTINUE WHEN v_best IS NULL;
    IF v_best < r.floor_seconds THEN
      RETURN; -- a GPS jump: none of this run's efforts can be trusted
    END IF;
    v_labels := v_labels || r.label;
    v_meters := v_meters || r.meters;
    v_seconds := v_seconds || v_best;
  END LOOP;

  RETURN QUERY SELECT * FROM unnest(v_labels, v_meters, v_seconds);
END;
$function$;

CREATE FUNCTION private.activity_best_efforts_store(p_activity_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM private.activity_best_efforts AS e WHERE e.activity_id = p_activity_id;
  INSERT INTO private.activity_best_efforts (activity_id, user_id, label, meters, seconds)
  SELECT ha.id, ha.user_id, b.label, b.meters, b.seconds
    FROM public.health_activity_streams AS s
    JOIN public.health_activities AS ha ON ha.id = s.activity_id AND ha.user_id = s.user_id
    CROSS JOIN LATERAL private.activity_best_efforts_from_streams(s.streams) AS b
   WHERE s.activity_id = p_activity_id
     AND ha.activity_type = 'running';
END;
$function$;

-- Best efforts are an extra: a fault here must never lose the activity Garmin sent.
CREATE FUNCTION private.health_activity_streams_best_efforts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  BEGIN
    PERFORM private.activity_best_efforts_store(NEW.activity_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Best efforts not stored for activity %: %', NEW.activity_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

CREATE TRIGGER health_activity_streams_best_efforts
  AFTER INSERT OR UPDATE OF streams ON public.health_activity_streams
  FOR EACH ROW EXECUTE FUNCTION private.health_activity_streams_best_efforts();

-- [{label, meters, seconds, rank}], shortest first. rank is 1, 2, 3 or null.
CREATE FUNCTION private.activity_best_efforts_ranked(p_activity_id bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  WITH target AS (
    SELECT ha.id, ha.user_id, ha.start_time
      FROM public.health_activities AS ha WHERE ha.id = p_activity_id
  ),
  mine AS (
    SELECT e.label, e.meters, e.seconds
      FROM private.activity_best_efforts AS e WHERE e.activity_id = p_activity_id
  ),
  earlier AS (
    SELECT ha.id, ha.distance_m::double precision AS distance_m,
           ha.duration_seconds::double precision AS duration_seconds
      FROM public.health_activities AS ha
      JOIN target AS t ON ha.user_id = t.user_id
     WHERE ha.activity_type = 'running'
       AND (ha.start_time < t.start_time OR (ha.start_time = t.start_time AND ha.id < t.id))
  ),
  times AS (
    -- Earlier efforts from samples.
    SELECT m.label, e.seconds, true AS real_time
      FROM mine AS m
      JOIN private.activity_best_efforts AS e ON e.label = m.label
      JOIN earlier AS r ON r.id = e.activity_id
    UNION ALL
    -- Earlier runs without samples: at least as fast as their average pace over the distance.
    SELECT m.label, r.duration_seconds * m.meters / r.distance_m, r.distance_m <= m.meters * 1.05
      FROM mine AS m
      JOIN earlier AS r ON r.distance_m >= m.meters * 0.95 AND r.duration_seconds > 0
     WHERE NOT EXISTS (SELECT 1 FROM private.activity_best_efforts AS e WHERE e.activity_id = r.id)
  ),
  ranked AS (
    SELECT m.label, m.meters, m.seconds,
           CASE WHEN COALESCE(bool_or(x.real_time), false)
                THEN 1 + count(*) FILTER (WHERE x.seconds < m.seconds) END AS place
      FROM mine AS m LEFT JOIN times AS x ON x.label = m.label
     GROUP BY m.label, m.meters, m.seconds
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'label', r.label,
           'meters', r.meters,
           'seconds', round(r.seconds::numeric, 1),
           'rank', CASE WHEN r.place <= 3 THEN r.place END) ORDER BY r.meters), '[]'::jsonb)
    FROM ranked AS r;
$function$;

CREATE FUNCTION public.get_my_activity_best_efforts(p_activity_id bigint)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.health_activities AS ha
                  WHERE ha.id = p_activity_id AND ha.user_id = auth.uid()) THEN
    RETURN '[]'::jsonb;
  END IF;
  RETURN private.activity_best_efforts_ranked(p_activity_id);
END;
$function$;

CREATE FUNCTION public.get_post_activity_details(target_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_owner uuid;
  v_activity bigint;
  v_summary jsonb;
  v_streams jsonb;
  v_laps jsonb;
  v_source text;
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT up.user_id, up.activity_id INTO v_owner, v_activity
    FROM public.user_posts AS up
   WHERE up.id = target_post_id
     AND up.post_type = 'activity'
     AND up.activity_id IS NOT NULL
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;
  IF NOT FOUND OR NOT public._can_view_post(v_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, v_owner);
  IF v_vis.activity IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  SELECT s.source, s.streams, s.laps, ha.summary
    INTO v_source, v_streams, v_laps, v_summary
    FROM public.health_activity_streams AS s
    JOIN public.health_activities AS ha ON ha.id = s.activity_id
   WHERE s.activity_id = v_activity AND s.user_id = v_owner AND ha.user_id = v_owner;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN jsonb_build_object(
    'source', v_source,
    'device_name', v_summary ->> 'device_name',
    'elevation_gain_m', v_summary -> 'elevation_gain_m',
    -- Named keys only, so a key added to the stored samples later is not shared by accident.
    'streams', jsonb_strip_nulls(jsonb_build_object(
      't', v_streams -> 't',
      'dist', v_streams -> 'dist',
      'speed', v_streams -> 'speed',
      'elev', v_streams -> 'elev',
      'hr', CASE WHEN v_vis.heart_rate IS TRUE THEN v_streams -> 'hr' END)),
    'laps', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'index', l.v -> 'index',
               'start_offset_s', l.v -> 'start_offset_s',
               'duration_s', l.v -> 'duration_s',
               'distance_m', l.v -> 'distance_m',
               'avg_speed_mps', l.v -> 'avg_speed_mps',
               'elevation_gain_m', l.v -> 'elevation_gain_m',
               'avg_hr', CASE WHEN v_vis.heart_rate IS TRUE THEN l.v -> 'avg_hr' END,
               'max_hr', CASE WHEN v_vis.heart_rate IS TRUE THEN l.v -> 'max_hr' END)) ORDER BY l.ord)
        FROM jsonb_array_elements(v_laps) WITH ORDINALITY AS l(v, ord)
       WHERE jsonb_typeof(l.v) = 'object'), '[]'::jsonb),
    'best_efforts', CASE WHEN v_vis.run_performances IS TRUE
      THEN private.activity_best_efforts_ranked(v_activity) ELSE '[]'::jsonb END);
END;
$function$;

REVOKE ALL ON FUNCTION private.activity_best_effort_distances() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.activity_best_efforts_from_streams(jsonb) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.activity_best_efforts_store(bigint) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.health_activity_streams_best_efforts() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.activity_best_efforts_ranked(bigint) FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_my_activity_best_efforts(bigint) FROM PUBLIC, anon, service_role, saker_semantic;
REVOKE ALL ON FUNCTION public.get_post_activity_details(uuid) FROM PUBLIC, anon, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_my_activity_best_efforts(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_post_activity_details(uuid) TO authenticated;

COMMENT ON FUNCTION public.get_post_activity_details(uuid) IS
  'Samples, laps and best efforts behind an activity post, limited by the author''s sharing settings. Never returns coordinates.';

-- Activities that already have samples.
SELECT private.activity_best_efforts_store(s.activity_id) FROM public.health_activity_streams AS s;

COMMIT;
