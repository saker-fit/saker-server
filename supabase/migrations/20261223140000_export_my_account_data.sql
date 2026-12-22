-- "Download all my data" on the website: the caller's own rows that their session cannot select.
--
-- export_my_social_data() covers posts, comments, likes and reports. Later features keep their
-- rows behind functions only, so the download left them out: clubs, share links, routes on
-- posts, best efforts, medal requests, people and clubs on other Saker servers, the Garmin
-- connection, Saker Pro status and monthly AI use. export_my_account_data() returns them, keyed
-- by section; every row carries the caller's id as user_id.
--
-- Left out on purpose:
--   * credentials: Garmin tokens and the tokens that link this server to others;
--   * other people's data: who else is in a club, a club's audit log, bans and moderators' ids,
--     followers, the copied text in a report about someone else, and the details and invite
--     code of a club the caller made but no longer owns;
--   * the store's transaction reference, and working rows (queues, caches, sync state).
--
-- Reads only. Undo: DROP FUNCTION public.export_my_account_data();
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.export_my_account_data()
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
        FROM private.ai_usage_ledger AS l WHERE l.user_id = caller), '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.export_my_account_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_account_data() TO authenticated;
COMMENT ON FUNCTION public.export_my_account_data() IS
  'The caller''s own rows in tables their session cannot select (clubs, share links, other servers, Garmin, Pro, AI use), keyed by section (website data export).';

NOTIFY pgrst, 'reload schema';

COMMIT;
