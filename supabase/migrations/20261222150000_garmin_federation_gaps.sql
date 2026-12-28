-- Forward only: two gaps in "Garmin data stays on this server" (20261220100000_garmin_connect.sql).
--
-- The Garmin developer agreement (4.1) does not allow passing Garmin data to a third-party
-- endpoint, and another Saker server is one. 20261220100000 left Garmin posts out of what
-- followers on other servers pull and left Garmin activities out of the monthly totals a member's
-- server sends to a club elsewhere. Two paths were still open:
--
-- 1. An activity typed in Saker (source 'manual') keeps its source when Garmin later reports the
--    same session, but Garmin fills its blank heart rate, distance and calories, and its samples
--    (route, laps) are attached. Such an activity now counts as Garmin data: its post is not
--    federated and it is left out of the totals sent to clubs on other servers.
-- 2. A member from another server who opens a club on this server got the club's leaderboards
--    and goal totals, and those counted this server's members' Garmin activities. For such a
--    caller, this server's members' progress is now worked out without Garmin activities. Members
--    on this server still see the totals with Garmin counted, as before.
--
-- Nothing else changes. Self-hosted servers never connect to Garmin, so on them both rules only
-- ever see non-Garmin rows.
BEGIN;

-- One activity row carries Garmin data: Garmin's own row, a row Garmin filled in
-- (summary.garmin_activity_id), or a row with Garmin samples attached.
CREATE OR REPLACE FUNCTION private.saker_activity_has_garmin_data(
  p_source text, p_summary jsonb, p_activity_id bigint)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT p_source IS NOT DISTINCT FROM 'garmin'
      OR coalesce(p_summary ? 'garmin_activity_id', false)
      OR EXISTS (SELECT 1 FROM public.health_activity_streams AS s
                  WHERE s.activity_id = p_activity_id AND s.source = 'garmin');
$function$;
REVOKE ALL ON FUNCTION private.saker_activity_has_garmin_data(text, jsonb, bigint)
  FROM PUBLIC, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION private.saker_post_has_garmin_data(p_post_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_posts p
     WHERE p.id = p_post_id
       AND (
         (p.post_type = 'activity' AND EXISTS (
            SELECT 1 FROM public.health_activities a
             WHERE a.id = p.activity_id AND a.user_id = p.user_id
               AND private.saker_activity_has_garmin_data(a.source, a.summary, a.id)))
         OR (p.post_type = 'workout' AND EXISTS (
            SELECT 1 FROM public.workouts w
             WHERE w.id = p.workout_id AND w.user_id = p.user_id AND w.hr_source = 'garmin'))
         OR (p.post_type = 'daily' AND EXISTS (
            SELECT 1 FROM public.health_daily_summaries s
             WHERE s.user_id = p.user_id AND s.summary_date = p.post_date
               AND (s.source = 'garmin' OR EXISTS (
                     SELECT 1 FROM pg_catalog.jsonb_each_text(s.metric_sources) m
                      WHERE m.value = 'garmin'))))
       )
  );
$function$;

CREATE OR REPLACE FUNCTION private.challenge_activity_rows_without_garmin(p_user_id uuid, p_from timestamptz, p_to timestamptz)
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
     -- CHANGED: also a row typed in Saker that Garmin filled in or added samples to.
     AND (h.id IS NULL OR NOT private.saker_activity_has_garmin_data(h.source, h.summary, h.id))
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
REVOKE ALL ON FUNCTION private.challenge_activity_rows_without_garmin(uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- private.challenge_progress from 20261212120000_monthly_challenges.sql, reading the rows above.
CREATE OR REPLACE FUNCTION private.challenge_progress_without_garmin(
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
      FROM private.challenge_activity_rows_without_garmin(p_user_id, v_from, v_to) AS r
     WHERE r.plausible AND r.sport = p_sport;
  ELSIF p_metric = 'active_minutes' THEN
    SELECT floor(coalesce(sum(r.duration_seconds), 0) / 60) INTO v_value
      FROM private.challenge_activity_rows_without_garmin(p_user_id, v_from, v_to) AS r
     WHERE r.plausible;
  ELSIF p_metric = 'lifting_sessions' THEN
    SELECT count(*) INTO v_value
      FROM private.challenge_activity_rows_without_garmin(p_user_id, v_from, v_to) AS r
     WHERE r.sport = 'strength';
  ELSE
    v_value := 0;
  END IF;
  RETURN coalesce(v_value, 0);
END;
$function$;
REVOKE ALL ON FUNCTION private.challenge_progress_without_garmin(uuid, text, text, timestamptz[])
  FROM PUBLIC, anon, authenticated, service_role;

-- public.get_club from 20261213130000_club_federation_fixes.sql with only the lines marked CHANGED
-- for a caller from another server. CREATE OR REPLACE keeps its grants.
CREATE OR REPLACE FUNCTION public.get_club(p_club_id uuid, p_period_start date, p_day_starts timestamptz[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text;
  v_club jsonb;
  v_membership jsonb;
  v_challenges jsonb := NULL;
  v_hidden boolean;
  v_count_remote boolean;
  -- CHANGED: the caller is a member from another server (a stand-in).
  v_caller_remote boolean := private.club_user_is_remote(v_caller);
BEGIN
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);
  SELECT c.moderation_hidden, c.count_remote INTO v_hidden, v_count_remote FROM public.clubs AS c WHERE c.id = p_club_id;
  v_role := private.club_role(p_club_id, v_caller);
  IF v_hidden IS NULL OR (v_role IS NULL AND NOT private.club_can_view(p_club_id, v_caller)) THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  v_club := private.club_summary(p_club_id, v_caller);
  IF v_hidden THEN
    -- Removed by Saker moderators: members see only that, so they can leave.
    RETURN jsonb_build_object('schema_version', 1, 'club',
      jsonb_build_object('id', p_club_id, 'status', 'removed', 'my_role', v_role,
                         'name', v_club->'name', 'description', '', 'visibility', v_club->'visibility',
                         'member_count', v_club->'member_count'),
      'membership', NULL, 'challenges', '[]'::jsonb, 'period_start', p_period_start);
  END IF;

  IF v_role IS NOT NULL THEN
    SELECT jsonb_build_object(
             'role', m.role,
             'share_activity', m.share_activity,
             'hide_from_leaderboard', m.hide_from_leaderboard,
             'muted_until', CASE WHEN m.muted_until > pg_catalog.now() THEN m.muted_until END,
             'joined_at', m.joined_at)
      INTO v_membership
      FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = v_caller;
    IF v_role IN ('owner', 'moderator') THEN
      v_club := v_club || jsonb_build_object(
        'invite_code', (SELECT c.invite_code FROM public.clubs AS c WHERE c.id = p_club_id),
        'open_requests', (SELECT count(*) FROM public.club_join_requests AS r
                           WHERE r.club_id = p_club_id AND r.kind = 'request'
                             AND private.club_subject_visible(v_caller, r.user_id)),
        -- CHANGED: how many members are on other servers, and how many of them on Saker Cloud,
        -- so the owner sees who a narrower reach would remove.
        'remote_members', (SELECT count(*) FROM public.club_members AS m
                             JOIN saker_fed.remote_people AS rp ON rp.shadow_user_id = m.user_id
                            WHERE m.club_id = p_club_id),
        'cloud_members', (SELECT count(*) FROM public.club_members AS m
                            JOIN saker_fed.remote_people AS rp ON rp.shadow_user_id = m.user_id
                           WHERE m.club_id = p_club_id AND rp.origin = saker_fed.cloud_origin()));
    END IF;

    WITH defs AS (
      SELECT cc.* FROM public.club_challenges AS cc
       WHERE cc.club_id = p_club_id AND cc.period_start = p_period_start
    ),
    sharers AS (
      -- CHANGED: totals from other servers count only when the club allows it. A member from
      -- another server always sees their own progress (my_progress), but when the club leaves
      -- such totals out, theirs is not ranked or added to the goal for them either.
      SELECT m.user_id, m.joined_at, m.hide_from_leaderboard,
             (v_count_remote OR NOT private.club_user_is_remote(m.user_id)) AS counts
        FROM public.club_members AS m
       WHERE m.club_id = p_club_id
         AND m.share_activity
         AND (m.user_id = v_caller OR NOT private.saker_account_hidden_from_others(m.user_id))
         AND (m.user_id = v_caller OR v_count_remote OR NOT private.club_user_is_remote(m.user_id))
    ),
    scores AS MATERIALIZED (
      SELECT s.user_id, k.metric, k.sport,
             -- CHANGED: what goes to another server leaves Garmin out (Garmin developer agreement
             -- 4.1). Members here still see totals with Garmin activities counted.
             CASE WHEN v_caller_remote AND NOT private.club_user_is_remote(s.user_id)
                  THEN private.challenge_progress_without_garmin(s.user_id, k.metric, k.sport, p_day_starts)
                  ELSE private.club_member_progress(s.user_id, k.metric, k.sport, p_day_starts, s.user_id = v_caller)
             END AS progress
        FROM sharers AS s
       CROSS JOIN (SELECT DISTINCT d.metric, d.sport FROM defs AS d) AS k
    ),
    rows_ AS (
      SELECT d.id AS challenge_id, s.user_id, s.joined_at, sc.progress, s.counts,
             (s.counts
              AND (s.user_id = v_caller
                   OR (NOT s.hide_from_leaderboard AND private.club_subject_visible(v_caller, s.user_id)))) AS shown
        FROM defs AS d
        JOIN scores AS sc ON sc.metric = d.metric AND sc.sport IS NOT DISTINCT FROM d.sport
        JOIN sharers AS s ON s.user_id = sc.user_id
    ),
    ranked AS (
      SELECT r.*, row_number() OVER (PARTITION BY r.challenge_id
                                     ORDER BY r.progress DESC, r.joined_at, r.user_id) AS rank
        FROM rows_ AS r
       WHERE r.shown
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', d.id,
             'kind', d.kind,
             'metric', d.metric,
             'sport', d.sport,
             'target', d.target,
             'created_at', d.created_at,
             'my_progress', (SELECT r.progress FROM rows_ AS r WHERE r.challenge_id = d.id AND r.user_id = v_caller),
             'total', CASE WHEN d.kind = 'goal'
                           THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts) END,
             'participants', (SELECT count(*) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts),
             'completed', CASE WHEN d.kind = 'goal'
                               THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts) >= d.target
                               ELSE coalesce((SELECT r.progress FROM rows_ AS r WHERE r.challenge_id = d.id AND r.user_id = v_caller) >= d.target, false) END,
             'leaderboard', (
               SELECT coalesce(jsonb_agg(private.club_person(k.user_id) || jsonb_build_object(
                        'rank', k.rank, 'progress', k.progress, 'is_self', k.user_id = v_caller)
                        ORDER BY k.rank), '[]'::jsonb)
                 FROM ranked AS k
                WHERE k.challenge_id = d.id AND (k.rank <= 100 OR k.user_id = v_caller))
           ) ORDER BY (d.kind = 'goal') DESC, d.created_at, d.id), '[]'::jsonb)
      INTO v_challenges
      FROM defs AS d;
  END IF;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'period_start', p_period_start,
    'club', v_club,
    'membership', v_membership,
    'challenges', coalesce(v_challenges, '[]'::jsonb));
END;
$function$;

DO $postcheck$
BEGIN
  IF has_function_privilege('authenticated', 'private.saker_activity_has_garmin_data(text,jsonb,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.challenge_progress_without_garmin(uuid,text,text,timestamptz[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_club(uuid,date,timestamptz[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_club(uuid,date,timestamptz[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'garmin federation gap grants are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
