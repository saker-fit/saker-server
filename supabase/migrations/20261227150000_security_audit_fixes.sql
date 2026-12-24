-- Forward only: fixes from the security audit of December 24, 2026 (round 8).
--
-- 1. get_post_activity_details: a hidden start and end stay hidden in the numbers too. The map of a
--    post leaves out the stretches its owner hides, but a viewer still got every sample of the
--    distance and time, so total distance minus drawn route gave the length of the hidden part, and
--    a few runs together the door. Now a viewer gets only the samples of the stretches the map
--    shows, counted from the first one, and no laps when something is hidden: "lap 2" starts
--    exactly one kilometre from the start. The owner still gets everything. saker_fed.api_post reads
--    through this function, so followers on other servers get the same.
-- 2. delete_health_activity hands back the pictures of the post that goes with the activity, as
--    delete_post does, so the app removes the files. They stayed in storage before.
-- 3. A muted club member stays muted after leaving and joining again.
-- 4. Club and challenge totals: the caller names the start of each day, so a window moved minute by
--    minute could find the time of someone else's activity. Day starts must now look like real ones.
--
-- No stored row changes. Safe to run while older app versions are in use.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Hidden start and end -------------------------------------------------------------------------

-- p_streams without the samples that p_segments (the route stored with a post's map) leaves out.
-- Unchanged when nothing is hidden. Null when the two cannot be matched: then nothing may be shown.
CREATE FUNCTION private.saker_streams_on_route(p_streams jsonb, p_segments jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $function$
DECLARE
  v_t numeric[];
  v_dist numeric[];
  v_lat double precision[];
  v_lng double precision[];
  v_way double precision[];
  v_segment jsonb;
  v_scale double precision;
  v_length double precision;
  v_previous integer := 0;
  v_from integer;
  v_to integer;
  v_froms integer[] := '{}';
  v_tos integer[] := '{}';
  v_t_shift numeric[] := '{}';
  v_dist_shift numeric[] := '{}';
  v_t_base numeric := 0;
  v_dist_base numeric := 0;
  v_first_dist numeric;
  v_last_dist numeric;
BEGIN
  IF jsonb_typeof(p_streams -> 't') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_streams -> 'lat') IS DISTINCT FROM 'array'
     OR jsonb_typeof(p_streams -> 'lng') IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;
  SELECT array_agg((x.v #>> '{}')::numeric ORDER BY x.i) INTO v_t
    FROM jsonb_array_elements(p_streams -> 't') WITH ORDINALITY AS x(v, i);
  SELECT array_agg((x.v #>> '{}')::numeric ORDER BY x.i) INTO v_dist
    FROM jsonb_array_elements(p_streams -> 'dist') WITH ORDINALITY AS x(v, i);
  SELECT array_agg((x.v #>> '{}')::double precision ORDER BY x.i) INTO v_lat
    FROM jsonb_array_elements(p_streams -> 'lat') WITH ORDINALITY AS x(v, i);
  SELECT array_agg((x.v #>> '{}')::double precision ORDER BY x.i) INTO v_lng
    FROM jsonb_array_elements(p_streams -> 'lng') WITH ORDINALITY AS x(v, i);

  -- Metres on a flat map around the route, close enough at this size.
  v_scale := cos(radians((p_segments -> 0 -> 0 ->> 0)::double precision)) * 111195;
  -- Metres covered up to each sample, drawn as straight lines.
  SELECT array_agg(q.way ORDER BY q.i) INTO v_way
    FROM (SELECT p.i, sum(COALESCE(sqrt(((p.lat - p.lat0) * 111195) ^ 2 + ((p.lng - p.lng0) * v_scale) ^ 2), 0))
                        OVER (ORDER BY p.i) AS way
            FROM (SELECT u.i, u.lat, u.lng,
                         lag(u.lat) OVER (PARTITION BY u.lat IS NULL OR u.lng IS NULL ORDER BY u.i) AS lat0,
                         lag(u.lng) OVER (PARTITION BY u.lat IS NULL OR u.lng IS NULL ORDER BY u.i) AS lng0
                    FROM unnest(v_lat, v_lng) WITH ORDINALITY AS u(lat, lng, i)) AS p) AS q;

  FOR v_segment IN SELECT s.v FROM jsonb_array_elements(p_segments) WITH ORDINALITY AS s(v, i) ORDER BY s.i LOOP
    -- The first sample after the stretch before it that is where this one starts.
    SELECT q.i INTO v_from
      FROM (SELECT d.i, d.away, min(d.away) OVER () AS nearest
              FROM (SELECT u.i, sqrt(((u.lat - (v_segment -> 0 ->> 0)::double precision) * 111195) ^ 2
                                   + ((u.lng - (v_segment -> 0 ->> 1)::double precision) * v_scale) ^ 2) AS away
                      FROM unnest(v_lat, v_lng) WITH ORDINALITY AS u(lat, lng, i)
                     WHERE u.i > v_previous AND u.lat IS NOT NULL AND u.lng IS NOT NULL) AS d) AS q
     WHERE q.nearest <= 60 AND q.away <= q.nearest + 1
     ORDER BY q.i LIMIT 1;
    IF v_from IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT sum(sqrt(((q.lat - q.lat0) * 111195) ^ 2 + ((q.lng - q.lng0) * v_scale) ^ 2)) INTO v_length
      FROM (SELECT (p.v ->> 0)::double precision AS lat, (p.v ->> 1)::double precision AS lng,
                   lag((p.v ->> 0)::double precision) OVER (ORDER BY p.i) AS lat0,
                   lag((p.v ->> 1)::double precision) OVER (ORDER BY p.i) AS lng0
              FROM jsonb_array_elements(v_segment) WITH ORDINALITY AS p(v, i)) AS q;
    -- Out and back passes the same corner twice: the end is where the way there is as long as drawn.
    SELECT q.i INTO v_to
      FROM (SELECT d.i, d.away, min(d.away) OVER () AS nearest
              FROM (SELECT u.i, sqrt(((u.lat - (v_segment -> -1 ->> 0)::double precision) * 111195) ^ 2
                                   + ((u.lng - (v_segment -> -1 ->> 1)::double precision) * v_scale) ^ 2) AS away
                      FROM unnest(v_lat, v_lng) WITH ORDINALITY AS u(lat, lng, i)
                     WHERE u.i > v_from AND u.lat IS NOT NULL AND u.lng IS NOT NULL) AS d) AS q
     WHERE q.nearest <= 60 AND q.away <= q.nearest + 5
     ORDER BY abs(v_way[q.i] - v_way[v_from] - v_length), q.i LIMIT 1;
    -- The drawn line cuts corners, so the samples may be somewhat longer, never much.
    IF v_to IS NULL OR abs(v_way[v_to] - v_way[v_from] - v_length) > 100 + 0.25 * v_length THEN
      RETURN NULL;
    END IF;
    v_froms := v_froms || v_from;
    v_tos := v_tos || v_to;
    v_previous := v_to;
  END LOOP;
  IF v_previous = 0 THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM unnest(v_lat, v_lng) WITH ORDINALITY AS u(lat, lng, i)
     WHERE u.lat IS NOT NULL AND u.lng IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM unnest(v_froms, v_tos) AS r(a, b) WHERE u.i BETWEEN r.a AND r.b)) THEN
    RETURN p_streams;
  END IF;

  -- The stretches follow each other without a gap, so nothing tells how long a hidden one was.
  FOR k IN 1 .. cardinality(v_froms) LOOP
    v_t_shift[k] := v_t_base - v_t[v_froms[k]];
    v_t_base := v_t_base + v_t[v_tos[k]] - v_t[v_froms[k]] + 1;
    SELECT min(d.v), max(d.v) INTO v_first_dist, v_last_dist
      FROM unnest(v_dist[v_froms[k] : v_tos[k]]) AS d(v);
    v_dist_shift[k] := v_dist_base - COALESCE(v_first_dist, 0);
    v_dist_base := v_dist_base + COALESCE(v_last_dist - v_first_dist, 0);
  END LOOP;
  RETURN (
    SELECT jsonb_object_agg(s.key, s.kept)
      FROM (SELECT e.key, jsonb_agg(CASE
                     WHEN jsonb_typeof(x.v) <> 'number' THEN x.v
                     WHEN e.key = 't' THEN to_jsonb((x.v #>> '{}')::numeric + v_t_shift[r.k])
                     WHEN e.key = 'dist' THEN to_jsonb(round((x.v #>> '{}')::numeric + v_dist_shift[r.k], 1))
                     ELSE x.v END ORDER BY x.i) AS kept
              FROM jsonb_each(p_streams) AS e(key, v)
             CROSS JOIN LATERAL jsonb_array_elements(e.v) WITH ORDINALITY AS x(v, i)
              JOIN unnest(v_froms, v_tos) WITH ORDINALITY AS r(a, b, k) ON x.i BETWEEN r.a AND r.b
             WHERE jsonb_typeof(e.v) = 'array'
             GROUP BY e.key) AS s);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_streams_on_route(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- As in 20261222100000, plus the hidden stretches.
CREATE OR REPLACE FUNCTION public.get_post_activity_details(target_post_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_owner uuid;
  v_activity bigint;
  v_summary jsonb;
  v_streams jsonb;
  v_shown jsonb;
  v_laps jsonb;
  v_route jsonb;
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

  IF v_caller <> v_owner THEN
    -- The map of this activity, on this post or on another one.
    SELECT r.segments INTO v_route
      FROM private.post_routes AS r
      JOIN public.user_posts AS up ON up.id = r.post_id AND up.user_id = r.user_id
     WHERE up.activity_id = v_activity AND up.user_id = v_owner AND up.deleted = false
     ORDER BY (r.post_id = target_post_id) DESC, r.created_at DESC
     LIMIT 1;
    IF FOUND THEN
      v_shown := private.saker_streams_on_route(v_streams, v_route);
      IF v_shown IS DISTINCT FROM v_streams THEN
        v_streams := COALESCE(v_shown, '{}'::jsonb);
        v_laps := '[]'::jsonb;
      END IF;
    END IF;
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
COMMENT ON FUNCTION public.get_post_activity_details(uuid) IS
  'Samples, laps and best efforts behind an activity post, limited by the author''s sharing settings. Never returns coordinates. Viewers get only the stretches the post''s map shows.';

-- 2. Pictures of a deleted activity ---------------------------------------------------------------

DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('public.delete_health_activity(bigint)'::regprocedure), chr(13), '');
  p record;
BEGIN
  FOR p IN
    SELECT * FROM (VALUES
      (E'  v_dismissed boolean := false;\n', E'  v_dismissed boolean := false;\n  v_refs text[];\n'),
      (E'  DELETE FROM public.health_activities AS a\n',
       E'  -- Its post goes with it, so note that post''s pictures first.\n'
       || E'  SELECT pg_catalog.array_agg(r.ref) INTO v_refs\n'
       || E'    FROM public.user_posts AS p,\n'
       || E'         pg_catalog.unnest(COALESCE(p.image_urls, ''{}''::text[])\n'
       || E'           || COALESCE(p.media_storage_paths, ''{}''::text[]) || ARRAY[p.image_url]) AS r(ref)\n'
       || E'   WHERE p.activity_id = p_activity_id AND p.user_id = v_uid;\n\n'
       || E'  DELETE FROM public.health_activities AS a\n'),
      (E'    ''dismissed'', v_dismissed\n',
       E'    ''dismissed'', v_dismissed,\n'
       || E'    ''media_objects'', private.post_media_unreferenced_objects(v_uid, v_refs)\n')
    ) AS v(old_text, new_text)
  LOOP
    IF (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text) <> 1 THEN
      RAISE EXCEPTION 'delete_health_activity does not have the expected shape; patch it by hand';
    END IF;
    v_def := replace(v_def, p.old_text, p.new_text);
  END LOOP;
  EXECUTE v_def;
END
$patch$;

-- 3. A mute outlasts leaving the club --------------------------------------------------------------

CREATE TABLE private.club_mutes (
  club_id     uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  muted_until timestamptz NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE INDEX club_mutes_user_idx ON private.club_mutes (user_id);
ALTER TABLE private.club_mutes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.club_mutes FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.club_mutes IS
  'Mutes of people who left a club before the mute ended. Given back when they join again.';

CREATE FUNCTION private.club_member_mute_kept()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Nothing to keep when the club or the account itself is being deleted.
    INSERT INTO private.club_mutes AS k (club_id, user_id, muted_until)
    SELECT OLD.club_id, OLD.user_id, OLD.muted_until
     WHERE EXISTS (SELECT 1 FROM public.clubs AS c WHERE c.id = OLD.club_id)
       AND EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = OLD.user_id)
    ON CONFLICT (club_id, user_id) DO UPDATE SET muted_until = EXCLUDED.muted_until;
    RETURN NULL;
  END IF;
  DELETE FROM private.club_mutes AS k WHERE k.club_id = NEW.club_id AND k.user_id = NEW.user_id
  RETURNING k.muted_until INTO NEW.muted_until;
  IF NEW.muted_until <= pg_catalog.now() THEN
    NEW.muted_until := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.club_member_mute_kept() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER club_members_keep_mute AFTER DELETE ON public.club_members
  FOR EACH ROW WHEN (OLD.muted_until IS NOT NULL) EXECUTE FUNCTION private.club_member_mute_kept();
CREATE TRIGGER club_members_restore_mute BEFORE INSERT ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION private.club_member_mute_kept();

-- 4. Day starts -----------------------------------------------------------------------------------

DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('private.challenge_check_window(date,timestamptz[])'::regprocedure), chr(13), '');
  p record;
BEGIN
  FOR p IN
    SELECT * FROM (VALUES
      (E'> 16 * 3600 THEN', E'> 14 * 3600 THEN'),
      (E'  FOR i IN 2..v_count LOOP\n',
       E'  -- Every time zone is a whole number of quarter hours from UTC, and its clocks change at most\n'
       || E'  -- twice in a month. Anything else is a window moved about to find someone''s activity.\n'
       || E'  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_day_starts) AS d(t)\n'
       || E'              WHERE extract(epoch FROM d.t) % 900 <> 0)\n'
       || E'     OR (SELECT count(*) FROM pg_catalog.generate_series(2, v_count) AS g(i)\n'
       || E'          WHERE p_day_starts[g.i] - p_day_starts[g.i - 1] <> interval ''24 hours'') > 2 THEN\n'
       || E'    RAISE EXCEPTION ''The day starts do not match a time zone.'' USING ERRCODE = ''22023'';\n'
       || E'  END IF;\n'
       || E'  FOR i IN 2..v_count LOOP\n'),
      (E'allow 20 to 28.', E'one Antarctic station moves by two.'),
      (E'v_gap < interval ''20 hours'' OR v_gap > interval ''28 hours''',
       E'v_gap < interval ''22 hours'' OR v_gap > interval ''26 hours''')
    ) AS v(old_text, new_text)
  LOOP
    IF (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text) <> 1 THEN
      RAISE EXCEPTION 'challenge_check_window does not have the expected shape; patch it by hand';
    END IF;
    v_def := replace(v_def, p.old_text, p.new_text);
  END LOOP;
  EXECUTE v_def;
END
$patch$;

-- 5. Garmin numbers in typed activities ------------------------------------------------------------

-- Garmin data may go only to Saker Pro's built-in AI. An activity typed by hand can hold numbers
-- Garmin filled in, and only the database remembers that, so the app asks before it answers any
-- other assistant.
CREATE FUNCTION public.my_garmin_activity_ids(p_activity_ids bigint[] DEFAULT NULL)
RETURNS bigint[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT coalesce(array_agg(found.id), '{}'::bigint[])
    FROM (SELECT a.id FROM public.health_activities AS a
           WHERE a.user_id = (SELECT auth.uid())
             AND (p_activity_ids IS NULL OR a.id = ANY (p_activity_ids))
             AND private.saker_activity_has_garmin_data(a.source, a.summary, a.id)
           LIMIT CASE WHEN p_activity_ids IS NULL THEN 1 ELSE 5000 END) AS found;
$function$;
REVOKE ALL ON FUNCTION public.my_garmin_activity_ids(bigint[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_garmin_activity_ids(bigint[]) TO authenticated;
COMMENT ON FUNCTION public.my_garmin_activity_ids(bigint[]) IS
  'Which of the caller''s own activities hold data from Garmin; with no ids, one of them if there is any.';

COMMIT;

NOTIFY pgrst, 'reload schema';
