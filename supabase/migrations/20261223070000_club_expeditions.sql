-- Forward only: club expeditions, built on clubs (20261212140000) and clubs across servers
-- (20261213120000).
--
-- A club's members move one dot along a famous route together. The owner or a moderator picks a
-- route; every run, walk or ride that starts after that adds its distance, and when the club's
-- total reaches the length of the route, everyone who added distance earns the medal.
--
-- What counts
--   * Only members who turned on "Count my activity in this club" (share_activity), the same
--     consent as club challenges. Turning it off, or leaving, takes their distance out again while
--     the expedition is under way. A finished expedition does not change any more.
--   * Activities that started after the expedition did and after the person joined the club, with
--     the rules of monthly challenges (private.challenge_activity_rows: no duplicates, no
--     implausible sessions).
--   * Members on other servers: their server sends one total per month, never activities. The first
--     total seen after the start (or after they joined) is their zero, and only what comes on top
--     counts. clubs.count_remote = false leaves them out, as in challenges.
--   * Suspended and deleting accounts do not count.
--
-- Who sees what
--   * Members only. Names follow the club leaderboard: people who hide from leaderboards, people on
--     either side of a block and suspended accounts are not listed (the total still has them).
--   * Garmin data stays on this server: a member from another server gets figures worked out
--     without the Garmin activities of this server's members. That the club finished, and who
--     earned the medal, is the same for everyone.
--
-- Tables
--   private.club_expedition_routes   the routes on offer. The app draws the lines; an app that does
--                                    not know a key shows the name and a straight line.
--   public.club_expeditions          one under way per club, finished ones kept as medals.
--   public.club_expedition_finishers who earned a medal, frozen when the club finished.
--   private.club_expedition_months   each member's distance per month, so old months are not worked
--                                    out again and other servers' totals outlive their 70 days.
--
-- saker_fed.api_club_call gets one more read, 'expedition'. A server without this migration
-- refuses it, and the app then shows no expedition for that club.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.club_expedition_routes (
  route_key text PRIMARY KEY
    CONSTRAINT club_expedition_routes_key_check CHECK (route_key ~ '^[a-z0-9_]{3,40}$'),
  name text NOT NULL CONSTRAINT club_expedition_routes_name_check CHECK (char_length(name) BETWEEN 3 AND 60),
  distance_m integer NOT NULL CONSTRAINT club_expedition_routes_distance_check CHECK (distance_m BETWEEN 1000 AND 50000000),
  sort_order integer NOT NULL
);
ALTER TABLE private.club_expedition_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.club_expedition_routes FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE private.club_expedition_routes IS
  'Routes a club can start an expedition on, with their published lengths. No client access; '
  'listed by get_club_expedition.';
-- Lengths as published: nps.gov trail distances (14.0 + 9.5 mi), National Trail (84 mi), the usual
-- 170 km, 211 mi, 656 mi, 772 km, 874 mi by road, 2,197.9 mi (Appalachian Trail Conservancy, 2026),
-- 2,448 mi, 2,653 mi.
INSERT INTO private.club_expedition_routes (route_key, name, distance_m, sort_order) VALUES
  ('grand_canyon', 'Grand Canyon Rim to Rim', 37820, 1),
  ('hadrians_wall', 'Hadrian''s Wall Path', 135185, 2),
  ('mont_blanc', 'Tour du Mont Blanc', 170000, 3),
  ('john_muir', 'John Muir Trail', 339572, 4),
  ('camino', 'Camino de Santiago', 772000, 5),
  ('pacific_coast', 'Pacific Coast Highway', 1055730, 6),
  ('lands_end', 'Land''s End to John o'' Groats', 1406567, 7),
  ('appalachian', 'Appalachian Trail', 3537178, 8),
  ('route_66', 'Route 66', 3939674, 9),
  ('pacific_crest', 'Pacific Crest Trail', 4269590, 10);

CREATE TABLE public.club_expeditions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  route_key text NOT NULL REFERENCES private.club_expedition_routes (route_key),
  distance_m integer NOT NULL CONSTRAINT club_expeditions_distance_check CHECK (distance_m > 0),
  sports text[] NOT NULL
    CONSTRAINT club_expeditions_sports_check
    CHECK (cardinality(sports) BETWEEN 1 AND 3 AND sports <@ ARRAY['run', 'walk', 'ride']),
  started_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  finished_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT club_expeditions_one_end_check CHECK (finished_at IS NULL OR ended_at IS NULL)
);
CREATE UNIQUE INDEX club_expeditions_one_active ON public.club_expeditions (club_id)
  WHERE finished_at IS NULL AND ended_at IS NULL;
CREATE INDEX club_expeditions_club ON public.club_expeditions (club_id, started_at DESC);
CREATE INDEX club_expeditions_route ON public.club_expeditions (route_key);
CREATE INDEX club_expeditions_created_by ON public.club_expeditions (created_by) WHERE created_by IS NOT NULL;
COMMENT ON TABLE public.club_expeditions IS
  'A club''s expedition along a route. finished_at: the club got there (a medal). ended_at: the '
  'owner or a moderator stopped it. distance_m is the route''s length when it started.';

CREATE TABLE public.club_expedition_finishers (
  expedition_id uuid NOT NULL REFERENCES public.club_expeditions (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  distance_m numeric NOT NULL,
  distance_without_garmin_m numeric NOT NULL,
  PRIMARY KEY (expedition_id, user_id)
);
CREATE INDEX club_expedition_finishers_user ON public.club_expedition_finishers (user_id);
COMMENT ON TABLE public.club_expedition_finishers IS
  'Who earned a finished expedition''s medal and how far they went for it.';

DO $tables$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['club_expeditions', 'club_expedition_finishers'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
                   'USING ((SELECT public.saker_account_access_allowed())) '
                   'WITH CHECK ((SELECT public.saker_account_access_allowed()))', t);
    EXECUTE format('CREATE TRIGGER a_saker_account_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier()', t);
  END LOOP;
END $tables$;

-- period_start is a UTC month for this server's members and the month their own server named for
-- the others. sport is '' for this server's members (all sports of the expedition together).
CREATE TABLE private.club_expedition_months (
  expedition_id uuid NOT NULL REFERENCES public.club_expeditions (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  period_start date NOT NULL,
  sport text NOT NULL DEFAULT '',
  baseline_m numeric NOT NULL DEFAULT 0,
  distance_m numeric NOT NULL DEFAULT 0,
  distance_without_garmin_m numeric NOT NULL DEFAULT 0,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (expedition_id, user_id, period_start, sport)
);
CREATE INDEX club_expedition_months_user ON private.club_expedition_months (user_id);
ALTER TABLE private.club_expedition_months ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.club_expedition_months FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE private.club_expedition_months IS
  'Working figures of club expeditions, per member and month. baseline_m: what another server had '
  'already reported for the month when counting began, taken off.';

-- One total another server sent, for one expedition under way.
CREATE FUNCTION private.club_expedition_note_remote(
  p_expedition public.club_expeditions, p_joined_at timestamptz, p_user uuid,
  p_period date, p_sport text, p_total numeric)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_first date := pg_catalog.date_trunc('month',
    greatest(p_expedition.started_at, p_joined_at) AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_period < v_first OR NOT (p_sport = ANY (p_expedition.sports)) THEN
    RETURN;
  END IF;
  INSERT INTO private.club_expedition_months AS m
    (expedition_id, user_id, period_start, sport, baseline_m, distance_m, distance_without_garmin_m, computed_at)
  VALUES (p_expedition.id, p_user, p_period, p_sport,
          CASE WHEN p_period = v_first THEN p_total ELSE 0 END,
          CASE WHEN p_period = v_first THEN 0 ELSE p_total END,
          CASE WHEN p_period = v_first THEN 0 ELSE p_total END, pg_catalog.now())
  ON CONFLICT (expedition_id, user_id, period_start, sport)
  DO UPDATE SET distance_m = greatest(p_total - m.baseline_m, 0),
                distance_without_garmin_m = greatest(p_total - m.baseline_m, 0),
                computed_at = excluded.computed_at;
END;
$function$;

CREATE FUNCTION private.club_expedition_remote_progress()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.club_expedition_note_remote(
            e, m.joined_at, NEW.shadow_user_id, NEW.period_start, NEW.sport, NEW.progress)
     FROM public.club_members AS m
     JOIN public.club_expeditions AS e ON e.club_id = m.club_id
    WHERE m.user_id = NEW.shadow_user_id AND m.share_activity
      AND e.finished_at IS NULL AND e.ended_at IS NULL;
  RETURN NULL;
END;
$function$;
CREATE TRIGGER club_expedition_remote_progress
  AFTER INSERT OR UPDATE ON saker_fed.remote_progress
  FOR EACH ROW WHEN (NEW.metric = 'distance' AND NEW.sport IN ('run', 'walk', 'ride'))
  EXECUTE FUNCTION private.club_expedition_remote_progress();

-- Works out the months of this server's members that are missing or may still change: a month is
-- settled once it was worked out a week after it ended (late syncs), and otherwise good for ten
-- minutes. The caller's own figure is always fresh.
CREATE FUNCTION private.club_expedition_refresh(p_expedition public.club_expeditions, p_caller uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  INSERT INTO private.club_expedition_months AS x
    (expedition_id, user_id, period_start, sport, distance_m, distance_without_garmin_m, computed_at)
  SELECT p_expedition.id, w.user_id, w.period_start, '',
         (SELECT coalesce(sum(r.distance_m), 0)
            FROM private.challenge_activity_rows(w.user_id, w.from_at, w.to_at) AS r
           WHERE r.plausible AND r.sport = ANY (p_expedition.sports)),
         (SELECT coalesce(sum(r.distance_m), 0)
            FROM private.challenge_activity_rows_without_garmin(w.user_id, w.from_at, w.to_at) AS r
           WHERE r.plausible AND r.sport = ANY (p_expedition.sports)),
         pg_catalog.now()
    FROM (
      SELECT m.user_id, g.month::date AS period_start,
             greatest(g.month AT TIME ZONE 'UTC', p_expedition.started_at, m.joined_at) AS from_at,
             (g.month + interval '1 month') AT TIME ZONE 'UTC' AS to_at
        FROM public.club_members AS m
       CROSS JOIN LATERAL pg_catalog.generate_series(
               pg_catalog.date_trunc('month', greatest(p_expedition.started_at, m.joined_at) AT TIME ZONE 'UTC'),
               pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC'),
               interval '1 month') AS g(month)
       WHERE m.club_id = p_expedition.club_id
         AND m.share_activity
         AND NOT private.club_user_is_remote(m.user_id)
    ) AS w
    LEFT JOIN private.club_expedition_months AS c
      ON c.expedition_id = p_expedition.id AND c.user_id = w.user_id
     AND c.period_start = w.period_start AND c.sport = ''
   WHERE c.user_id IS NULL
      OR (c.computed_at < w.to_at + interval '7 days'
          AND (c.computed_at < pg_catalog.now() - interval '10 minutes' OR w.user_id = p_caller))
  ON CONFLICT (expedition_id, user_id, period_start, sport)
  DO UPDATE SET distance_m = excluded.distance_m,
                distance_without_garmin_m = excluded.distance_without_garmin_m,
                computed_at = excluded.computed_at;
END;
$function$;

-- What each counted member has added so far.
CREATE FUNCTION private.club_expedition_scores(p_expedition public.club_expeditions)
RETURNS TABLE (user_id uuid, distance_m numeric, distance_without_garmin_m numeric)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT m.user_id, coalesce(sum(x.distance_m), 0), coalesce(sum(x.distance_without_garmin_m), 0)
    FROM public.club_members AS m
    JOIN public.clubs AS c ON c.id = m.club_id
    LEFT JOIN private.club_expedition_months AS x
      ON x.expedition_id = p_expedition.id AND x.user_id = m.user_id
     AND x.period_start >= pg_catalog.date_trunc('month', m.joined_at AT TIME ZONE 'UTC')::date
   WHERE m.club_id = p_expedition.club_id
     AND m.share_activity
     AND (c.count_remote OR NOT private.club_user_is_remote(m.user_id))
     AND NOT private.saker_account_hidden_from_others(m.user_id)
   GROUP BY m.user_id;
$function$;

CREATE FUNCTION public.get_club_expedition(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator', 'member']);
  v_remote boolean := private.club_user_is_remote(v_caller);
  v_expedition public.club_expeditions;
  v_answer jsonb := NULL;
BEGIN
  -- One reader at a time works out new figures; the others then find them ready.
  SELECT * INTO v_expedition FROM public.club_expeditions AS e
   WHERE e.club_id = p_club_id AND e.finished_at IS NULL AND e.ended_at IS NULL
     FOR UPDATE;
  IF v_expedition.id IS NOT NULL THEN
    PERFORM private.club_expedition_refresh(v_expedition, v_caller);
    IF (SELECT coalesce(sum(s.distance_m), 0) FROM private.club_expedition_scores(v_expedition) AS s)
         >= v_expedition.distance_m THEN
      INSERT INTO public.club_expedition_finishers (expedition_id, user_id, distance_m, distance_without_garmin_m)
      SELECT v_expedition.id, s.user_id, s.distance_m, s.distance_without_garmin_m
        FROM private.club_expedition_scores(v_expedition) AS s
       WHERE s.distance_m > 0;
      UPDATE public.club_expeditions AS e SET finished_at = pg_catalog.now()
       WHERE e.id = v_expedition.id RETURNING * INTO v_expedition;
      DELETE FROM private.club_expedition_months AS x WHERE x.expedition_id = v_expedition.id;
      PERFORM private.club_log(p_club_id, NULL, 'expedition_finished', NULL, NULL,
        jsonb_build_object('expedition_id', v_expedition.id, 'route_key', v_expedition.route_key));
    END IF;
  ELSE
    -- Nothing under way: the last finished one, so the club can look back at it.
    SELECT * INTO v_expedition FROM public.club_expeditions AS e
     WHERE e.club_id = p_club_id AND e.finished_at IS NOT NULL
     ORDER BY e.finished_at DESC, e.id LIMIT 1;
  END IF;

  IF v_expedition.id IS NOT NULL THEN
    WITH scores AS (
      SELECT f.user_id, CASE WHEN v_remote THEN f.distance_without_garmin_m ELSE f.distance_m END AS metres
        FROM public.club_expedition_finishers AS f
       WHERE v_expedition.finished_at IS NOT NULL AND f.expedition_id = v_expedition.id
      UNION ALL
      SELECT s.user_id, CASE WHEN v_remote THEN s.distance_without_garmin_m ELSE s.distance_m END
        FROM private.club_expedition_scores(v_expedition) AS s
       WHERE v_expedition.finished_at IS NULL
    ),
    listed AS (
      SELECT s.user_id, s.metres,
             row_number() OVER (ORDER BY s.metres DESC, m.joined_at, s.user_id) AS place
        FROM scores AS s
        JOIN public.club_members AS m ON m.club_id = p_club_id AND m.user_id = s.user_id
       WHERE s.user_id = v_caller
          OR (s.metres > 0 AND NOT m.hide_from_leaderboard
              AND private.club_subject_visible(v_caller, s.user_id))
    )
    SELECT jsonb_build_object(
             'id', v_expedition.id,
             'route_key', v_expedition.route_key,
             'route_name', (SELECT r.name FROM private.club_expedition_routes AS r WHERE r.route_key = v_expedition.route_key),
             'distance_m', v_expedition.distance_m,
             'sports', to_jsonb(v_expedition.sports),
             'started_at', v_expedition.started_at,
             'finished_at', v_expedition.finished_at,
             'total_m', CASE WHEN v_expedition.finished_at IS NOT NULL THEN v_expedition.distance_m
                             ELSE least((SELECT coalesce(sum(s.metres), 0) FROM scores AS s), v_expedition.distance_m) END,
             'participants', (SELECT count(*) FROM scores AS s WHERE s.metres > 0),
             'my_m', (SELECT s.metres FROM scores AS s WHERE s.user_id = v_caller),
             'members', (SELECT coalesce(jsonb_agg(private.club_person(l.user_id) || jsonb_build_object(
                                  'distance_m', l.metres, 'is_self', l.user_id = v_caller) ORDER BY l.place), '[]'::jsonb)
                           FROM listed AS l WHERE l.place <= 100 OR l.user_id = v_caller))
      INTO v_answer;
  END IF;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'can_manage', v_role IN ('owner', 'moderator'),
    'counts_me', (SELECT m.share_activity FROM public.club_members AS m
                   WHERE m.club_id = p_club_id AND m.user_id = v_caller),
    'expedition', v_answer,
    'medals', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'id', e.id, 'route_key', e.route_key, 'route_name', e.name, 'distance_m', e.distance_m,
                        'started_at', e.started_at, 'finished_at', e.finished_at,
                        'mine', EXISTS (SELECT 1 FROM public.club_expedition_finishers AS f
                                         WHERE f.expedition_id = e.id AND f.user_id = v_caller))
                        ORDER BY e.finished_at DESC, e.id), '[]'::jsonb)
                 FROM (SELECT x.*, r.name FROM public.club_expeditions AS x
                         JOIN private.club_expedition_routes AS r ON r.route_key = x.route_key
                        WHERE x.club_id = p_club_id AND x.finished_at IS NOT NULL
                        ORDER BY x.finished_at DESC, x.id LIMIT 100) AS e),
    'routes', (SELECT jsonb_agg(jsonb_build_object('route_key', r.route_key, 'name', r.name, 'distance_m', r.distance_m)
                                ORDER BY r.sort_order)
                 FROM private.club_expedition_routes AS r));
END;
$function$;

CREATE FUNCTION public.start_club_expedition(p_club_id uuid, p_route_key text, p_sports text[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_sports text[];
  v_distance integer;
  v_expedition public.club_expeditions;
BEGIN
  SELECT array_agg(DISTINCT s ORDER BY s) INTO v_sports FROM unnest(p_sports) AS s;
  SELECT r.distance_m INTO v_distance FROM private.club_expedition_routes AS r WHERE r.route_key = p_route_key;
  IF v_distance IS NULL OR v_sports IS NULL OR array_position(v_sports, NULL) IS NOT NULL
     OR NOT (v_sports <@ ARRAY['run', 'walk', 'ride']) THEN
    RAISE EXCEPTION 'Check the expedition.' USING ERRCODE = '22023', HINT = 'club_expedition_invalid';
  END IF;
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.club_expeditions AS e
              WHERE e.club_id = p_club_id AND e.finished_at IS NULL AND e.ended_at IS NULL) THEN
    RAISE EXCEPTION 'The club is already on an expedition.' USING ERRCODE = '54000', HINT = 'club_expedition_exists';
  END IF;
  IF (SELECT count(*) FROM public.club_expeditions AS e
       WHERE e.club_id = p_club_id AND e.started_at > pg_catalog.now() - interval '1 day') >= 5 THEN
    RAISE EXCEPTION 'Too many expeditions today.' USING ERRCODE = '54000', HINT = 'club_expedition_limit';
  END IF;
  INSERT INTO public.club_expeditions (club_id, route_key, distance_m, sports, created_by)
  VALUES (p_club_id, p_route_key, v_distance, v_sports, v_caller)
  RETURNING * INTO v_expedition;
  -- What other servers already reported this month is where their members start from.
  PERFORM private.club_expedition_note_remote(v_expedition, m.joined_at, m.user_id, p.period_start, p.sport, p.progress)
     FROM public.club_members AS m
     JOIN saker_fed.remote_progress AS p ON p.shadow_user_id = m.user_id
    WHERE m.club_id = p_club_id AND m.share_activity AND p.metric = 'distance';
  PERFORM private.club_log(p_club_id, v_caller, 'expedition_started', NULL, NULL,
    jsonb_build_object('expedition_id', v_expedition.id, 'route_key', p_route_key));
  RETURN jsonb_build_object('schema_version', 1, 'expedition_id', v_expedition.id);
END;
$function$;

CREATE FUNCTION public.end_club_expedition(p_expedition_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_expedition public.club_expeditions;
  v_role text;
BEGIN
  SELECT * INTO v_expedition FROM public.club_expeditions AS e WHERE e.id = p_expedition_id;
  IF v_expedition.id IS NULL THEN
    RAISE EXCEPTION 'Expedition not found.' USING ERRCODE = 'P0002', HINT = 'club_expedition_not_found';
  END IF;
  v_role := private.club_require_role(v_expedition.club_id, v_caller, ARRAY['owner', 'moderator']);
  UPDATE public.club_expeditions AS e SET ended_at = pg_catalog.now()
   WHERE e.id = p_expedition_id AND e.finished_at IS NULL AND e.ended_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Expedition not found.' USING ERRCODE = 'P0002', HINT = 'club_expedition_not_found';
  END IF;
  DELETE FROM private.club_expedition_months AS x WHERE x.expedition_id = p_expedition_id;
  PERFORM private.club_log(v_expedition.club_id, v_caller, 'expedition_ended', NULL, NULL,
    jsonb_build_object('expedition_id', p_expedition_id, 'route_key', v_expedition.route_key));
  RETURN jsonb_build_object('schema_version', 1, 'expedition_id', p_expedition_id, 'ended', true);
END;
$function$;

-- What a member may ask from another server (re-created from 20261213120000; changes marked).
CREATE OR REPLACE FUNCTION saker_fed.api_club_call(p_token text, p_op text, p_args jsonb, p_totals jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_member saker_fed.club_members;
  v_club uuid;
  v_me uuid;
  v_args jsonb := CASE WHEN jsonb_typeof(p_args) = 'object' THEN p_args ELSE '{}'::jsonb END;
  v_result jsonb;
  v_starts timestamptz[];
  v_id uuid;
  v_hint text;
  v_state text;
BEGIN
  IF NOT saker_fed.open_to(NULL) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_server_closed');
  END IF;
  v_member := saker_fed.club_member_for(p_token);
  IF v_member.token IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_ended');
  END IF;
  v_club := v_member.club_id;
  v_me := v_member.shadow_user_id;
  BEGIN
    PERFORM saker_fed.act_as(v_me);
    IF p_op = 'club' THEN
      SELECT array_agg(saker_fed.safe_time(e.value #>> '{}') ORDER BY e.n) INTO v_starts
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_args -> 'day_starts') = 'array'
                                       THEN v_args -> 'day_starts' ELSE '[]'::jsonb END)
             WITH ORDINALITY AS e (value, n)
       WHERE e.n <= 40;
      IF EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = v_club AND m.user_id = v_me AND m.share_activity) THEN
        PERFORM saker_fed.store_progress(v_me, p_totals);
      END IF;
      v_result := public.get_club(v_club, saker_fed.safe_date(v_args ->> 'period_start'), v_starts);
    ELSIF p_op = 'posts' THEN
      v_result := public.get_club_posts(v_club, saker_fed.safe_time(v_args ->> 'before'), 30,
                                        saker_fed.safe_uuid(v_args ->> 'before_id'));
    ELSIF p_op = 'members' THEN
      v_result := public.get_club_members(v_club);
    ELSIF p_op = 'expedition' THEN
      -- CHANGED: the club's expedition (read only).
      v_result := public.get_club_expedition(v_club);
    ELSIF p_op = 'create_post' THEN
      v_result := public.create_club_post(v_club, left(coalesce(v_args ->> 'body', ''), 4000));
    ELSIF p_op = 'delete_post' THEN
      v_id := saker_fed.safe_uuid(v_args ->> 'post_id');
      -- Only their own posts, and only in this club.
      IF NOT EXISTS (SELECT 1 FROM public.club_posts p WHERE p.id = v_id AND p.club_id = v_club AND p.author_id = v_me) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'club_post_not_found');
      END IF;
      v_result := public.delete_club_post(v_id);
    ELSIF p_op = 'set_membership' THEN
      v_result := public.set_club_membership(
        v_club,
        CASE WHEN jsonb_typeof(v_args -> 'share_activity') = 'boolean' THEN (v_args ->> 'share_activity')::boolean END,
        CASE WHEN jsonb_typeof(v_args -> 'hide_from_leaderboard') = 'boolean' THEN (v_args ->> 'hide_from_leaderboard')::boolean END);
    ELSIF p_op = 'report' THEN
      v_id := saker_fed.safe_uuid(v_args ->> 'target_id');
      -- Only this club, or a post in it.
      IF NOT ((v_args ->> 'target_type' = 'club' AND v_id = v_club)
              OR (v_args ->> 'target_type' = 'club_post'
                  AND EXISTS (SELECT 1 FROM public.club_posts p WHERE p.id = v_id AND p.club_id = v_club))) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'report_target_not_found');
      END IF;
      SELECT to_jsonb(r) INTO v_result
        FROM public.submit_content_report(v_args ->> 'target_type', v_id,
                                          left(v_args ->> 'reason', 64), left(v_args ->> 'note', 1000)) r;
    ELSIF p_op = 'block' THEN
      v_id := saker_fed.safe_uuid(v_args ->> 'user_id');
      -- Only someone in this club, or who wrote in it.
      IF v_id IS NULL OR v_id = v_me OR NOT (
           EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = v_club AND m.user_id = v_id)
           OR EXISTS (SELECT 1 FROM public.club_posts p WHERE p.club_id = v_club AND p.author_id = v_id)) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'club_member_not_found');
      END IF;
      PERFORM public.block_user(v_id);
      v_result := jsonb_build_object('blocked', true, 'user_id', v_id);
    ELSE
      RETURN jsonb_build_object('ok', false, 'reason', 'club_invalid');
    END IF;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT, v_state = RETURNED_SQLSTATE;
    RETURN saker_fed.refusal(v_hint, v_state);
  END;
  RETURN jsonb_build_object('ok', true, 'result', v_result);
END
$$;

REVOKE ALL ON FUNCTION
  private.club_expedition_note_remote(public.club_expeditions, timestamptz, uuid, date, text, numeric),
  private.club_expedition_remote_progress(),
  private.club_expedition_refresh(public.club_expeditions, uuid),
  private.club_expedition_scores(public.club_expeditions),
  public.get_club_expedition(uuid),
  public.start_club_expedition(uuid, text, text[]),
  public.end_club_expedition(uuid)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.get_club_expedition(uuid),
  public.start_club_expedition(uuid, text, text[]),
  public.end_club_expedition(uuid)
TO authenticated;
COMMENT ON FUNCTION public.get_club_expedition(uuid) IS
  'A club''s expedition for a member: the one under way (else the last finished), medals and the '
  'routes on offer. Reading it is also what notices that the club finished.';

COMMIT;

NOTIFY pgrst, 'reload schema';
