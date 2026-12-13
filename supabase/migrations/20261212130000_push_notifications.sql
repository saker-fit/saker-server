-- Forward only: push notifications for social activity (comments, likes,
-- new followers, follow requests, accepted follows).
--
-- Nothing here sends anything by itself, and nothing is behind Saker Pro.
--
--   public.push_devices        one row per phone that turned push on. Owner
--                              reads a few columns; writes go through
--                              register_push_device / unregister_push_device.
--   public.push_preferences    which kinds push for an account. No row means
--                              every kind is on. Read by the owner; written
--                              through set_push_preferences.
--   private.push_deliveries    the outbox: one row per notification and
--                              device. Filled by an AFTER INSERT trigger on
--                              public.notifications that applies the
--                              preferences and the same block and suspension
--                              filter as get_notifications
--                              (20261114130100_social_block_filters.sql).
--   private.push_state         the last wake, so a burst of notifications
--                              wakes the sender once.
--
-- Delivery: the trigger queues one pg_net POST (at most one every two
-- seconds) to the Edge Function `push-sender`
-- (supabase/functions/push-sender), and the pg_cron job saker-push-sweep
-- runs private.push_sweep() every minute: it wakes the sender when due rows
-- are waiting, expires stale rows and applies retention. push-sender claims
-- rows with public.push_claim(), sends them (APNs, FCM HTTP v1, or the Saker
-- push gateway on a self-hosted server) and
-- reports with public.push_report(). Both RPCs are service_role only and
-- check the Vault secret `push_sender_secret` inside the database, like
-- 20261211193138_uptime_check.sql; the function holds no copy.
--
-- Unconfigured = harmless: without the Vault secrets `push_sender_url` and
-- `push_sender_secret` nothing is ever posted, and the sweep marks waiting
-- rows skipped_unconfigured. push-sender marks rows for a transport whose
-- keys are missing the same way. Retention deletes finished rows after
-- 7 days. A notification insert never fails because of push: the trigger
-- body swallows every error with a warning.
--
-- A device is disabled (not deleted) when its push service says the token
-- is gone (APNs 410 / BadDeviceToken, FCM UNREGISTERED)
-- or after 10 failures in a row. Registering the same token again enables
-- it. Disabled rows are deleted after 90 days.
--
-- Configuration (operator, per environment; nothing secret is in the repo):
--   select vault.create_secret(
--     'https://<project-ref>.supabase.co/functions/v1/push-sender',
--     'push_sender_url');
--   select vault.create_secret(
--     encode(extensions.gen_random_bytes(32), 'hex'), 'push_sender_secret');
-- A Saker Community Server sets both itself (server/community/community.sql).
-- See docs/release/PUSH_NOTIFICATION_KEYS.md for the transport keys.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- pg_net is already enabled by 20261113100500_content_report_email.sql where
-- it exists; repeat the guarded create so this migration stands alone.
DO $pg_net$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
EXCEPTION
  WHEN OTHERS THEN
    RAISE NOTICE 'pg_net not available (% %); push wake-ups stay off',
      SQLSTATE, SQLERRM;
END
$pg_net$;

-- ---------------------------------------------------------------------------
-- Devices
-- ---------------------------------------------------------------------------
CREATE TABLE public.push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  -- apns / fcm: the phone's own token, sent to by this server.
  -- gateway: a sealed handle from the Saker push gateway (self-hosted
  --          servers); only the gateway can open it.
  provider text NOT NULL
    CONSTRAINT push_devices_provider_check
    CHECK (provider IN ('apns', 'fcm', 'gateway')),
  platform text NOT NULL
    CONSTRAINT push_devices_platform_check
    CHECK (platform IN ('ios', 'android')),
  token text NOT NULL
    CONSTRAINT push_devices_token_length CHECK (char_length(token) BETWEEN 8 AND 2048),
  environment text NOT NULL DEFAULT 'production'
    CONSTRAINT push_devices_environment_check
    CHECK (environment IN ('production', 'sandbox')),
  app_build integer CONSTRAINT push_devices_app_build_check CHECK (app_build IS NULL OR app_build BETWEEN 0 AND 1000000000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  failure_count integer NOT NULL DEFAULT 0,
  disabled_at timestamptz,
  disabled_reason text
    CONSTRAINT push_devices_disabled_reason_length CHECK (char_length(disabled_reason) <= 64),
  CONSTRAINT push_devices_provider_platform CHECK (
    (provider = 'apns' AND platform = 'ios')
    OR (provider = 'fcm' AND platform = 'android')
    OR provider = 'gateway'),
  CONSTRAINT push_devices_token_unique UNIQUE (provider, token)
);

CREATE INDEX push_devices_user ON public.push_devices (user_id) WHERE disabled_at IS NULL;
CREATE INDEX push_devices_user_id_fk ON public.push_devices (user_id);

COMMENT ON TABLE public.push_devices IS
  'Phones that turned on push notifications (migration 20261212130000). The owner reads id, provider, platform and state; tokens are never readable through the Data API. Written only by register_push_device / unregister_push_device and the push sender.';

ALTER TABLE public.push_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_devices FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, user_id, provider, platform, environment, created_at, updated_at,
              last_success_at, disabled_at, disabled_reason)
  ON TABLE public.push_devices TO authenticated;
GRANT ALL ON TABLE public.push_devices TO service_role;

CREATE POLICY push_devices_select_own ON public.push_devices
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- Preferences
-- ---------------------------------------------------------------------------
-- One boolean per kind. A future kind adds a column (default true) and a line
-- in private.push_preference_column(); older apps simply leave it alone.
CREATE TABLE public.push_preferences (
  user_id uuid PRIMARY KEY DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  comments boolean NOT NULL DEFAULT true,
  likes boolean NOT NULL DEFAULT true,
  new_followers boolean NOT NULL DEFAULT true,
  follow_requests boolean NOT NULL DEFAULT true,
  follow_accepted boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.push_preferences IS
  'Which social notifications push to this account''s phones (migration 20261212130000). No row = all on. Owner reads; set_push_preferences writes.';

ALTER TABLE public.push_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.push_preferences TO authenticated;
GRANT ALL ON TABLE public.push_preferences TO service_role;

CREATE POLICY push_preferences_select_own ON public.push_preferences
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- ---------------------------------------------------------------------------
-- Outbox and wake state (private; no app role can reach them)
-- ---------------------------------------------------------------------------
CREATE TABLE private.push_deliveries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES public.notifications (id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES public.push_devices (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT push_deliveries_status_check CHECK (status IN (
      'pending', 'sending', 'sent', 'failed', 'gone', 'suppressed',
      'skipped_unconfigured', 'expired')),
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_error text CONSTRAINT push_deliveries_error_length CHECK (char_length(last_error) <= 200),
  CONSTRAINT push_deliveries_once UNIQUE (notification_id, device_id)
);

CREATE INDEX push_deliveries_due ON private.push_deliveries (next_attempt_at, id)
  WHERE status IN ('pending', 'sending');
CREATE INDEX push_deliveries_device ON private.push_deliveries (device_id);
CREATE INDEX push_deliveries_user ON private.push_deliveries (user_id);
CREATE INDEX push_deliveries_updated ON private.push_deliveries (updated_at);

COMMENT ON TABLE private.push_deliveries IS
  'Push outbox (migration 20261212130000): one row per notification and device. Claimed and reported only by the push-sender Edge Function; finished rows are deleted after 7 days.';

ALTER TABLE private.push_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.push_deliveries FROM PUBLIC, anon, authenticated;

CREATE TABLE private.push_state (
  id integer PRIMARY KEY CONSTRAINT push_state_singleton CHECK (id = 1),
  last_wake_at timestamptz
);
INSERT INTO private.push_state (id, last_wake_at) VALUES (1, NULL);
ALTER TABLE private.push_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.push_state FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The preference column that governs a notification type, or NULL for a type
-- that never pushes.
CREATE OR REPLACE FUNCTION private.push_preference_column(p_type text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE p_type
    WHEN 'comment' THEN 'comments'
    WHEN 'like' THEN 'likes'
    WHEN 'comment_like' THEN 'likes'
    WHEN 'new_follower' THEN 'new_followers'
    WHEN 'follow_request' THEN 'follow_requests'
    WHEN 'follow_accepted' THEN 'follow_accepted'
  END;
$function$;

REVOKE ALL ON FUNCTION private.push_preference_column(text) FROM PUBLIC, anon, authenticated;

-- True when a notification of p_type from p_actor may push to p_user right
-- now: the kind is on, the actor is not the user, the actor is not suspended
-- or deleting, and neither has blocked the other (get_notifications' filter).
CREATE OR REPLACE FUNCTION private.push_allowed(p_user uuid, p_actor uuid, p_type text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _column text := private.push_preference_column(p_type);
  _prefs jsonb;
BEGIN
  IF _column IS NULL OR p_user IS NULL OR p_actor IS NULL OR p_user = p_actor THEN
    RETURN false;
  END IF;
  SELECT to_jsonb(p) INTO _prefs FROM public.push_preferences AS p WHERE p.user_id = p_user;
  IF _prefs IS NOT NULL AND (_prefs ->> _column)::boolean IS NOT TRUE THEN
    RETURN false;
  END IF;
  IF private.saker_account_hidden_from_others(p_actor) THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1 FROM public.user_blocks AS b
     WHERE (b.blocker_id = p_user AND b.blocked_id = p_actor)
        OR (b.blocker_id = p_actor AND b.blocked_id = p_user));
END;
$function$;

REVOKE ALL ON FUNCTION private.push_allowed(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.push_secret_matches(p_token text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _secret text;
BEGIN
  SELECT ds.decrypted_secret INTO _secret
    FROM vault.decrypted_secrets AS ds
   WHERE ds.name = 'push_sender_secret'
   LIMIT 1;
  RETURN NULLIF(btrim(COALESCE(_secret, '')), '') IS NOT NULL
     AND p_token IS NOT NULL
     AND extensions.digest(btrim(_secret), 'sha256')
         = extensions.digest(btrim(p_token), 'sha256');
END;
$function$;

REVOKE ALL ON FUNCTION private.push_secret_matches(text) FROM PUBLIC, anon, authenticated;

-- Queues one POST to push-sender when the Vault secrets are set. Without
-- p_force, at most one every two seconds: a transaction that finds the wake
-- row taken by another one skips (that one wakes), and push-sender looks
-- again shortly after draining. Never raises.
CREATE OR REPLACE FUNCTION private.push_wake(p_force boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _url text;
  _secret text;
BEGIN
  BEGIN
    SELECT ds.decrypted_secret INTO _url
      FROM vault.decrypted_secrets AS ds
     WHERE ds.name = 'push_sender_url' LIMIT 1;
    SELECT ds.decrypted_secret INTO _secret
      FROM vault.decrypted_secrets AS ds
     WHERE ds.name = 'push_sender_secret' LIMIT 1;
    IF NULLIF(btrim(COALESCE(_url, '')), '') IS NULL
       OR NULLIF(btrim(COALESCE(_secret, '')), '') IS NULL THEN
      RETURN false;
    END IF;

    UPDATE private.push_state AS s
       SET last_wake_at = clock_timestamp()
     WHERE s.id = (
       SELECT st.id FROM private.push_state AS st
        WHERE st.id = 1
          AND (p_force
               OR st.last_wake_at IS NULL
               OR st.last_wake_at < clock_timestamp() - interval '2 seconds')
        FOR UPDATE SKIP LOCKED);
    IF NOT FOUND THEN
      RETURN false;
    END IF;

    PERFORM net.http_post(
      url := btrim(_url),
      body := '{"reason":"wake"}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-sender-secret', btrim(_secret)
      ),
      timeout_milliseconds := 55000
    );
    RETURN true;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'push wake not queued: % (%)', SQLERRM, SQLSTATE;
      RETURN false;
  END;
END;
$function$;

REVOKE ALL ON FUNCTION private.push_wake(boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Outbox trigger
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.push_enqueue_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _queued integer;
BEGIN
  BEGIN
    -- Cheapest test first: most accounts have no push device.
    IF NOT EXISTS (
      SELECT 1 FROM public.push_devices AS d
       WHERE d.user_id = NEW.user_id AND d.disabled_at IS NULL) THEN
      RETURN NULL;
    END IF;
    IF NOT private.push_allowed(NEW.user_id, NEW.actor_id, NEW.type) THEN
      RETURN NULL;
    END IF;

    INSERT INTO private.push_deliveries (notification_id, device_id, user_id)
    SELECT NEW.id, d.id, d.user_id
      FROM public.push_devices AS d
     WHERE d.user_id = NEW.user_id AND d.disabled_at IS NULL
     ORDER BY d.updated_at DESC
     LIMIT 10
    ON CONFLICT ON CONSTRAINT push_deliveries_once DO NOTHING;
    GET DIAGNOSTICS _queued = ROW_COUNT;

    IF _queued > 0 THEN
      PERFORM private.push_wake(false);
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'push for notification % not queued: % (%)',
        NEW.id, SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.push_enqueue_notification() IS
  'AFTER INSERT on notifications: queues one push delivery per enabled device when the kind is on and the actor is neither blocked, blocking nor suspended; never raises.';

REVOKE ALL ON FUNCTION private.push_enqueue_notification() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notifications_push ON public.notifications;
CREATE TRIGGER trg_notifications_push
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION private.push_enqueue_notification();

-- ---------------------------------------------------------------------------
-- App RPCs (signed-in callers, own rows only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_push_device(
  p_provider text,
  p_platform text,
  p_token text,
  p_environment text DEFAULT 'production',
  p_app_build integer DEFAULT NULL,
  p_previous_device_id uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _token text := btrim(COALESCE(p_token, ''));
  _env text := COALESCE(NULLIF(btrim(p_environment), ''), 'production');
  _id uuid;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_provider IS NULL OR p_provider NOT IN ('apns', 'fcm', 'gateway')
     OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android')
     OR _env NOT IN ('production', 'sandbox') THEN
    RAISE EXCEPTION 'invalid push device' USING ERRCODE = '22023';
  END IF;

  -- Token shapes.
  IF p_provider = 'apns' AND (_token !~ '^[0-9a-fA-F]+$' OR char_length(_token) NOT BETWEEN 64 AND 200) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  ELSIF p_provider = 'fcm' AND (_token !~ '^[A-Za-z0-9_:.-]+$' OR char_length(_token) < 20) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  ELSIF p_provider = 'gateway' AND (_token !~ '^v1\.[A-Za-z0-9_-]+$' OR char_length(_token) < 43) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  END IF;
  IF p_provider = 'apns' THEN
    _token := lower(_token);
  END IF;

  -- A token belongs to one phone: when another account signed in on it, the
  -- token moves to the account signed in now.
  DELETE FROM public.push_devices AS d
   WHERE d.provider = p_provider AND d.token = _token AND d.user_id <> _caller;

  INSERT INTO public.push_devices AS d (
    user_id, provider, platform, token, environment, app_build)
  VALUES (
    _caller, p_provider, p_platform, _token, _env, p_app_build)
  ON CONFLICT ON CONSTRAINT push_devices_token_unique DO UPDATE
     SET platform = EXCLUDED.platform,
         environment = EXCLUDED.environment,
         app_build = EXCLUDED.app_build,
         updated_at = now(),
         failure_count = 0,
         disabled_at = NULL,
         disabled_reason = NULL
  RETURNING d.id INTO _id;

  IF p_previous_device_id IS NOT NULL AND p_previous_device_id <> _id THEN
    DELETE FROM public.push_devices AS d
     WHERE d.id = p_previous_device_id AND d.user_id = _caller;
  END IF;

  -- At most 10 devices per account: the least recently registered go.
  DELETE FROM public.push_devices AS d
   WHERE d.user_id = _caller
     AND d.id IN (
       SELECT x.id FROM public.push_devices AS x
        WHERE x.user_id = _caller
        ORDER BY x.updated_at DESC, x.id
        OFFSET 10);

  RETURN _id;
END;
$function$;

COMMENT ON FUNCTION public.register_push_device(text, text, text, text, integer, uuid) IS
  'Push: adds or refreshes the caller''s phone (apns / fcm / gateway handle) and returns its id. A token registered by another account moves to the caller. At most 10 devices per account.';

CREATE OR REPLACE FUNCTION public.unregister_push_device(p_device_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.push_devices AS d
   WHERE d.id = p_device_id AND d.user_id = _caller;
  RETURN FOUND;
END;
$function$;

COMMENT ON FUNCTION public.unregister_push_device(uuid) IS
  'Push: removes one of the caller''s phones (sign-out, push turned off). Pending deliveries to it go with it.';

CREATE OR REPLACE FUNCTION public.get_push_preferences()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _row public.push_preferences%ROWTYPE;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO _row FROM public.push_preferences AS p WHERE p.user_id = _caller;
  IF NOT FOUND THEN
    _row.user_id := _caller;
    _row.comments := true;
    _row.likes := true;
    _row.new_followers := true;
    _row.follow_requests := true;
    _row.follow_accepted := true;
  END IF;
  RETURN to_jsonb(_row) - 'user_id' - 'updated_at';
END;
$function$;

COMMENT ON FUNCTION public.get_push_preferences() IS
  'Push: the caller''s per-kind switches ({comments, likes, new_followers, follow_requests, follow_accepted}); all true when never set.';

-- p_preferences: any subset of the keys get_push_preferences returns, each a
-- boolean. Other keys are ignored, so an older app never clears a newer kind.
CREATE OR REPLACE FUNCTION public.set_push_preferences(p_preferences jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _key text;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_preferences) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'p_preferences must be an object' USING ERRCODE = '22023';
  END IF;
  FOREACH _key IN ARRAY ARRAY['comments', 'likes', 'new_followers', 'follow_requests', 'follow_accepted'] LOOP
    IF p_preferences ? _key AND jsonb_typeof(p_preferences -> _key) IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION '% must be true or false', _key USING ERRCODE = '22023';
    END IF;
  END LOOP;

  INSERT INTO public.push_preferences AS p (user_id) VALUES (_caller)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.push_preferences AS p
     SET comments = COALESCE((p_preferences ->> 'comments')::boolean, p.comments),
         likes = COALESCE((p_preferences ->> 'likes')::boolean, p.likes),
         new_followers = COALESCE((p_preferences ->> 'new_followers')::boolean, p.new_followers),
         follow_requests = COALESCE((p_preferences ->> 'follow_requests')::boolean, p.follow_requests),
         follow_accepted = COALESCE((p_preferences ->> 'follow_accepted')::boolean, p.follow_accepted),
         updated_at = now()
   WHERE p.user_id = _caller;

  RETURN public.get_push_preferences();
END;
$function$;

COMMENT ON FUNCTION public.set_push_preferences(jsonb) IS
  'Push: updates the caller''s per-kind switches from any subset of known boolean keys and returns all of them.';

REVOKE ALL ON FUNCTION public.register_push_device(text, text, text, text, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.unregister_push_device(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_push_preferences()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_push_preferences(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_push_device(text, text, text, text, integer, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_push_device(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_push_preferences() TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_push_preferences(jsonb) TO authenticated;

-- ---------------------------------------------------------------------------
-- Sender RPCs (service_role, Vault secret)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.push_sender_authorized(p_token text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.push_secret_matches(p_token);
$function$;

COMMENT ON FUNCTION public.push_sender_authorized(text) IS
  'Push sender: true when p_token matches the Vault secret push_sender_secret. service_role EXECUTE (Edge Function push-sender) only.';

-- Claims up to p_limit due deliveries (pending and due, or sending with an
-- expired lock) and returns what the sender needs for each:
--   [{"id", "attempt", "provider", "platform", "token", "environment",
--     "p256dh", "auth", "type", "reference_id", "actor_id", "message",
--     "notification_id"}]
-- Rows whose kind was turned off, or whose actor was blocked or suspended
-- since they were queued, become 'suppressed' and are not returned.
CREATE OR REPLACE FUNCTION public.push_claim(p_token text, p_limit integer DEFAULT 100)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  _claimed bigint[];
  _result jsonb;
BEGIN
  IF NOT private.push_secret_matches(p_token) THEN
    RAISE EXCEPTION 'push sender not authorized' USING ERRCODE = '42501';
  END IF;

  WITH due AS (
    SELECT d.id
      FROM private.push_deliveries AS d
     WHERE (d.status = 'pending' AND d.next_attempt_at <= now())
        OR (d.status = 'sending' AND d.locked_until < now())
     ORDER BY d.next_attempt_at, d.id
     LIMIT _limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE private.push_deliveries AS d
       SET status = 'sending',
           locked_until = now() + interval '2 minutes',
           attempts = d.attempts + 1,
           updated_at = now()
      FROM due
     WHERE d.id = due.id
    RETURNING d.id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::bigint[]) INTO _claimed FROM claimed;

  IF cardinality(_claimed) = 0 THEN
    RETURN '[]'::jsonb;
  END IF;

  UPDATE private.push_deliveries AS d
     SET status = CASE WHEN dev.disabled_at IS NOT NULL THEN 'gone' ELSE 'suppressed' END,
         locked_until = NULL,
         updated_at = now()
    FROM public.notifications AS n, public.push_devices AS dev
   WHERE d.id = ANY (_claimed)
     AND n.id = d.notification_id
     AND dev.id = d.device_id
     AND (dev.disabled_at IS NOT NULL
          OR NOT private.push_allowed(n.user_id, n.actor_id, n.type));

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', d.id,
           'attempt', d.attempts,
           'provider', dev.provider,
           'platform', dev.platform,
           'token', dev.token,
           'environment', dev.environment,
           'device_id', dev.id,
           'notification_id', n.id,
           'type', n.type,
           'reference_id', n.reference_id,
           'actor_id', n.actor_id,
           'message', left(n.message, 240)
         ) ORDER BY d.id), '[]'::jsonb)
    INTO _result
    FROM private.push_deliveries AS d
    JOIN public.push_devices AS dev ON dev.id = d.device_id
    JOIN public.notifications AS n ON n.id = d.notification_id
   WHERE d.id = ANY (_claimed) AND d.status = 'sending';

  RETURN _result;
END;
$function$;

COMMENT ON FUNCTION public.push_claim(text, integer) IS
  'Push sender: claims up to p_limit (max 500) due deliveries for two minutes and returns their device and notification. service_role EXECUTE (Edge Function push-sender) only.';

-- p_results: [{"id": bigint, "outcome": "sent" | "retry" | "failed" | "gone"
--              | "skipped_unconfigured", "error": text|null,
--              "retry_after_seconds": int|null}, ...] (at most 500).
-- Only rows still 'sending' change. retry backs off 30 s, 60 s, 120 s ...
-- (capped at 1 h, or the push service's Retry-After up to 1 h) and becomes
-- 'failed' after the fifth attempt. gone disables the device and closes its
-- other waiting rows; 10 failures in a row disable it too.
CREATE OR REPLACE FUNCTION public.push_report(p_token text, p_results jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _item jsonb;
  _id bigint;
  _outcome text;
  _error text;
  _retry_after integer;
  _row private.push_deliveries%ROWTYPE;
  _updated integer := 0;
  _disabled integer := 0;
BEGIN
  IF NOT private.push_secret_matches(p_token) THEN
    RAISE EXCEPTION 'push sender not authorized' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_results) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_results) > 500 THEN
    RAISE EXCEPTION 'p_results must be an array of at most 500 items'
      USING ERRCODE = '22023';
  END IF;

  FOR _item IN SELECT value FROM jsonb_array_elements(p_results) LOOP
    IF jsonb_typeof(_item -> 'id') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'invalid push result' USING ERRCODE = '22023';
    END IF;
    _id := (_item ->> 'id')::bigint;
    _outcome := _item ->> 'outcome';
    IF _outcome IS NULL OR _outcome NOT IN ('sent', 'retry', 'failed', 'gone', 'skipped_unconfigured') THEN
      RAISE EXCEPTION 'invalid push outcome' USING ERRCODE = '22023';
    END IF;
    _error := left(_item ->> 'error', 200);
    _retry_after := CASE WHEN jsonb_typeof(_item -> 'retry_after_seconds') = 'number'
                         THEN LEAST(GREATEST((_item ->> 'retry_after_seconds')::numeric, 1), 3600)::integer END;

    SELECT * INTO _row FROM private.push_deliveries AS d
     WHERE d.id = _id AND d.status = 'sending'
     FOR UPDATE;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    _updated := _updated + 1;

    IF _outcome = 'sent' THEN
      UPDATE private.push_deliveries
         SET status = 'sent', locked_until = NULL, last_error = NULL, updated_at = now()
       WHERE id = _id;
      UPDATE public.push_devices
         SET last_success_at = now(), failure_count = 0
       WHERE id = _row.device_id;
    ELSIF _outcome = 'retry' THEN
      IF _row.attempts >= 5 THEN
        UPDATE private.push_deliveries
           SET status = 'failed', locked_until = NULL, last_error = _error, updated_at = now()
         WHERE id = _id;
      ELSE
        UPDATE private.push_deliveries
           SET status = 'pending',
               locked_until = NULL,
               last_error = _error,
               next_attempt_at = now() + make_interval(secs => COALESCE(
                 _retry_after,
                 LEAST(3600, 30 * power(2, GREATEST(_row.attempts - 1, 0)))::integer)),
               updated_at = now()
         WHERE id = _id;
      END IF;
    ELSIF _outcome = 'skipped_unconfigured' THEN
      UPDATE private.push_deliveries
         SET status = 'skipped_unconfigured', locked_until = NULL, last_error = _error, updated_at = now()
       WHERE id = _id;
    ELSIF _outcome = 'gone' THEN
      UPDATE private.push_deliveries
         SET status = 'gone', locked_until = NULL, last_error = _error, updated_at = now()
       WHERE id = _id;
      UPDATE public.push_devices
         SET disabled_at = now(), disabled_reason = 'token_rejected'
       WHERE id = _row.device_id AND disabled_at IS NULL;
      IF FOUND THEN _disabled := _disabled + 1; END IF;
      UPDATE private.push_deliveries
         SET status = 'gone', locked_until = NULL, updated_at = now()
       WHERE device_id = _row.device_id AND status = 'pending';
    ELSE -- failed
      UPDATE private.push_deliveries
         SET status = 'failed', locked_until = NULL, last_error = _error, updated_at = now()
       WHERE id = _id;
      UPDATE public.push_devices
         SET failure_count = failure_count + 1,
             disabled_at = CASE WHEN failure_count + 1 >= 10 THEN now() ELSE disabled_at END,
             disabled_reason = CASE WHEN failure_count + 1 >= 10 THEN 'repeated_failures' ELSE disabled_reason END
       WHERE id = _row.device_id AND disabled_at IS NULL;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('updated', _updated, 'devices_disabled', _disabled);
END;
$function$;

COMMENT ON FUNCTION public.push_report(text, jsonb) IS
  'Push sender: records the outcome of claimed deliveries (sent, retry, failed, gone, skipped_unconfigured). service_role EXECUTE (Edge Function push-sender) only.';

REVOKE ALL ON FUNCTION public.push_sender_authorized(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.push_claim(text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.push_report(text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.push_sender_authorized(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.push_claim(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.push_report(text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- Sweep and retention (pg_cron, every minute)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.push_sweep()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _configured boolean;
  _expired integer;
  _skipped integer := 0;
  _deleted integer;
  _devices integer;
  _woke boolean := false;
BEGIN
  -- A social push older than an hour is no longer worth a buzz.
  UPDATE private.push_deliveries
     SET status = 'expired', locked_until = NULL, updated_at = now()
   WHERE status IN ('pending', 'sending')
     AND created_at < now() - interval '1 hour';
  GET DIAGNOSTICS _expired = ROW_COUNT;

  UPDATE private.push_deliveries AS d
     SET status = 'gone', locked_until = NULL, updated_at = now()
    FROM public.push_devices AS dev
   WHERE dev.id = d.device_id AND dev.disabled_at IS NOT NULL
     AND d.status = 'pending';

  SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'push_sender_url'
                   AND NULLIF(btrim(COALESCE(decrypted_secret, '')), '') IS NOT NULL)
     AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'push_sender_secret'
                   AND NULLIF(btrim(COALESCE(decrypted_secret, '')), '') IS NOT NULL)
    INTO _configured;

  IF NOT _configured THEN
    -- Nothing can deliver them: close them now so they do not pile up.
    UPDATE private.push_deliveries
       SET status = 'skipped_unconfigured', locked_until = NULL,
           last_error = 'push sender not configured', updated_at = now()
     WHERE status IN ('pending', 'sending');
    GET DIAGNOSTICS _skipped = ROW_COUNT;
  ELSIF EXISTS (
    SELECT 1 FROM private.push_deliveries AS d
     WHERE (d.status = 'pending' AND d.next_attempt_at <= now())
        OR (d.status = 'sending' AND d.locked_until < now())) THEN
    _woke := private.push_wake(true);
  END IF;

  DELETE FROM private.push_deliveries
   WHERE status NOT IN ('pending', 'sending')
     AND updated_at < now() - interval '7 days';
  GET DIAGNOSTICS _deleted = ROW_COUNT;

  DELETE FROM public.push_devices
   WHERE (disabled_at IS NOT NULL AND disabled_at < now() - interval '90 days')
      OR updated_at < now() - interval '400 days';
  GET DIAGNOSTICS _devices = ROW_COUNT;

  RETURN jsonb_build_object('expired', _expired, 'skipped_unconfigured', _skipped,
    'deleted', _deleted, 'devices_deleted', _devices, 'woke', _woke);
END;
$function$;

COMMENT ON FUNCTION private.push_sweep() IS
  'pg_cron saker-push-sweep: expires deliveries older than 1 h, closes them when the sender is not configured, wakes push-sender for due rows, deletes finished rows after 7 days and disabled devices after 90 days.';

REVOKE ALL ON FUNCTION private.push_sweep() FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('saker-push-sweep', '* * * * *',
  $job$SELECT private.push_sweep()$job$);

NOTIFY pgrst, 'reload schema';
COMMIT;
