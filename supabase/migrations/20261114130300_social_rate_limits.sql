-- Wave 2, package A, item E (audit P1-S4): per-user sliding limits on
-- comments, follows, likes and posts, and one follow notification per actor
-- and target per 24 hours.
--
-- Where: BEFORE INSERT row triggers on post_comments, user_follows,
-- post_likes, comment_likes and user_posts. Every path that creates these
-- rows (the add_comment, follow_user, send_friend_request, like_post,
-- like_comment and create_*_post RPCs today, or a direct table insert if a
-- grant ever allows one) passes through them.
--
-- The limits live in one table, private.social_rate_limits (one row per
-- action and window). Starting values:
--   comment  20 per 5 minutes, 200 per day
--   follow   30 per 10 minutes, 200 per day
--   like    120 per 5 minutes (post likes and comment likes together)
--   post     20 per hour, 60 per day (interactive posts only, see below)
-- The owner tunes them with an UPDATE on that table; no code change.
--
-- Refusal: SQLSTATE PT429 (PostgREST answers HTTP 429) with the fixed
-- message 'Too many requests. Try again shortly.' and the detail
-- 'saker_social_rate_limit:<action>'. Nothing else about the account is
-- revealed. The refused statement and its transaction roll back.
--
-- Who is limited: only a request whose JWT role is 'authenticated', and only
-- for rows whose actor is that request's own auth.uid(). Never limited:
-- service role, pg_cron and other jobs without a JWT, the postgres owner and
-- the Saker API role (none of them carry an authenticated role claim), and
-- rows a definer function writes for someone other than the requester.
--
-- Which posts are interactive: a user_posts row counts only when the client
-- created it itself, that is when the outermost function on the call stack
-- is create_workout_post or create_activity_post (the share actions), or
-- when there is no function at all (a direct table insert). Posts that are
-- a side effect of another call are never counted or refused: the Daily
-- Baseline (ensure_post, ensure_recap_post_if_enabled), FIT and history
-- imports (match_or_insert_fit_activity calls create_activity_post) and
-- passport claim posts (sync_passport_claim_post). The call stack is read
-- with GET DIAGNOSTICS ... PG_CONTEXT; clients cannot create functions, so
-- they cannot fake a frame.
--
-- Counting: each accepted action appends a row to private.social_rate_events
-- (owner-only, RLS on, no client grants). Counting events instead of the
-- target rows means like-unlike-like and follow-unfollow-follow churn is
-- counted too. A per-user, per-action transaction advisory lock makes the
-- check-then-append exact under concurrency. A BEFORE INSERT trigger also
-- fires for ON CONFLICT DO NOTHING inserts, so a repeated like still uses a
-- token. Rows older than the longest window plus an hour are pruned by the
-- same function (the user's own rows, plus up to 50 stale rows of anyone,
-- SKIP LOCKED). Rows go with the account (FK to auth.users ON DELETE
-- CASCADE).
--
-- Follow notifications: trg_follow_notify (latest: baseline) inserts a
-- follow_request / new_follower notification only when the same actor has
-- not notified the same target in the last 24 hours (event action
-- 'follow_notification', subject = target). This applies to every caller.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE IF NOT EXISTS private.social_rate_limits (
  action text NOT NULL
    CHECK (action IN ('comment', 'follow', 'like', 'post')),
  window_length interval NOT NULL
    CHECK (window_length > interval '0' AND window_length <= interval '7 days'),
  max_events integer NOT NULL CHECK (max_events > 0),
  PRIMARY KEY (action, window_length)
);

COMMENT ON TABLE private.social_rate_limits IS
  'Per-user sliding limits for interactive social writes, one row per action and window. Edit max_events to tune; refusals raise PT429.';

INSERT INTO private.social_rate_limits (action, window_length, max_events)
VALUES
  ('comment', interval '5 minutes', 20),
  ('comment', interval '1 day', 200),
  ('follow', interval '10 minutes', 30),
  ('follow', interval '1 day', 200),
  ('like', interval '5 minutes', 120),
  ('post', interval '1 hour', 20),
  ('post', interval '1 day', 60)
ON CONFLICT (action, window_length) DO NOTHING;

CREATE TABLE IF NOT EXISTS private.social_rate_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  action text NOT NULL CHECK (
    action IN (
      'comment', 'follow', 'like', 'post',
      'follow_notification', 'food_cache_update'
    )
  ),
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS social_rate_events_user_action_time
  ON private.social_rate_events (user_id, action, created_at);
CREATE INDEX IF NOT EXISTS social_rate_events_created_at
  ON private.social_rate_events (created_at);

COMMENT ON TABLE private.social_rate_events IS
  'Recent rate-limited actions per user (social writes, follow notifications, shared food cache refreshes). Pruned automatically; rows go with the account.';

ALTER TABLE private.social_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.social_rate_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.social_rate_limits FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE private.social_rate_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE private.social_rate_limits TO service_role;
GRANT SELECT ON TABLE private.social_rate_events TO service_role;

-- Prune: the user's own stale rows for this action, and a small batch of
-- anyone's stale rows so inactive accounts do not keep rows forever.
CREATE OR REPLACE FUNCTION private.saker_prune_social_rate_events(
  p_user_id uuid,
  p_action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _horizon timestamptz := clock_timestamp() - (
    greatest(
      coalesce(
        (SELECT max(l.window_length) FROM private.social_rate_limits l),
        interval '0'
      ),
      interval '1 day'
    ) + interval '1 hour'
  );
BEGIN
  DELETE FROM private.social_rate_events e
   WHERE e.user_id = p_user_id
     AND e.action = p_action
     AND e.created_at < _horizon;

  DELETE FROM private.social_rate_events e
   WHERE e.id IN (
     SELECT stale.id
       FROM private.social_rate_events stale
      WHERE stale.created_at < _horizon
      ORDER BY stale.created_at
      LIMIT 50
      FOR UPDATE SKIP LOCKED
   );
END;
$$;

-- Check every window for the action, then record the action. Raises PT429
-- when any window is full.
CREATE OR REPLACE FUNCTION private.saker_take_social_rate_token(
  p_user_id uuid,
  p_action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _limit record;
  _count integer;
  _now timestamptz;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('saker_social_rate:' || p_action),
    pg_catalog.hashtext(p_user_id::text)
  );
  _now := clock_timestamp();

  FOR _limit IN
    SELECT l.window_length, l.max_events
      FROM private.social_rate_limits l
     WHERE l.action = p_action
  LOOP
    SELECT count(*)::integer
      INTO _count
      FROM private.social_rate_events e
     WHERE e.user_id = p_user_id
       AND e.action = p_action
       AND e.created_at > _now - _limit.window_length;

    IF _count >= _limit.max_events THEN
      RAISE EXCEPTION USING
        ERRCODE = 'PT429',
        MESSAGE = 'Too many requests. Try again shortly.',
        DETAIL = 'saker_social_rate_limit:' || p_action;
    END IF;
  END LOOP;

  INSERT INTO private.social_rate_events (user_id, action, created_at)
  VALUES (p_user_id, p_action, _now);

  PERFORM private.saker_prune_social_rate_events(p_user_id, p_action);
END;
$$;

-- True when the post being inserted is the client's own share action (or a
-- direct table insert), false when it is a side effect of another call.
CREATE OR REPLACE FUNCTION private.saker_post_insert_is_interactive()
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  _context text;
  _frames text[];
  _outer text;
BEGIN
  GET DIAGNOSTICS _context = PG_CONTEXT;

  -- One entry per function frame, innermost first: this function, then the
  -- rate-limit trigger function, then whatever wrote the row. Only lines that
  -- start with a frame header count ('n': ^ matches after each newline). The
  -- outermost frame is always the last line, because PostgreSQL prints each
  -- nested statement's text before the frame that ran it; the top-level
  -- client query is not printed at all.
  SELECT coalesce(array_agg(m.frame ORDER BY m.ord), ARRAY[]::text[])
    INTO _frames
    FROM (
      SELECT match[1] AS frame, ord
        FROM regexp_matches(
               _context,
               '^(?:PL/pgSQL function|SQL function) "?([A-Za-z0-9_.]+)',
               'gn'
             ) WITH ORDINALITY AS r(match, ord)
    ) m;

  -- This function and the trigger function only: a direct table insert.
  IF cardinality(_frames) <= 2 THEN
    RETURN true;
  END IF;

  _outer := regexp_replace(_frames[cardinality(_frames)], '^public\.', '');
  RETURN _outer IN ('create_workout_post', 'create_activity_post');
END;
$$;

REVOKE ALL ON FUNCTION private.saker_prune_social_rate_events(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.saker_take_social_rate_token(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.saker_post_insert_is_interactive() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.saker_social_rate_limit_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  _uid uuid := auth.uid();
  _actor uuid;
  _action text := TG_ARGV[0];
BEGIN
  IF _uid IS NULL OR coalesce(auth.role(), '') <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'user_follows' THEN
    _actor := NEW.follower_id;
  ELSE
    _actor := NEW.user_id;
  END IF;

  IF _actor IS DISTINCT FROM _uid THEN
    RETURN NEW;
  END IF;

  IF _action = 'post' AND NOT private.saker_post_insert_is_interactive() THEN
    RETURN NEW;
  END IF;

  PERFORM private.saker_take_social_rate_token(_uid, _action);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.saker_social_rate_limit_row() FROM PUBLIC;

DROP TRIGGER IF EXISTS saker_social_rate_limit ON public.post_comments;
CREATE TRIGGER saker_social_rate_limit
  BEFORE INSERT ON public.post_comments
  FOR EACH ROW EXECUTE FUNCTION private.saker_social_rate_limit_row('comment');

DROP TRIGGER IF EXISTS saker_social_rate_limit ON public.user_follows;
CREATE TRIGGER saker_social_rate_limit
  BEFORE INSERT ON public.user_follows
  FOR EACH ROW EXECUTE FUNCTION private.saker_social_rate_limit_row('follow');

DROP TRIGGER IF EXISTS saker_social_rate_limit ON public.post_likes;
CREATE TRIGGER saker_social_rate_limit
  BEFORE INSERT ON public.post_likes
  FOR EACH ROW EXECUTE FUNCTION private.saker_social_rate_limit_row('like');

DROP TRIGGER IF EXISTS saker_social_rate_limit ON public.comment_likes;
CREATE TRIGGER saker_social_rate_limit
  BEFORE INSERT ON public.comment_likes
  FOR EACH ROW EXECUTE FUNCTION private.saker_social_rate_limit_row('like');

DROP TRIGGER IF EXISTS saker_social_rate_limit ON public.user_posts;
CREATE TRIGGER saker_social_rate_limit
  BEFORE INSERT ON public.user_posts
  FOR EACH ROW EXECUTE FUNCTION private.saker_social_rate_limit_row('post');

-- ---------------------------------------------------------------------------
-- Follow notifications: one per actor and target per 24 hours.
-- ---------------------------------------------------------------------------
-- Returns true and records the notice when none was sent in the last 24
-- hours; false when one was.
CREATE OR REPLACE FUNCTION private.saker_note_follow_notification(
  p_actor_id uuid,
  p_target_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_actor_id IS NULL OR p_target_id IS NULL THEN
    RETURN true;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('saker_follow_notification'),
    pg_catalog.hashtext(p_actor_id::text || ':' || p_target_id::text)
  );

  IF EXISTS (
    SELECT 1
      FROM private.social_rate_events e
     WHERE e.user_id = p_actor_id
       AND e.action = 'follow_notification'
       AND e.subject_id = p_target_id
       AND e.created_at > clock_timestamp() - interval '24 hours'
  ) THEN
    RETURN false;
  END IF;

  INSERT INTO private.social_rate_events (user_id, action, subject_id)
  VALUES (p_actor_id, 'follow_notification', p_target_id);

  PERFORM private.saker_prune_social_rate_events(p_actor_id, 'follow_notification');
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION private.saker_note_follow_notification(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.trg_follow_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _actor_name TEXT;
BEGIN
  -- At most one follow notification per actor and target in 24 hours
  -- (wave 2, P1-S4): follow, unfollow, follow again stays quiet.
  IF NOT private.saker_note_follow_notification(NEW.follower_id, NEW.following_id) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(display_name, username, 'Someone')
    INTO _actor_name
    FROM user_profiles WHERE id = NEW.follower_id;

  IF NEW.status = 'pending' THEN
    -- follow_request notification to the target user
    INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      NEW.following_id,
      'follow_request',
      NEW.follower_id,
      NEW.id::text,
      _actor_name || ' wants to follow you'
    );
  ELSIF NEW.status = 'accepted' THEN
    -- new_follower notification to the target user (public profile auto-accept)
    INSERT INTO notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      NEW.following_id,
      'new_follower',
      NEW.follower_id,
      NEW.id::text,
      _actor_name || ' started following you'
    );
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;

NOTIFY pgrst, 'reload schema';
