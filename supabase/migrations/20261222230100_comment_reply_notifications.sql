-- Forward only: tell people when someone replies to their comment.
--
-- trg_comment_notify told only the post's owner, so when the owner (or anyone
-- else) answered a comment, the person who wrote it never heard. Now a reply
-- also notifies the comment's author and the others who replied under it: the
-- app keeps threads one level deep, so a reply to a reply has the first
-- comment as its parent.
--
-- The notification keeps type 'comment' (reference_id is the post), so every
-- app build shows it, a tap opens the post, and the Comments push switch
-- covers it. One comment gives one person at most one notification. Someone is
-- skipped when they can no longer see the post, when either side blocked the
-- other, or when they muted the person replying. The owner is told about every
-- comment, as before.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- _can_view_post answers only for the signed-in caller (20261114130000), and
-- here the caller is the person replying. A trigger has to ask for someone
-- else, so this asks as them and puts the caller back.
CREATE FUNCTION private.can_view_post_as(p_user uuid, p_post uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _claims text := current_setting('request.jwt.claims', true);
  _sub text := current_setting('request.jwt.claim.sub', true);
  _result boolean;
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', p_user)::text, true);
  PERFORM set_config('request.jwt.claim.sub', p_user::text, true);
  _result := public._can_view_post(p_user, p_post);
  PERFORM set_config('request.jwt.claims', COALESCE(_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(_sub, ''), true);
  RETURN COALESCE(_result, false);
END;
$function$;

REVOKE ALL ON FUNCTION private.can_view_post_as(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.can_view_post_as(uuid, uuid) IS
  'Whether p_user may see the post, for triggers that notify someone other than the caller. An error undoes the change of caller with the statement.';

CREATE OR REPLACE FUNCTION public.trg_comment_notify()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _post_owner uuid;
  _actor_name text;
  _root_author uuid;
  _recipient uuid;
BEGIN
  SELECT p.user_id INTO _post_owner
    FROM public.user_posts AS p WHERE p.id = NEW.post_id;
  IF _post_owner IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(u.display_name, u.username, 'Someone') INTO _actor_name
    FROM public.user_profiles AS u WHERE u.id = NEW.user_id;
  _actor_name := COALESCE(_actor_name, 'Someone');

  IF NEW.parent_comment_id IS NOT NULL THEN
    SELECT c.user_id INTO _root_author
      FROM public.post_comments AS c WHERE c.id = NEW.parent_comment_id;
  END IF;

  IF _post_owner <> NEW.user_id THEN
    INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
    VALUES (_post_owner, 'comment', NEW.user_id, NEW.post_id::text,
            _actor_name || CASE WHEN _root_author = _post_owner
                                THEN ' replied to your comment'
                                ELSE ' commented on your post' END);
  END IF;

  IF NEW.parent_comment_id IS NULL THEN
    RETURN NEW;
  END IF;

  FOR _recipient IN
    SELECT t.user_id
      FROM (
        SELECT _root_author AS user_id, 0 AS rank, now() AS last_at
        UNION ALL
        SELECT c.user_id, 1, max(c.created_at)
          FROM public.post_comments AS c
         WHERE c.parent_comment_id = NEW.parent_comment_id
           AND c.user_id <> _root_author
           AND NOT COALESCE(c.moderation_hidden, false)
         GROUP BY c.user_id
      ) AS t
     WHERE t.user_id NOT IN (NEW.user_id, _post_owner)
       AND NOT EXISTS (
         SELECT 1 FROM public.user_blocks AS b
          WHERE (b.blocker_id = t.user_id AND b.blocked_id = NEW.user_id)
             OR (b.blocker_id = NEW.user_id AND b.blocked_id = t.user_id))
       AND NOT EXISTS (
         SELECT 1 FROM public.user_mutes AS m
          WHERE m.muter_id = t.user_id AND m.muted_id = NEW.user_id
            AND m.scope = 'all')
     ORDER BY t.rank, t.last_at DESC
     LIMIT 20
  LOOP
    IF private.can_view_post_as(_recipient, NEW.post_id) THEN
      INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
      VALUES (_recipient, 'comment', NEW.user_id, NEW.post_id::text,
              _actor_name || CASE WHEN _recipient = _root_author
                                  THEN ' replied to your comment'
                                  ELSE ' also replied to a comment you answered' END);
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.trg_comment_notify() IS
  'AFTER INSERT on post_comments: notifies the post''s owner, and for a reply the comment''s author and the others who replied under it.';

COMMIT;
