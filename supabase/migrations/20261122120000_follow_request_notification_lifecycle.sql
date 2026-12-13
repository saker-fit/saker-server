-- Forward only: the follow_request notification follows its request (social polish, wave 7).
--
-- Before: trg_follow_notify (latest: 20261114130300_social_rate_limits.sql) inserts a
-- 'follow_request' notification for the target when a pending user_follows row is created
-- (reference_id = user_follows.id::text, message '<requester> wants to follow you'). Nothing
-- touched it afterwards, so after an accept, a decline or a cancellation the target still saw
-- "wants to follow you" for a request that no longer exists.
--
-- After: one AFTER UPDATE OF status OR DELETE row trigger on public.user_follows, fired only
-- when the old row was pending, keeps that notification in step on every path:
--   * pending -> accepted (respond_follow_request(accept => true), accept_friend_request, any
--     other update): the target's follow_request notification for that row is rewritten in
--     place to type 'new_follower' with message '<requester> started following you' (same
--     actor-name expression as trg_follow_notify). Its id, read flag and created_at are kept.
--     No new row is inserted, so the target never gets a second 'new_follower' for one
--     follow; trg_follow_accepted_notify still sends 'follow_accepted' to the requester.
--   * pending row deleted (respond_follow_request(accept => false), unfollow_user by the
--     requester, block_user, account deletion cascades, any other delete): that
--     follow_request notification is deleted.
-- Rows that were already accepted are never touched (WHEN OLD.status = 'pending').
-- Matching is exact: user_id = the followed account, actor_id = the requester,
-- type = 'follow_request', reference_id = the user_follows id. If trg_follow_notify skipped
-- the notification (one follow notification per actor and target per 24 hours), there is
-- nothing to rewrite or delete and the trigger does nothing.
--
-- public.trg_follow_request_notification_lifecycle(): SECURITY DEFINER (notifications has a
-- select-only policy for clients; the delete and update paths include invoker contexts),
-- search_path '' with every name qualified; EXECUTE revoked from PUBLIC, anon, authenticated
-- and service_role (a trigger does not need EXECUTE to fire).
--
-- Backfill, once: follow_request notifications whose user_follows row is already accepted are
-- rewritten the same way; follow_request notifications whose row no longer exists (declined
-- or cancelled before this migration) are deleted. Pending requests keep their notification.
--
-- Backward compatible: no table, column, policy or RPC signature changes. Older app builds
-- already render 'new_follower' rows ("started following you"), and simply stop seeing stale
-- follow requests.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.trg_follow_request_notification_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor_name text;
BEGIN
  IF OLD.status IS DISTINCT FROM 'pending' THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM 'accepted' THEN
      RETURN NULL;
    END IF;

    v_actor_name := COALESCE(
      (SELECT COALESCE(profile.display_name, profile.username, 'Someone')
         FROM public.user_profiles AS profile
        WHERE profile.id = OLD.follower_id),
      'Someone');

    UPDATE public.notifications AS notification
       SET type = 'new_follower',
           message = v_actor_name || ' started following you'
     WHERE notification.user_id = OLD.following_id
       AND notification.actor_id = OLD.follower_id
       AND notification.type = 'follow_request'
       AND notification.reference_id = OLD.id::text;
  ELSIF TG_OP = 'DELETE' THEN
    DELETE FROM public.notifications AS notification
     WHERE notification.user_id = OLD.following_id
       AND notification.actor_id = OLD.follower_id
       AND notification.type = 'follow_request'
       AND notification.reference_id = OLD.id::text;
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_follow_request_notification_lifecycle()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION public.trg_follow_request_notification_lifecycle() IS
  'AFTER UPDATE OF status OR DELETE on user_follows (old row pending): accept rewrites the target''s follow_request notification for that row to new_follower ("<requester> started following you"); delete (decline, cancel, block, erasure) removes it.';

DROP TRIGGER IF EXISTS trg_follow_request_notification_lifecycle ON public.user_follows;
CREATE TRIGGER trg_follow_request_notification_lifecycle
  AFTER UPDATE OF status OR DELETE ON public.user_follows
  FOR EACH ROW
  WHEN (OLD.status = 'pending')
  EXECUTE FUNCTION public.trg_follow_request_notification_lifecycle();

COMMENT ON TRIGGER trg_follow_request_notification_lifecycle ON public.user_follows IS
  'Keeps the follow_request notification in step with its pending request: rewritten to new_follower on accept, deleted when the request is declined or cancelled.';

-- Backfill, once: requests accepted, declined or cancelled before this migration.
DO $backfill$
DECLARE
  v_rewritten bigint;
  v_deleted bigint;
BEGIN
  UPDATE public.notifications AS notification
     SET type = 'new_follower',
         message = COALESCE(
           (SELECT COALESCE(profile.display_name, profile.username, 'Someone')
              FROM public.user_profiles AS profile
             WHERE profile.id = follow.follower_id),
           'Someone') || ' started following you'
    FROM public.user_follows AS follow
   WHERE notification.type = 'follow_request'
     AND notification.reference_id = follow.id::text
     AND notification.user_id = follow.following_id
     AND notification.actor_id = follow.follower_id
     AND follow.status = 'accepted';
  GET DIAGNOSTICS v_rewritten = ROW_COUNT;

  DELETE FROM public.notifications AS notification
   WHERE notification.type = 'follow_request'
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_follows AS follow
        WHERE follow.id::text = notification.reference_id
          AND follow.following_id = notification.user_id
          AND follow.follower_id = notification.actor_id);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  RAISE NOTICE 'follow request notifications: % rewritten to new_follower, % stale deleted',
    v_rewritten, v_deleted;
END
$backfill$;

DO $postcheck$
BEGIN
  IF has_function_privilege('authenticated', 'public.trg_follow_request_notification_lifecycle()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.trg_follow_request_notification_lifecycle()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.trg_follow_request_notification_lifecycle()', 'EXECUTE')
     OR NOT (SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""']
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = 'public.trg_follow_request_notification_lifecycle()'::regprocedure)
     OR NOT EXISTS (
       SELECT 1
         FROM pg_catalog.pg_trigger AS t
        WHERE t.tgrelid = 'public.user_follows'::regclass
          AND t.tgname = 'trg_follow_request_notification_lifecycle'
          AND t.tgfoid = 'public.trg_follow_request_notification_lifecycle()'::regprocedure
          AND t.tgenabled = 'O'
          AND NOT t.tgisinternal)
     OR EXISTS (
       SELECT 1
         FROM public.notifications AS notification
         JOIN public.user_follows AS follow
           ON follow.id::text = notification.reference_id
        WHERE notification.type = 'follow_request'
          AND follow.status = 'accepted'
          AND follow.following_id = notification.user_id
          AND follow.follower_id = notification.actor_id) THEN
    RAISE EXCEPTION 'follow request notification lifecycle trigger, grants or backfill are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
