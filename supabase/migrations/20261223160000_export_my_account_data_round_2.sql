-- "Download all my data" on the website: the tables added on December 22, 2026.
--
-- Re-creates export_my_account_data() (20261223140000) with its 21 sections unchanged and eight
-- more: club expeditions, help with a training plan, access keys and moves from another server.
-- Race-day kits and finish-line claims are not here: people can read their own rows of those.
--
-- Left out on purpose, besides what 20261223140000 lists:
--   * the hash of an access key, and the hash of the server an account moved from;
--   * for a helper: the sessions of the plan they suggested changes to; for both: who the other is;
--   * for someone who left the club: how the expedition they started went on.
--
-- Needs 20261223070000, 070100, 110000 and 111000, and stops before changing anything without them.
-- Reads only. Undo: re-create the function from 20261223140000.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- The function body is not checked against the tables when it is created, and one missing table
-- would break the whole download.
DO $needs$
DECLARE
  missing text;
BEGIN
  SELECT pg_catalog.string_agg(t, ', ') INTO missing
    FROM pg_catalog.unnest(ARRAY[
      'public.club_expeditions', 'public.club_expedition_finishers',
      'private.club_expedition_months', 'private.club_expedition_routes',
      'public.plan_helpers', 'public.plan_suggestions',
      'private.personal_access_keys', 'private.account_moves']) AS t
   WHERE pg_catalog.to_regclass(t) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Apply the earlier migrations first. Missing: %', missing;
  END IF;
END;
$needs$;

CREATE OR REPLACE FUNCTION public.export_my_account_data()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    -- The club's live row belongs to whoever owns it now. Someone who made a club and then
    -- handed it over keeps only the fact that they made it, never its current invite code.
    'clubs_created', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', c.id, 'created_at', c.created_at,
               'owner_now', o.user_id IS NOT NULL)
             || CASE WHEN o.user_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
               'name', c.name, 'description', c.description, 'visibility', c.visibility,
               'invite_code', c.invite_code, 'reach', c.reach, 'count_remote', c.count_remote,
               'moderation_hidden', c.moderation_hidden,
               'moderation_hidden_reason', c.moderation_hidden_reason,
               'updated_at', c.updated_at) END ORDER BY c.id)
        FROM public.clubs AS c
        LEFT JOIN public.club_members AS o
          ON o.club_id = c.id AND o.user_id = caller AND o.role = 'owner'
       WHERE c.created_by = caller), '[]'::jsonb),
    'club_memberships', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'club_id', m.club_id, 'club_name', c.name, 'role', m.role,
               'share_activity', m.share_activity, 'hide_from_leaderboard', m.hide_from_leaderboard,
               'muted_until', m.muted_until, 'joined_at', m.joined_at, 'updated_at', m.updated_at)
               ORDER BY m.club_id)
        FROM public.club_members AS m
        JOIN public.clubs AS c ON c.id = m.club_id
       WHERE m.user_id = caller), '[]'::jsonb),
    'club_posts', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', p.id, 'club_id', p.club_id, 'body', p.body,
               'created_at', p.created_at, 'deleted_at', p.deleted_at, 'removed_at', p.removed_at,
               'moderation_hidden', p.moderation_hidden,
               'moderation_hidden_reason', p.moderation_hidden_reason) ORDER BY p.id)
        FROM public.club_posts AS p WHERE p.author_id = caller), '[]'::jsonb),
    'club_join_requests', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'club_id', r.club_id, 'kind', r.kind,
               'share_activity', r.share_activity, 'created_at', r.created_at) ORDER BY r.club_id)
        FROM public.club_join_requests AS r WHERE r.user_id = caller), '[]'::jsonb),
    'club_challenges_created', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', h.id, 'club_id', h.club_id, 'kind', h.kind,
               'metric', h.metric, 'sport', h.sport, 'target', h.target,
               'period_start', h.period_start, 'created_at', h.created_at) ORDER BY h.id)
        FROM public.club_challenges AS h WHERE h.created_by = caller), '[]'::jsonb),
    'race_share_links', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'token', t.token, 'event_instance_id', t.event_instance_id,
               'created_at', t.created_at, 'expires_at', t.expires_at, 'revoked_at', t.revoked_at)
               ORDER BY t.created_at, t.token)
        FROM public.event_share_tokens AS t WHERE t.created_by_user_id = caller), '[]'::jsonb),
    'recipe_share_links', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'token', s.token, 'recipe_id', s.recipe_id,
               'created_at', s.created_at) ORDER BY s.recipe_id, s.token)
        FROM private.recipe_shares AS s WHERE s.user_id = caller), '[]'::jsonb),
    'post_routes', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'post_id', r.post_id, 'image_path', r.image_path,
               'style', r.style, 'segments', r.segments, 'created_at', r.created_at)
               ORDER BY r.post_id)
        FROM private.post_routes AS r WHERE r.user_id = caller), '[]'::jsonb),
    'activity_best_efforts', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'activity_id', b.activity_id, 'label', b.label,
               'meters', b.meters, 'seconds', b.seconds) ORDER BY b.activity_id, b.meters, b.label)
        FROM private.activity_best_efforts AS b WHERE b.user_id = caller), '[]'::jsonb),
    'medal_requests', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'medal_key', q.medal_key, 'reason', q.reason,
               'created_at', q.created_at) ORDER BY q.medal_key)
        FROM private.medal_requests AS q WHERE q.user_id = caller), '[]'::jsonb),
    'passport_rejections', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'event_instance_id', j.event_instance_id,
               'official_event_id', j.official_event_id, 'event_date', j.event_date,
               'event_distance_m', j.event_distance_m, 'linked_activity_id', j.linked_activity_id,
               'rejected_at', j.rejected_at) ORDER BY j.event_instance_id)
        FROM private.passport_rejections AS j WHERE j.user_id = caller), '[]'::jsonb),
    'following_on_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', f.id, 'server', a.origin, 'username', a.username,
               'display_name', a.display_name, 'status', f.status, 'created_at', f.created_at)
               ORDER BY f.id)
        FROM saker_fed.following AS f
        JOIN saker_fed.accounts AS a ON a.id = f.account_id
       WHERE f.user_id = caller), '[]'::jsonb),
    'likes_on_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'following_id', r.following_id, 'post_id', r.remote_post_id,
               'liked', r.liked, 'updated_at', r.updated_at) ORDER BY r.id)
        FROM saker_fed.reactions AS r
        JOIN saker_fed.following AS f ON f.id = r.following_id
       WHERE f.user_id = caller), '[]'::jsonb),
    'comments_on_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'following_id', o.following_id, 'post_id', o.remote_post_id,
               'body', o.body, 'status', o.status, 'created_at', o.created_at) ORDER BY o.id)
        FROM saker_fed.comment_outbox AS o
        JOIN saker_fed.following AS f ON f.id = o.following_id
       WHERE f.user_id = caller), '[]'::jsonb),
    'blocked_on_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'server', b.origin, 'username', b.username,
               'created_at', b.created_at) ORDER BY b.origin, b.username)
        FROM saker_fed.blocked_people AS b WHERE b.user_id = caller), '[]'::jsonb),
    'clubs_on_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', m.id, 'server', m.origin, 'club_id', m.remote_club_id,
               'club_name', m.club ->> 'name', 'status', m.status, 'end_reason', m.end_reason,
               'share_activity', m.share_activity, 'created_at', m.created_at) ORDER BY m.id)
        FROM saker_fed.club_memberships AS m WHERE m.user_id = caller), '[]'::jsonb),
    'reports_about_other_servers', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', r.id, 'target_type', r.target_type, 'target_id', r.target_id,
               'server', r.origin, 'reason', r.reason, 'reporter_note', r.reporter_note,
               'status', r.status, 'resolution', r.resolution, 'resolved_at', r.resolved_at,
               'created_at', r.created_at) ORDER BY r.id)
        FROM saker_fed.reports AS r WHERE r.reporter_user_id = caller), '[]'::jsonb),
    'garmin_connection', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'garmin_user_id', g.garmin_user_id, 'permissions', g.permissions,
               'connected_at', g.connected_at, 'updated_at', g.updated_at,
               'last_push_at', g.last_push_at))
        FROM private.garmin_connections AS g WHERE g.user_id = caller), '[]'::jsonb),
    'garmin_workouts_sent', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'planned_workout_id', w.planned_workout_id,
               'scheduled_date', w.scheduled_date, 'garmin_workout_id', w.garmin_workout_id,
               'pushed_at', w.pushed_at) ORDER BY w.scheduled_date, w.planned_workout_id)
        FROM private.garmin_workout_pushes AS w WHERE w.user_id = caller), '[]'::jsonb),
    'saker_pro', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'entitlement', e.entitlement, 'active', e.active,
               'expires_at', e.expires_at, 'grace_until', e.grace_until,
               'period_type', e.period_type, 'store', e.store, 'product_id', e.product_id,
               'updated_at', e.updated_at) ORDER BY e.entitlement)
        FROM private.entitlements AS e WHERE e.user_id = caller), '[]'::jsonb),
    'ai_usage_monthly', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'month', pg_catalog.to_char(l.month, 'YYYY-MM'), 'model', l.model,
               'request_count', l.request_count, 'input_tokens', l.input_tokens,
               'output_tokens', l.output_tokens, 'cache_read_tokens', l.cache_read_tokens,
               'cache_write_tokens', l.cache_write_tokens, 'cost_micro_usd', l.cost_micro_usd)
               ORDER BY l.month, l.model)
        FROM private.ai_usage_ledger AS l WHERE l.user_id = caller), '[]'::jsonb),
    -- How an expedition went is the club's news: only a member still gets it.
    'club_expeditions_started', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', x.id, 'club_id', x.club_id, 'route', t.name,
               'distance_m', x.distance_m, 'sports', x.sports, 'started_at', x.started_at)
             || CASE WHEN m.user_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
               'finished_at', x.finished_at, 'ended_at', x.ended_at) END ORDER BY x.id)
        FROM public.club_expeditions AS x
        JOIN private.club_expedition_routes AS t ON t.route_key = x.route_key
        LEFT JOIN public.club_members AS m ON m.club_id = x.club_id AND m.user_id = caller
       WHERE x.created_by = caller), '[]'::jsonb),
    'club_expeditions_finished', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'expedition_id', f.expedition_id, 'distance_m', f.distance_m,
               'distance_without_garmin_m', f.distance_without_garmin_m) ORDER BY f.expedition_id)
        FROM public.club_expedition_finishers AS f WHERE f.user_id = caller), '[]'::jsonb),
    'club_expedition_distance_monthly', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'expedition_id', d.expedition_id,
               'month', pg_catalog.to_char(d.period_start, 'YYYY-MM'), 'sport', d.sport,
               'baseline_m', d.baseline_m, 'distance_m', d.distance_m,
               'distance_without_garmin_m', d.distance_without_garmin_m)
               ORDER BY d.expedition_id, d.period_start, d.sport)
        FROM private.club_expedition_months AS d WHERE d.user_id = caller), '[]'::jsonb),
    -- Both sides of plan help, without naming the other person.
    'plan_help', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller,
               'role', CASE WHEN h.owner_id = caller THEN 'plan_owner' ELSE 'helper' END,
               'invited_at', h.invited_at, 'accepted_at', h.accepted_at)
               ORDER BY h.owner_id = caller DESC, h.invited_at, h.owner_id)
        FROM public.plan_helpers AS h
       WHERE h.owner_id = caller OR h.helper_id = caller), '[]'::jsonb),
    'plan_suggestions_received', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', g.id, 'note', g.note, 'actions', g.actions,
               'before_sessions', g.before_sessions, 'after_sessions', g.after_sessions,
               'status', g.status, 'created_at', g.created_at, 'decided_at', g.decided_at)
               ORDER BY g.id)
        FROM public.plan_suggestions AS g WHERE g.owner_id = caller), '[]'::jsonb),
    -- The sessions belong to the plan's owner, so the helper gets their own note and the answer.
    'plan_suggestions_sent', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'id', g.id, 'note', g.note, 'status', g.status,
               'created_at', g.created_at, 'decided_at', g.decided_at) ORDER BY g.id)
        FROM public.plan_suggestions AS g WHERE g.helper_id = caller), '[]'::jsonb),
    'access_keys', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'name', k.name, 'hint', k.hint, 'created_at', k.created_at,
               'last_used_at', k.last_used_at) ORDER BY k.created_at, k.id)
        FROM private.personal_access_keys AS k WHERE k.user_id = caller), '[]'::jsonb),
    'account_moves', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'user_id', caller, 'created_at', v.created_at) ORDER BY v.id)
        FROM private.account_moves AS v WHERE v.user_id = caller), '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.export_my_account_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_account_data() TO authenticated;
COMMENT ON FUNCTION public.export_my_account_data() IS
  'The caller''s own rows in tables their session cannot select (clubs, share links, plan help, access keys, other servers, Garmin, Pro, AI use), keyed by section (website data export).';

NOTIFY pgrst, 'reload schema';

COMMIT;
