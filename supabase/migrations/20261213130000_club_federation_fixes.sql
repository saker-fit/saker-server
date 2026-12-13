-- Forward only: two fixes to clubs across servers (20261213120000_club_federation.sql, already
-- applied to production), from the review of PR 242. Both functions are re-created whole; their
-- grants are unchanged (CREATE OR REPLACE keeps them).
--
-- 1. saker_fed.api_club_worker_membership_result: a leave now has its own outcomes (left,
--    leave_failed). Before, if a member pressed Leave while their server's sync was under way,
--    the sync's result was taken as the delivered leave: the row was ended and deleted without
--    telling the club's server, and the person stayed a member there.
-- 2. public.get_club: with count_remote off, a member from another server still saw their own
--    total counted in the goal total, participants and ranking in their own view. They keep
--    their own my_progress; their row is no longer ranked or summed for them either.
BEGIN;

-- CHANGED: totals from other servers count only when the club's count_remote allows it;
-- owners and moderators see how many members are on other servers.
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
             private.club_member_progress(s.user_id, k.metric, k.sport, p_day_starts, s.user_id = v_caller)
               AS progress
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

-- Records what the club's server answered for one membership. p_outcome: delivered (the request
-- arrived), synced (p_answer is the club's answer) or failed (unreachable; tried again); for a
-- leave, left (the club's server was told) or leave_failed (tried again).
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_membership_result(
  p_membership_id uuid, p_outcome text, p_answer jsonb DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row saker_fed.club_memberships;
  v_status text := p_answer ->> 'status';
  v_share jsonb := p_answer -> 'share_activity';
BEGIN
  SELECT * INTO v_row FROM saker_fed.club_memberships m WHERE m.id = p_membership_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- A leave reports 'left' or 'leave_failed'; any other result belongs to a request or sync
  -- that was already under way. While leaving, only the leave's own result counts, so a sync
  -- that finishes after the member pressed Leave cannot end the row before the club's server
  -- was told. A leave result for a row that is no longer leaving is stale too.
  IF (v_row.status = 'leaving') <> (p_outcome IN ('left', 'leave_failed')) THEN
    RETURN;
  END IF;

  IF p_outcome = 'left' THEN
    -- Told; nothing more to tell (its trigger is skipped).
    UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
    DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
    RETURN;
  END IF;

  IF p_outcome IN ('failed', 'leave_failed') THEN
    UPDATE saker_fed.club_memberships m
       SET attempts = m.attempts + 1,
           last_error = left(coalesce(p_answer ->> 'error', 'unreachable'), 200)
     WHERE m.id = p_membership_id;
    -- A server that stays unreachable for a leave is given up on (its trigger is skipped).
    IF p_outcome = 'leave_failed' AND v_row.attempts + 1 >= 8 THEN
      UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
      DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
    END IF;
    -- So is a request that could never be delivered (about two days of tries).
    UPDATE saker_fed.club_memberships m SET status = 'ended', end_reason = 'club_server_unreachable'
     WHERE m.id = p_membership_id AND m.status = 'requesting' AND m.attempts >= 50;
    RETURN;
  END IF;

  IF p_outcome = 'delivered' THEN
    UPDATE saker_fed.club_memberships m
       SET status = 'waiting', attempts = 0, last_error = NULL, checked_at = NULL
     WHERE m.id = p_membership_id AND m.status = 'requesting';
    RETURN;
  END IF;

  -- p_outcome = 'synced'. Everything the club's server sent is checked first.
  IF v_status IN ('member', 'waiting') THEN
    UPDATE saker_fed.club_memberships m
       SET status = v_status,
           attempts = CASE WHEN v_status = 'member' THEN 3 ELSE least(m.attempts + 1, 5) END,
           last_error = NULL,
           end_reason = NULL,
           share_activity = CASE WHEN jsonb_typeof(v_share) = 'boolean' THEN (v_share #>> '{}')::boolean
                                 ELSE m.share_activity END,
           club = CASE WHEN jsonb_typeof(p_answer -> 'club') = 'object'
                       THEN m.club || saker_fed.clean_club(p_answer -> 'club') ELSE m.club END
     WHERE m.id = p_membership_id;
  ELSE
    UPDATE saker_fed.club_memberships m
       SET status = 'ended',
           last_error = NULL,
           end_reason = CASE WHEN p_answer ->> 'reason' ~ '^[a-z_]{1,48}$' THEN p_answer ->> 'reason'
                             ELSE 'club_ended' END
     WHERE m.id = p_membership_id;
  END IF;
END
$$;

COMMIT;

NOTIFY pgrst, 'reload schema';
