-- Forward only: free monthly Saker challenges (Challenges, version 1).
--
-- What it adds
--   public.challenges               Saker-defined challenges, seeded here. No user-created
--                                   challenges, names or descriptions: the app builds every title
--                                   from metric, sport and target, so there is no new public text.
--   public.challenge_participants   Who joined which challenge for which calendar month, and
--                                   whether they show their progress to people who follow them.
--   public.get_challenges           The list, the caller's progress and, for joined challenges, a
--                                   small leaderboard.
--   public.join_challenge           Join for a month (a second join changes nothing).
--   public.set_challenge_sharing    Change the "show to followers" switch on a month already joined.
--   public.leave_challenge          Leave for a month.
--
-- Months follow the device. The app sends the local midnights of every day of its current
-- calendar month (p_day_starts, 29 to 32 instants: the 1st through the 1st of next month), so
-- the server never guesses a time zone. Only the current month can be read: the window must
-- contain now() (with one day of slack for clock skew). So nobody can page through anyone's
-- history with this function.
--
-- Progress is computed on the server from the athlete's own existing data inside that window:
--   distance         private.performance_activity_canonical (health activities, logged workouts,
--                    completed Saker sessions; precedence-resolved, excluded activities removed),
--                    by sport (run, ride, walk or hike, swim), plausible activities only.
--   active_minutes   the same rows, any sport, plausible and at most 24 hours each.
--   lifting_sessions strength rows; a Saker session and its saved workout count once.
--   food_log_days    device-local days with at least one food log.
-- Two rows of the same sport that overlap by at least half of the shorter one count once (the
-- higher source rank wins), as in the progression engine. Rows of different sports never merge
-- (a short run inside a long lifting session is two activities).
--
-- Who appears on a leaderboard (private.challenge_participant_visible)
--   * the caller, always;
--   * someone else only when ALL of these hold:
--       - they joined the same challenge for the same month and left "show to people who follow
--         me" on;
--       - the caller has an accepted follow of them (a pending request to a private profile does
--         not count; people they do not follow never appear);
--       - neither has blocked the other;
--       - they are not socially suspended or being deleted, and are not a stand-in account for
--         someone on another server (nothing is federated);
--       - private._can_see_user(caller, them): their profile is visible to the caller;
--       - for activity challenges, their activity audience includes the caller
--         (private.saker_post_viewer_visibility(...).activity) and their profile's workouts
--         section is visible to the caller (private._can_see_section 'show_workouts');
--       - for the food challenge, their nutrition section is visible to the caller
--         (private._can_see_section 'show_nutrition', private when unset).
--   Only rank, name, avatar and the progress number are returned; never activities.
--
-- Table access: challenges has no client grants (the RPC returns it). challenge_participants is
-- readable by its owner only (RLS) and has no client write grants; all writes go through the two
-- SECURITY DEFINER functions, which check auth.uid() and public.saker_account_access_allowed().
-- Rows cascade with the account (FK to auth.users).
--
-- Completing a challenge awards no XP or badge: the progression engine derives XP only from its
-- own source kinds and rule versions, and has no hook for outside awards.

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.challenges (
  id text PRIMARY KEY
    CONSTRAINT challenges_id_check CHECK (id ~ '^[a-z0-9_]{3,64}$'),
  cadence text NOT NULL DEFAULT 'monthly'
    CONSTRAINT challenges_cadence_check CHECK (cadence = 'monthly'),
  metric text NOT NULL
    CONSTRAINT challenges_metric_check
    CHECK (metric IN ('distance', 'active_minutes', 'lifting_sessions', 'food_log_days')),
  sport text
    CONSTRAINT challenges_sport_check CHECK (sport IS NULL OR sport IN ('run', 'ride', 'walk', 'swim')),
  target numeric NOT NULL
    CONSTRAINT challenges_target_check CHECK (target > 0 AND target <= 10000000),
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT challenges_sport_metric_check CHECK ((metric = 'distance') = (sport IS NOT NULL))
);

COMMENT ON TABLE public.challenges IS
  'Saker-defined challenges. Target units: distance metres, active_minutes minutes, '
  'lifting_sessions sessions, food_log_days days. The app builds titles from metric, sport and '
  'target. Add more with a later migration; never reuse an id.';

ALTER TABLE public.challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.challenges FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.challenges TO service_role;

INSERT INTO public.challenges (id, metric, sport, target, sort_order) VALUES
  ('monthly_run_50km', 'distance', 'run', 50000, 10),
  ('monthly_ride_200km', 'distance', 'ride', 200000, 20),
  ('monthly_walk_60km', 'distance', 'walk', 60000, 30),
  ('monthly_swim_10km', 'distance', 'swim', 10000, 40),
  ('monthly_active_600min', 'active_minutes', NULL, 600, 50),
  ('monthly_lifting_12', 'lifting_sessions', NULL, 12, 60),
  ('monthly_food_20days', 'food_log_days', NULL, 20, 70)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE public.challenge_participants (
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE CASCADE,
  challenge_id text NOT NULL REFERENCES public.challenges (id) ON DELETE CASCADE,
  period_start date NOT NULL
    CONSTRAINT challenge_participants_period_check
    CHECK (period_start = date_trunc('month', period_start)::date),
  show_to_followers boolean NOT NULL DEFAULT true,
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, challenge_id, period_start)
);

CREATE INDEX challenge_participants_board
  ON public.challenge_participants (challenge_id, period_start, user_id);

COMMENT ON TABLE public.challenge_participants IS
  'One row per athlete, challenge and device-local calendar month joined. Owner-readable only; '
  'written through join_challenge and leave_challenge. show_to_followers lets people who follow '
  'the athlete see their progress, still subject to the athlete''s profile and activity audiences.';

ALTER TABLE public.challenge_participants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.challenge_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.challenge_participants TO authenticated;
GRANT ALL ON TABLE public.challenge_participants TO service_role;

CREATE POLICY challenge_participants_select_own
  ON public.challenge_participants
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY saker_live_account ON public.challenge_participants
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));

CREATE TRIGGER a_saker_account_write_barrier
  BEFORE INSERT OR UPDATE OR DELETE ON public.challenge_participants
  FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier();

-- ---------------------------------------------------------------------------
-- Helpers (no client can run them)
-- ---------------------------------------------------------------------------

-- Validates the device's month and returns nothing; raises 22023 on a bad window.
CREATE FUNCTION private.challenge_check_window(p_period_start date, p_day_starts timestamptz[])
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  v_count integer := coalesce(pg_catalog.array_length(p_day_starts, 1), 0);
  v_days integer;
  v_gap interval;
BEGIN
  IF p_period_start IS NULL OR p_period_start <> pg_catalog.date_trunc('month', p_period_start)::date THEN
    RAISE EXCEPTION 'The month must start on its first day.' USING ERRCODE = '22023';
  END IF;
  v_days := ((p_period_start + interval '1 month')::date - p_period_start);
  IF v_count <> v_days + 1 OR pg_catalog.array_position(p_day_starts, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'The month needs one start for each day and the next month.' USING ERRCODE = '22023';
  END IF;
  -- Local midnight of the 1st is within UTC-14 .. UTC+14 of UTC midnight.
  IF abs(extract(epoch FROM (p_day_starts[1] - (p_period_start::timestamp AT TIME ZONE 'UTC')))) > 16 * 3600 THEN
    RAISE EXCEPTION 'The month start does not match the month.' USING ERRCODE = '22023';
  END IF;
  FOR i IN 2..v_count LOOP
    v_gap := p_day_starts[i] - p_day_starts[i - 1];
    -- A local day is 23 to 25 hours around a clock change; allow 20 to 28.
    IF v_gap < interval '20 hours' OR v_gap > interval '28 hours' THEN
      RAISE EXCEPTION 'The day starts are not one day apart.' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF pg_catalog.now() < p_day_starts[1] - interval '1 day'
     OR pg_catalog.now() >= p_day_starts[v_count] + interval '1 day' THEN
    RAISE EXCEPTION 'Only the current month can be read.' USING ERRCODE = '22023';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.challenge_check_window(date, timestamptz[]) FROM PUBLIC, anon, authenticated;

-- The month that a join or leave may name: the calendar month somewhere on Earth right now.
CREATE FUNCTION private.challenge_period_is_current(p_period_start date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT p_period_start IS NOT NULL
     AND p_period_start = pg_catalog.date_trunc('month', p_period_start)::date
     AND p_period_start BETWEEN
           pg_catalog.date_trunc('month', (pg_catalog.now() - interval '14 hours') AT TIME ZONE 'UTC')::date
       AND pg_catalog.date_trunc('month', (pg_catalog.now() + interval '14 hours') AT TIME ZONE 'UTC')::date;
$function$;
REVOKE ALL ON FUNCTION private.challenge_period_is_current(date) FROM PUBLIC, anon, authenticated;

-- One athlete's activities in [p_from, p_to): sport, duration and distance, plausible flag,
-- with overlapping copies of the same session removed.
CREATE FUNCTION private.challenge_activity_rows(p_user_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (sport text, duration_seconds numeric, distance_m numeric, plausible boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
WITH src AS (
  SELECT c.source_type,
         c.source_id,
         c.occurred_at,
         c.source_rank,
         greatest(coalesce(c.duration_seconds, 0), 0)::numeric AS dur,
         greatest(coalesce(c.distance_meters, 0), 0)::numeric AS dist,
         c.modality,
         pg_catalog.lower(coalesce(h.activity_type, h.name, ws.session_type_key, c.modality, '')) AS kind_text
    FROM private.performance_activity_canonical AS c
    LEFT JOIN public.health_activities AS h
      ON c.source_type = 'health_activity'
     AND h.id = CASE WHEN c.source_type = 'health_activity' AND c.source_id ~ '^[0-9]{1,18}$'
                     THEN c.source_id::bigint END
     AND h.user_id = c.user_id
    LEFT JOIN public.workout_sessions AS ws
      ON c.source_type = 'saker_workout'
     AND ws.id = CASE WHEN c.source_type = 'saker_workout' AND c.source_id ~ '^[0-9]{1,18}$'
                      THEN c.source_id::bigint END
     AND ws.user_id = c.user_id
   WHERE c.user_id = p_user_id
     AND c.source_type IN ('health_activity', 'logged_workout', 'saker_workout')
     AND c.occurred_at >= p_from
     AND c.occurred_at < p_to
),
classified AS (
  SELECT s.*,
         CASE
           WHEN s.modality = 'run' OR s.kind_text LIKE '%run%' THEN 'run'
           WHEN s.modality = 'bike' OR s.kind_text ~ '(bik|cycl|ride|spin)' THEN 'ride'
           WHEN s.kind_text LIKE '%swim%' THEN 'swim'
           WHEN s.modality = 'walk' OR s.kind_text ~ '(walk|hik)' THEN 'walk'
           WHEN s.modality = 'strength' OR s.kind_text ~ '(strength|weight|lift)' THEN 'strength'
           ELSE 'other'
         END AS sport,
         CASE WHEN s.source_type = 'health_activity' THEN s.occurred_at
              ELSE s.occurred_at - make_interval(secs => s.dur::double precision) END AS started_at
    FROM src AS s
),
timed AS (
  SELECT k.*,
         k.started_at + make_interval(secs => k.dur::double precision) AS ended_at,
         coalesce(private.saker_activity_is_plausible(
           CASE k.sport WHEN 'walk' THEN 'walk' WHEN 'other' THEN k.kind_text ELSE k.sport END,
           k.started_at, k.dur, k.dist), false)
           AND k.dur <= 86400 AS plausible
    FROM classified AS k
)
SELECT a.sport, a.dur, a.dist, a.plausible
  FROM timed AS a
 WHERE NOT EXISTS (
   SELECT 1
     FROM timed AS b
    WHERE (b.source_type, b.source_id) <> (a.source_type, a.source_id)
      AND (a.sport = b.sport OR a.sport = 'other' OR b.sport = 'other')
      AND (
        -- The same session twice: overlapping by at least half of the shorter one.
        (a.dur > 0 AND b.dur > 0
         AND b.started_at < a.ended_at AND a.started_at < b.ended_at
         AND extract(epoch FROM least(a.ended_at, b.ended_at) - greatest(a.started_at, b.started_at))
             >= 0.5 * least(a.dur, b.dur))
        -- A Saker session and the workout saved from it (one may have no duration).
        OR (a.sport = 'strength' AND b.sport = 'strength'
            AND (a.dur = 0 OR b.dur = 0)
            AND abs(extract(epoch FROM a.ended_at - b.ended_at)) <= 900)
      )
      -- A plausible copy always wins over an implausible one, so a bad import can never
      -- remove the real session and then be rejected itself.
      AND (b.plausible, b.source_rank, b.dist, b.dur, b.source_type, b.source_id)
          > (a.plausible, a.source_rank, a.dist, a.dur, a.source_type, a.source_id)
 );
$function$;
REVOKE ALL ON FUNCTION private.challenge_activity_rows(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

-- One athlete's progress toward one challenge for the device's month, in target units.
CREATE FUNCTION private.challenge_progress(
  p_user_id uuid, p_metric text, p_sport text, p_day_starts timestamptz[])
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_from timestamptz := p_day_starts[1];
  v_to timestamptz := p_day_starts[pg_catalog.array_length(p_day_starts, 1)];
  v_value numeric;
BEGIN
  IF p_metric = 'food_log_days' THEN
    SELECT count(DISTINCT (SELECT count(*) FROM unnest(p_day_starts) AS b(t) WHERE b.t <= fl.logged_at))
      INTO v_value
      FROM public.food_logs AS fl
     WHERE fl.user_id = p_user_id
       AND fl.logged_at >= v_from
       AND fl.logged_at < v_to;
  ELSIF p_metric = 'distance' THEN
    SELECT coalesce(sum(r.distance_m), 0) INTO v_value
      FROM private.challenge_activity_rows(p_user_id, v_from, v_to) AS r
     WHERE r.plausible AND r.sport = p_sport;
  ELSIF p_metric = 'active_minutes' THEN
    SELECT floor(coalesce(sum(r.duration_seconds), 0) / 60) INTO v_value
      FROM private.challenge_activity_rows(p_user_id, v_from, v_to) AS r
     WHERE r.plausible;
  ELSIF p_metric = 'lifting_sessions' THEN
    SELECT count(*) INTO v_value
      FROM private.challenge_activity_rows(p_user_id, v_from, v_to) AS r
     WHERE r.sport = 'strength';
  ELSE
    v_value := 0;
  END IF;
  RETURN coalesce(v_value, 0);
END;
$function$;
REVOKE ALL ON FUNCTION private.challenge_progress(uuid, text, text, timestamptz[]) FROM PUBLIC, anon, authenticated;

-- Whether p_viewer may see p_owner's progress on a challenge with p_metric (see the header).
-- The opt-in (show_to_followers) is checked by the caller on the participant row.
CREATE FUNCTION private.challenge_participant_visible(p_viewer uuid, p_owner uuid, p_metric text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_viewer IS NOT NULL AND p_owner IS NOT NULL AND (
    p_viewer = p_owner
    OR (
      EXISTS (SELECT 1 FROM public.user_follows AS f
               WHERE f.follower_id = p_viewer AND f.following_id = p_owner
                 AND f.status = 'accepted')
      AND NOT EXISTS (SELECT 1 FROM public.user_blocks AS b
                       WHERE (b.blocker_id = p_viewer AND b.blocked_id = p_owner)
                          OR (b.blocker_id = p_owner AND b.blocked_id = p_viewer))
      AND NOT private.saker_account_hidden_from_others(p_owner)
      AND NOT EXISTS (SELECT 1 FROM saker_fed.remote_people AS rp WHERE rp.shadow_user_id = p_owner)
      AND private._can_see_user(p_viewer, p_owner)
      AND CASE
            WHEN p_metric = 'food_log_days'
              THEN private._can_see_section(p_viewer, p_owner, 'show_nutrition')
            ELSE coalesce((SELECT v.activity FROM private.saker_post_viewer_visibility(p_viewer, p_owner) AS v), false)
                 AND private._can_see_section(p_viewer, p_owner, 'show_workouts')
          END
    ));
$function$;
REVOKE ALL ON FUNCTION private.challenge_participant_visible(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- App RPCs
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.get_challenges(p_period_start date, p_day_starts timestamptz[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_items jsonb;
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);

  WITH defs AS (
    SELECT c.*, mine.show_to_followers AS my_show, (mine.user_id IS NOT NULL) AS joined
      FROM public.challenges AS c
      LEFT JOIN public.challenge_participants AS mine
        ON mine.challenge_id = c.id AND mine.period_start = p_period_start AND mine.user_id = v_caller
     WHERE c.active
  ),
  items AS (
    SELECT d.*,
           CASE WHEN d.joined
                THEN private.challenge_progress(v_caller, d.metric, d.sport, p_day_starts) END AS progress
      FROM defs AS d
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id,
           'cadence', i.cadence,
           'metric', i.metric,
           'sport', i.sport,
           'target', i.target,
           'joined', i.joined,
           'show_to_followers', coalesce(i.my_show, true),
           'progress', i.progress,
           'completed', coalesce(i.progress >= i.target, false),
           'leaderboard', CASE WHEN i.joined THEN (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'rank', ranked.rank,
                      'user_id', ranked.user_id,
                      'display_name', coalesce(nullif(pg_catalog.btrim(profile.display_name), ''),
                                               profile.username, 'Athlete'),
                      'username', profile.username,
                      'avatar_url', profile.avatar_url,
                      'progress', ranked.progress,
                      'is_self', ranked.user_id = v_caller) ORDER BY ranked.rank), '[]'::jsonb)
               FROM (
                 SELECT scored.*,
                        row_number() OVER (ORDER BY scored.progress DESC, scored.joined_at, scored.user_id) AS rank
                   FROM (
                     SELECT p.user_id, p.joined_at,
                            CASE WHEN p.user_id = v_caller THEN i.progress
                                 ELSE private.challenge_progress(p.user_id, i.metric, i.sport, p_day_starts) END
                              AS progress
                       FROM (
                         -- Only the caller and people the caller follows can appear, so start
                         -- from the follow list instead of every participant of the challenge.
                         SELECT v_caller AS user_id
                         UNION
                         SELECT f.following_id
                           FROM public.user_follows AS f
                          WHERE f.follower_id = v_caller AND f.status = 'accepted'
                       ) AS who
                       JOIN public.challenge_participants AS p
                         ON p.user_id = who.user_id
                        AND p.challenge_id = i.id
                        AND p.period_start = p_period_start
                      WHERE p.user_id = v_caller
                         OR (p.show_to_followers
                             AND private.challenge_participant_visible(v_caller, p.user_id, i.metric))
                   ) AS scored
               ) AS ranked
               LEFT JOIN public.user_profiles AS profile ON profile.id = ranked.user_id
              -- The top 50, plus the caller wherever they rank.
              WHERE ranked.rank <= 50 OR ranked.user_id = v_caller
           ) END
         ) ORDER BY i.sort_order, i.id), '[]'::jsonb)
    INTO v_items
    FROM items AS i;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'period_start', p_period_start,
    'challenges', v_items);
END;
$function$;

CREATE FUNCTION public.join_challenge(
  p_challenge_id text, p_period_start date, p_show_to_followers boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_show boolean;
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.challenges AS c WHERE c.id = p_challenge_id AND c.active) THEN
    RAISE EXCEPTION 'Unknown challenge.' USING ERRCODE = '22023';
  END IF;
  IF NOT private.challenge_period_is_current(p_period_start) THEN
    RAISE EXCEPTION 'Only the current month can be joined.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.challenge_participants AS p (user_id, challenge_id, period_start, show_to_followers)
  VALUES (v_caller, p_challenge_id, p_period_start, coalesce(p_show_to_followers, true))
  ON CONFLICT (user_id, challenge_id, period_start) DO NOTHING;
  -- A second join keeps the athlete's sharing choice (it never turns sharing back on).
  SELECT p.show_to_followers INTO v_show
    FROM public.challenge_participants AS p
   WHERE p.user_id = v_caller AND p.challenge_id = p_challenge_id AND p.period_start = p_period_start;
  RETURN jsonb_build_object('schema_version', 1, 'challenge_id', p_challenge_id,
                            'period_start', p_period_start, 'joined', true,
                            'show_to_followers', v_show);
END;
$function$;

-- Changes the sharing switch on a month already joined. Never joins: a switch flipped just
-- after midnight on the 1st must not join the new month.
CREATE FUNCTION public.set_challenge_sharing(
  p_challenge_id text, p_period_start date, p_show_to_followers boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_show boolean;
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF p_show_to_followers IS NULL THEN
    RAISE EXCEPTION 'Choose on or off.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.challenge_participants AS p
     SET show_to_followers = p_show_to_followers,
         updated_at = pg_catalog.now()
   WHERE p.user_id = v_caller AND p.challenge_id = p_challenge_id AND p.period_start = p_period_start
  RETURNING p.show_to_followers INTO v_show;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not joined for that month.' USING ERRCODE = '22023';
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'challenge_id', p_challenge_id,
                            'period_start', p_period_start, 'joined', true,
                            'show_to_followers', v_show);
END;
$function$;

CREATE FUNCTION public.leave_challenge(p_challenge_id text, p_period_start date)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.challenge_participants AS p
   WHERE p.user_id = v_caller AND p.challenge_id = p_challenge_id AND p.period_start = p_period_start;
  RETURN jsonb_build_object('schema_version', 1, 'challenge_id', p_challenge_id,
                            'period_start', p_period_start, 'joined', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_challenges(date, timestamptz[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_challenge(text, date, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.leave_challenge(text, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_challenge_sharing(text, date, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_challenge_sharing(text, date, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_challenges(date, timestamptz[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.join_challenge(text, date, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leave_challenge(text, date) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_challenges(date, timestamptz[]) IS
  'Challenges v1: active challenges, the caller''s progress for the device-local month given by '
  'p_day_starts, and a leaderboard (caller plus visible followed participants, at most 50) for '
  'joined ones. Current month only.';
COMMENT ON FUNCTION public.join_challenge(text, date, boolean) IS
  'Challenges v1: joins the caller to a challenge for the current month. Joining again keeps '
  'the existing show_to_followers.';
COMMENT ON FUNCTION public.set_challenge_sharing(text, date, boolean) IS
  'Challenges v1: changes show_to_followers on a month the caller already joined; never joins.';
COMMENT ON FUNCTION public.leave_challenge(text, date) IS
  'Challenges v1: removes the caller from a challenge for a month.';

COMMIT;

NOTIFY pgrst, 'reload schema';
