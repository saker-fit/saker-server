-- Clubs across Saker servers ("club federation"), version 1.
-- Forward only. Needs 20261208100000_follow_federation.sql and 20261212140000_clubs.sql.
--
-- A club still lives on one server (its home server), and that server stays in charge of it: its
-- owner and moderators, its rules, limits, bans and blocks. People on other Saker servers can now
-- join it. It works like following across servers, with Alice on server A joining a club on B:
--   1. Alice's app calls federation_club_join(server, club id, ...) on A. A makes a secret token
--      for this one membership.
--   2. A's server tells B: "alice at A wants to join club X", with the token.
--   3. B does not trust that yet. B calls A back at A's own address and asks "do you really have
--      this membership with this token?". Only the real A can say yes.
--   4. B then uses the stand-in account for alice@A (the same one following uses, created when
--      missing) and joins the club through the normal join_club rules: a public club lets her in,
--      a private club needs its invite code and an owner or moderator to approve her.
--   5. When Alice opens the club, A's Saker API asks B for it with the token, and B answers with
--      exactly what that stand-in member may see and do (the normal club functions run as the
--      stand-in). Nothing is copied into A's database except a short summary for her club list.
--   6. When Alice lets her activity count, A sends B only her month's totals (distance per sport,
--      active minutes, lifting sessions, food log days). B refuses impossible numbers and shows
--      them with her server's name.
-- No server can write into another server's tables: B only acts through its own club functions,
-- as the stand-in, and A only keeps its own memberships.
--
-- Who decides what
--   * Each club's owner chooses who may join from other servers (clubs.reach):
--       'all'   all Saker servers (the default),
--       'cloud' this server and Saker Cloud (saker.fit) only,
--       'local' this server only.
--     On Saker Cloud itself 'cloud' and 'local' both mean saker.fit only. Narrowing the reach
--     removes the members it no longer allows.
--   * clubs.count_remote: whether totals sent by other servers count in the club's leaderboards
--     and goal (on by default). The member always sees their own number.
--   * Each server's operator: saker_fed.settings 'clubs_enabled' (on by default) turns clubs across
--     servers off without turning following off; 'enabled' (following across servers) turns both
--     off; saker_fed.blocked_origins refuses a server for both.
--   * Members from other servers can never own or moderate a club, create clubs here, or be
--     invited by username. When an owner's account goes, only a member on the club's own server
--     can take the club over; with none left, the club is deleted as before.
--
-- Who may call what
--   * public.federation_club_*  the app, for signed-in people (the joining side).
--   * public.set_club_federation  the app, for a club's owner (the home side).
--   * saker_fed.api_club_*       only the Saker API's database role (saker_semantic). Other
--     servers reach them through the Saker API, never directly.

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ===========================================================================
-- Club settings
-- ===========================================================================
ALTER TABLE public.clubs
  ADD COLUMN IF NOT EXISTS reach text NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS count_remote boolean NOT NULL DEFAULT true;
ALTER TABLE public.clubs DROP CONSTRAINT IF EXISTS clubs_reach_check;
ALTER TABLE public.clubs ADD CONSTRAINT clubs_reach_check CHECK (reach IN ('all', 'cloud', 'local'));
COMMENT ON COLUMN public.clubs.reach IS
  'Who may join from other Saker servers: all (default), cloud (this server and Saker Cloud only) '
  'or local (this server only). Set by the owner through set_club_federation.';
COMMENT ON COLUMN public.clubs.count_remote IS
  'Whether monthly totals sent by other Saker servers count in this club''s leaderboards and goal.';

-- The remote person's display name, as their own server last sent it.
ALTER TABLE saker_fed.remote_people ADD COLUMN IF NOT EXISTS display_name text;
ALTER TABLE saker_fed.remote_people DROP CONSTRAINT IF EXISTS remote_people_display_name_check;
ALTER TABLE saker_fed.remote_people ADD CONSTRAINT remote_people_display_name_check
  CHECK (display_name IS NULL OR char_length(display_name) <= 80);

INSERT INTO saker_fed.settings (key, value) VALUES ('clubs_enabled', 'true')
ON CONFLICT (key) DO NOTHING;

-- ===========================================================================
-- Tables on the joining side (server A)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS saker_fed.club_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  origin text NOT NULL CHECK (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  remote_club_id uuid NOT NULL,
  token text NOT NULL UNIQUE CHECK (token ~ '^[0-9a-f]{64}$'),
  invite_code text CHECK (invite_code IS NULL OR invite_code ~ '^[0-9A-F]{12}$'),
  -- The member's consent for their totals to go to the club's server. The club's server is the
  -- source of truth; this copy follows its answers.
  share_activity boolean NOT NULL DEFAULT false,
  -- requesting: not yet delivered to the club's server
  -- waiting:    delivered; not confirmed yet, or a private club has not approved yet
  -- member:     a member of the club
  -- ended:      removed, refused, banned, or the club is gone or no longer open to this server
  -- leaving:    this person left; the club's server is told, then the row is deleted
  status text NOT NULL DEFAULT 'requesting'
    CHECK (status IN ('requesting', 'waiting', 'member', 'ended', 'leaving')),
  end_reason text CHECK (end_reason IS NULL OR end_reason ~ '^[a-z_]{1,48}$'),
  -- A cleaned summary of the club (name, description, member count, ...), for the club list.
  club jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(club) = 'object' AND octet_length(club::text) <= 8192),
  -- The device's month, as the app last sent it, so totals can be refreshed in the background.
  period_start date,
  day_starts timestamptz[],
  attempts integer NOT NULL DEFAULT 0,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  UNIQUE (user_id, origin, remote_club_id)
);
CREATE INDEX IF NOT EXISTS club_memberships_due ON saker_fed.club_memberships (checked_at NULLS FIRST);
ALTER TABLE saker_fed.club_memberships ENABLE ROW LEVEL SECURITY;

-- Memberships that ended here without the usual leave (the account was deleted), so the club's
-- server can still be told.
CREATE TABLE IF NOT EXISTS saker_fed.club_departures (
  token text PRIMARY KEY,
  origin text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE saker_fed.club_departures ENABLE ROW LEVEL SECURITY;

-- ===========================================================================
-- Tables on the club's side (server B)
-- ===========================================================================

-- Join requests from other servers that have not been confirmed yet.
CREATE TABLE IF NOT EXISTS saker_fed.club_join_requests (
  token text PRIMARY KEY CHECK (token ~ '^[0-9a-f]{64}$'),
  origin text NOT NULL CHECK (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text NOT NULL CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  remote_user_id uuid NOT NULL,
  display_name text CHECK (display_name IS NULL OR char_length(display_name) <= 80),
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  invite_code text CHECK (invite_code IS NULL OR invite_code ~ '^[0-9A-F]{12}$'),
  share_activity boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (origin, remote_user_id, club_id)
);
CREATE INDEX IF NOT EXISTS club_join_requests_club ON saker_fed.club_join_requests (club_id);
ALTER TABLE saker_fed.club_join_requests ENABLE ROW LEVEL SECURITY;

-- Confirmed memberships from other servers: which token speaks for which stand-in in which club.
CREATE TABLE IF NOT EXISTS saker_fed.club_members (
  token text PRIMARY KEY CHECK (token ~ '^[0-9a-f]{64}$'),
  origin text NOT NULL CHECK (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  shadow_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (club_id, shadow_user_id)
);
CREATE INDEX IF NOT EXISTS club_members_shadow ON saker_fed.club_members (shadow_user_id);
ALTER TABLE saker_fed.club_members ENABLE ROW LEVEL SECURITY;

-- Why a confirmed request could not join (banned, full, not found), for one day, so the joining
-- server can tell its member.
CREATE TABLE IF NOT EXISTS saker_fed.club_refusals (
  token text PRIMARY KEY,
  reason text NOT NULL CHECK (reason ~ '^[a-z_]{1,48}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE saker_fed.club_refusals ENABLE ROW LEVEL SECURITY;

-- Monthly totals sent by a member's own server. One row per stand-in, month and metric; shared
-- by every club here the person is in, like private.club_progress_cache.
CREATE TABLE IF NOT EXISTS saker_fed.remote_progress (
  shadow_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  period_start date NOT NULL CHECK (period_start = date_trunc('month', period_start)::date),
  metric text NOT NULL CHECK (metric IN ('distance', 'active_minutes', 'lifting_sessions', 'food_log_days')),
  sport text NOT NULL DEFAULT '' CHECK (sport IN ('', 'run', 'ride', 'walk', 'swim')),
  progress numeric NOT NULL CHECK (progress >= 0),
  reported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shadow_user_id, period_start, metric, sport)
);
ALTER TABLE saker_fed.remote_progress ENABLE ROW LEVEL SECURITY;

-- ===========================================================================
-- Helpers
-- ===========================================================================

-- Saker Cloud's address, for the 'cloud' reach.
CREATE OR REPLACE FUNCTION saker_fed.cloud_origin() RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce((SELECT value FROM saker_fed.settings WHERE key = 'cloud_origin'), 'https://saker.fit')
$$;

-- False when the operator turned clubs across servers (or all federation) off, or refuses this
-- server.
CREATE OR REPLACE FUNCTION saker_fed.clubs_open_to(p_origin text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT saker_fed.open_to(p_origin)
     AND coalesce((SELECT value FROM saker_fed.settings WHERE key = 'clubs_enabled'), 'true') = 'true'
$$;

-- Whether a club with this reach accepts members from that server.
CREATE OR REPLACE FUNCTION saker_fed.reach_allows(p_reach text, p_origin text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_origin IS NOT NULL AND (
    p_reach = 'all'
    OR (p_reach = 'cloud' AND p_origin = saker_fed.cloud_origin() AND saker_fed.here() IS DISTINCT FROM saker_fed.cloud_origin()))
$$;

-- Whether a stand-in may be in this club: always false for a server the club or this server's
-- operator no longer accepts. Local people are not stand-ins and are not asked about.
CREATE OR REPLACE FUNCTION private.club_remote_allowed(p_club uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM saker_fed.remote_people AS rp
      JOIN public.clubs AS c ON c.id = p_club
     WHERE rp.shadow_user_id = p_user
       AND saker_fed.clubs_open_to(rp.origin)
       AND saker_fed.reach_allows(c.reach, rp.origin));
$function$;
REVOKE ALL ON FUNCTION private.club_remote_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- A club's text, as a club name or body from another server is cleaned.
CREATE OR REPLACE FUNCTION saker_fed.clean_text(p_value jsonb, p_max integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'string'
              THEN left(regexp_replace(p_value #>> '{}', '[[:cntrl:]]', '', 'g'), p_max) END
$$;

-- Keeps only what this version understands of a club summary another server sent.
CREATE OR REPLACE FUNCTION saker_fed.clean_club(p_club jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', saker_fed.clean_text(p_club -> 'name', 48),
    'description', saker_fed.clean_text(p_club -> 'description', 500),
    'visibility', CASE WHEN p_club ->> 'visibility' IN ('public', 'private') THEN p_club ->> 'visibility' END,
    'member_count', CASE WHEN jsonb_typeof(p_club -> 'member_count') = 'number'
                         THEN least(greatest((p_club ->> 'member_count')::numeric, 0), 100000)::integer END,
    'status', CASE WHEN p_club ->> 'status' IN ('active', 'removed') THEN p_club ->> 'status' END,
    'my_role', CASE WHEN p_club ->> 'my_role' IN ('owner', 'moderator', 'member') THEN p_club ->> 'my_role' END,
    'pending', CASE WHEN p_club ->> 'pending' IN ('request', 'invite') THEN p_club ->> 'pending' END,
    'reach', CASE WHEN p_club ->> 'reach' IN ('all', 'cloud', 'local') THEN p_club ->> 'reach' END))
$$;

-- A person's monthly totals for every club metric, for the device month p_day_starts (already
-- checked by the caller). Units as monthly challenges: metres, minutes, sessions, days.
CREATE OR REPLACE FUNCTION saker_fed.member_totals(p_user uuid, p_period_start date, p_day_starts timestamptz[])
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'period_start', p_period_start,
    'values', jsonb_build_object(
      'distance:run', private.challenge_progress(p_user, 'distance', 'run', p_day_starts),
      'distance:ride', private.challenge_progress(p_user, 'distance', 'ride', p_day_starts),
      'distance:walk', private.challenge_progress(p_user, 'distance', 'walk', p_day_starts),
      'distance:swim', private.challenge_progress(p_user, 'distance', 'swim', p_day_starts),
      'active_minutes', private.challenge_progress(p_user, 'active_minutes', NULL, p_day_starts),
      'lifting_sessions', private.challenge_progress(p_user, 'lifting_sessions', NULL, p_day_starts),
      'food_log_days', private.challenge_progress(p_user, 'food_log_days', NULL, p_day_starts)))
$$;

-- The device month a membership last sent, when it is still the current month; else null.
CREATE OR REPLACE FUNCTION saker_fed.current_window(p_period_start date, p_day_starts timestamptz[])
RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF p_period_start IS NULL OR p_day_starts IS NULL THEN RETURN false; END IF;
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);
  RETURN true;
EXCEPTION WHEN others THEN
  RETURN false;
END
$$;

-- Stores the totals a member's own server sent. Anything malformed is ignored; a number no person
-- could reach in a month is refused (the stored figure stays as it was). Caps per month:
-- run or walk 2,000 km, ride 10,000 km, swim 500 km, 30,000 active minutes, 120 lifting
-- sessions, 31 food log days.
CREATE OR REPLACE FUNCTION saker_fed.store_progress(p_shadow uuid, p_progress jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_period date := saker_fed.safe_date(p_progress ->> 'period_start');
  v_key text;
  v_value jsonb;
  v_number numeric;
  v_metric text;
  v_sport text;
  v_cap numeric;
BEGIN
  IF p_shadow IS NULL OR jsonb_typeof(p_progress) <> 'object' OR v_period IS NULL
     OR v_period <> date_trunc('month', v_period)::date
     OR v_period < date_trunc('month', now() - interval '2 days')::date
     OR v_period > date_trunc('month', now() + interval '2 days')::date
     OR jsonb_typeof(p_progress -> 'values') <> 'object' THEN
    RETURN;
  END IF;
  FOR v_key, v_value IN SELECT e.key, e.value FROM jsonb_each(p_progress -> 'values') AS e LOOP
    CONTINUE WHEN jsonb_typeof(v_value) <> 'number';
    v_number := (v_value #>> '{}')::numeric;
    v_metric := split_part(v_key, ':', 1);
    v_sport := split_part(v_key, ':', 2);
    v_cap := CASE v_key
      WHEN 'distance:run' THEN 2000000 WHEN 'distance:walk' THEN 2000000
      WHEN 'distance:ride' THEN 10000000 WHEN 'distance:swim' THEN 500000
      WHEN 'active_minutes' THEN 30000 WHEN 'lifting_sessions' THEN 120 WHEN 'food_log_days' THEN 31 END;
    CONTINUE WHEN v_cap IS NULL OR v_number < 0 OR v_number > v_cap;
    INSERT INTO saker_fed.remote_progress AS p (shadow_user_id, period_start, metric, sport, progress, reported_at)
    VALUES (p_shadow, v_period, v_metric, v_sport, round(v_number, 2), now())
    ON CONFLICT (shadow_user_id, period_start, metric, sport)
    DO UPDATE SET progress = excluded.progress, reported_at = excluded.reported_at;
  END LOOP;
END
$$;

-- The stand-in account for someone on another server: the existing one, or a new one. The same
-- account is used for following and for clubs. Mirrors api_worker_verified.
CREATE OR REPLACE FUNCTION saker_fed.ensure_shadow(
  p_origin text, p_username text, p_remote_user_id uuid, p_display_name text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  shadow uuid;
  stale uuid;
  shadow_name text;
  label text := left(p_username || '@' || regexp_replace(p_origin, '^https?://', ''), 40);
  shown text := nullif(btrim(regexp_replace(coalesce(p_display_name, ''), '[[:cntrl:]]', '', 'g')), '');
BEGIN
  -- The same name now belongs to a different person on that server: the earlier person's
  -- stand-in, and everything it followed or joined, goes first.
  FOR stale IN
    SELECT rp.shadow_user_id FROM saker_fed.remote_people rp
     WHERE rp.origin = p_origin AND rp.username = p_username
       AND rp.remote_user_id IS DISTINCT FROM p_remote_user_id
  LOOP
    DELETE FROM auth.users u WHERE u.id = stale;
  END LOOP;

  SELECT rp.shadow_user_id INTO shadow
    FROM saker_fed.remote_people rp
   WHERE rp.origin = p_origin AND rp.remote_user_id = p_remote_user_id;

  IF shadow IS NULL THEN
    shadow := gen_random_uuid();
    shadow_name := 'fed_' || encode(extensions.gen_random_bytes(10), 'hex');
    -- No password, not an email sign-in, and banned from signing in at all.
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, is_sso_user, banned_until,
      email_confirmed_at, confirmation_token, recovery_token,
      email_change_token_new, email_change,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at
    ) VALUES (
      shadow, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      shadow_name || '@federated.invalid', true, '2999-01-01T00:00:00Z',
      now(), '', '', '', '',
      jsonb_build_object('provider', 'saker_federation', 'providers', jsonb_build_array('saker_federation')),
      jsonb_build_object('username', shadow_name, 'display_name', label),
      now(), now()
    );
    INSERT INTO saker_fed.remote_people (shadow_user_id, origin, username, remote_user_id, display_name)
    VALUES (shadow, p_origin, p_username, p_remote_user_id, left(shown, 80));
    UPDATE public.user_profiles up
       SET is_public = false,
           bio = 'From ' || regexp_replace(p_origin, '^https?://', '')
     WHERE up.id = shadow;
  ELSE
    UPDATE saker_fed.remote_people rp
       SET username = p_username,
           display_name = coalesce(left(shown, 80), rp.display_name)
     WHERE rp.shadow_user_id = shadow;
    UPDATE public.user_profiles up SET display_name = label WHERE up.id = shadow AND up.display_name IS DISTINCT FROM label;
    UPDATE public.profiles p SET display_name = label WHERE p.id = shadow AND p.display_name IS DISTINCT FROM label;
  END IF;
  RETURN shadow;
END
$$;

-- The SQLSTATE hint of a club function's refusal, as a stable key for the app.
CREATE OR REPLACE FUNCTION saker_fed.refusal(p_hint text, p_state text) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'ok', false,
    'reason', CASE WHEN p_hint ~ '^[a-z_]{1,48}$' THEN p_hint
                   WHEN p_state = '42501' THEN 'club_not_allowed'
                   WHEN p_state = 'P0002' THEN 'club_not_found'
                   WHEN p_state = '54000' THEN 'club_rate_limited'
                   ELSE 'club_refused' END)
$$;

-- When a membership disappears without a leave (its account was deleted), remember to tell the
-- club's server.
CREATE OR REPLACE FUNCTION saker_fed.note_club_departure() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF old.status IN ('waiting', 'member') THEN
    INSERT INTO saker_fed.club_departures (token, origin) VALUES (old.token, old.origin)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN old;
END
$$;
DROP TRIGGER IF EXISTS club_membership_departure ON saker_fed.club_memberships;
CREATE TRIGGER club_membership_departure
  BEFORE DELETE ON saker_fed.club_memberships
  FOR EACH ROW EXECUTE FUNCTION saker_fed.note_club_departure();

-- Housekeeping, run by the worker on every pass. As in 20261208100000_follow_federation.sql,
-- plus clubs: a stand-in that is in a club here is kept, and stale club rows go.
CREATE OR REPLACE FUNCTION saker_fed.cleanup() RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  -- Requests that were never confirmed.
  DELETE FROM saker_fed.follow_requests r
   WHERE r.attempts >= 6 OR r.created_at < now() - interval '1 hour';
  DELETE FROM saker_fed.club_join_requests r
   WHERE r.attempts >= 6 OR r.created_at < now() - interval '1 hour';
  -- Followers whose follow no longer exists here (removed, blocked, refused).
  DELETE FROM saker_fed.followers f
   WHERE NOT EXISTS (
     SELECT 1 FROM public.user_follows uf
      WHERE uf.follower_id = f.shadow_user_id AND uf.following_id = f.target_user_id);
  -- Club memberships that no longer exist here (removed, banned, declined, left).
  DELETE FROM saker_fed.club_members cm
   WHERE cm.created_at < now() - interval '1 hour'
     AND NOT EXISTS (SELECT 1 FROM public.club_members m
                      WHERE m.club_id = cm.club_id AND m.user_id = cm.shadow_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.club_join_requests r
                      WHERE r.club_id = cm.club_id AND r.user_id = cm.shadow_user_id);
  -- Stand-in accounts that follow nobody and are in no club any more.
  -- A few hundred at a time, so one pass never runs long.
  DELETE FROM auth.users u
   WHERE u.id IN (
     SELECT rp.shadow_user_id FROM saker_fed.remote_people rp
      WHERE rp.created_at < now() - interval '1 hour'
        AND NOT EXISTS (SELECT 1 FROM saker_fed.followers f WHERE f.shadow_user_id = rp.shadow_user_id)
        AND NOT EXISTS (SELECT 1 FROM saker_fed.club_members cm WHERE cm.shadow_user_id = rp.shadow_user_id)
        AND NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.user_id = rp.shadow_user_id)
      LIMIT 200);
  -- Likes and comments that could not be delivered.
  DELETE FROM saker_fed.reactions r WHERE NOT r.synced AND r.attempts >= 10;
  UPDATE saker_fed.comment_outbox o SET status = 'refused'
   WHERE o.status = 'pending' AND o.attempts >= 10;
  DELETE FROM saker_fed.comment_outbox o WHERE o.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.departures d
   WHERE d.attempts >= 10 OR d.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.club_departures d
   WHERE d.attempts >= 10 OR d.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.club_refusals r WHERE r.created_at < now() - interval '1 day';
  DELETE FROM saker_fed.remote_progress p WHERE p.period_start < (now() - interval '70 days')::date;
  DELETE FROM saker_fed.inbound_comments i WHERE i.created_at < now() - interval '30 days';
  DELETE FROM saker_fed.usage u WHERE u.hour < now() - interval '2 days';
  DELETE FROM saker_fed.accounts a
   WHERE a.updated_at < now() - interval '1 day'
     AND NOT EXISTS (SELECT 1 FROM saker_fed.following f WHERE f.account_id = a.id);
END
$$;

-- ===========================================================================
-- Club functions that change (re-created from 20261212140000_clubs.sql; changes marked)
-- ===========================================================================

-- CHANGED: someone from another server shows with their own username, their server and the
-- display name their server sent, never the stand-in's random name, and without a picture.
CREATE OR REPLACE FUNCTION private.club_person(p_user uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'user_id', p_user,
    'display_name', CASE WHEN rp.shadow_user_id IS NOT NULL
                         THEN coalesce(nullif(pg_catalog.btrim(rp.display_name), ''), rp.username)
                         ELSE coalesce(nullif(pg_catalog.btrim(p.display_name), ''), p.username, 'Athlete') END,
    'username', coalesce(rp.username, p.username),
    'avatar_url', CASE WHEN rp.shadow_user_id IS NULL THEN p.avatar_url END,
    'server', CASE WHEN rp.shadow_user_id IS NOT NULL
                   THEN pg_catalog.regexp_replace(rp.origin, '^https?://', '') END)
    FROM (SELECT p_user AS id) AS x
    LEFT JOIN public.user_profiles AS p ON p.id = x.id
    LEFT JOIN saker_fed.remote_people AS rp ON rp.shadow_user_id = x.id;
$function$;

-- CHANGED: also reach and count_remote.
CREATE OR REPLACE FUNCTION private.club_summary(p_club uuid, p_viewer uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'description', c.description,
    'visibility', c.visibility,
    'member_count', (SELECT count(*) FROM public.club_members AS m WHERE m.club_id = c.id),
    'created_at', c.created_at,
    'status', CASE WHEN c.moderation_hidden THEN 'removed' ELSE 'active' END,
    'my_role', private.club_role(c.id, p_viewer),
    'pending', (SELECT r.kind FROM public.club_join_requests AS r WHERE r.club_id = c.id AND r.user_id = p_viewer),
    'reach', c.reach,
    'count_remote', c.count_remote)
    FROM public.clubs AS c
   WHERE c.id = p_club;
$function$;

-- CHANGED: a stand-in's progress is the total its own server last sent for that month.
CREATE OR REPLACE FUNCTION private.club_member_progress(
  p_user_id uuid, p_metric text, p_sport text, p_day_starts timestamptz[], p_fresh boolean)
RETURNS numeric
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_from timestamptz := p_day_starts[1];
  v_to timestamptz := p_day_starts[pg_catalog.array_length(p_day_starts, 1)];
  v_value numeric;
BEGIN
  IF private.club_user_is_remote(p_user_id) THEN
    -- The middle of the month names it in every time zone.
    SELECT p.progress INTO v_value
      FROM saker_fed.remote_progress AS p
     WHERE p.shadow_user_id = p_user_id
       AND p.period_start = pg_catalog.date_trunc('month', p_day_starts[15] AT TIME ZONE 'UTC')::date
       AND p.metric = p_metric AND p.sport = coalesce(p_sport, '');
    RETURN coalesce(v_value, 0);
  END IF;
  IF NOT p_fresh THEN
    SELECT c.progress INTO v_value
      FROM private.club_progress_cache AS c
     WHERE c.user_id = p_user_id AND c.metric = p_metric AND c.sport = coalesce(p_sport, '')
       AND c.window_from = v_from AND c.window_to = v_to
       AND c.computed_at > pg_catalog.now() - interval '10 minutes';
    IF FOUND THEN
      RETURN v_value;
    END IF;
  END IF;
  v_value := private.challenge_progress(p_user_id, p_metric, p_sport, p_day_starts);
  INSERT INTO private.club_progress_cache AS c (user_id, metric, sport, window_from, window_to, progress, computed_at)
  VALUES (p_user_id, p_metric, coalesce(p_sport, ''), v_from, v_to, v_value, pg_catalog.now())
  ON CONFLICT (user_id, metric, sport, window_from, window_to)
  DO UPDATE SET progress = excluded.progress, computed_at = excluded.computed_at;
  DELETE FROM private.club_progress_cache AS c
   WHERE c.user_id = p_user_id AND c.computed_at < pg_catalog.now() - interval '40 days';
  RETURN v_value;
END;
$function$;
REVOKE ALL ON FUNCTION private.club_member_progress(uuid, text, text, timestamptz[], boolean) FROM PUBLIC, anon, authenticated;

-- CHANGED: only someone on this server can take the club over; with nobody here left, the club
-- is deleted.
CREATE OR REPLACE FUNCTION private.club_members_after_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_next uuid;
BEGIN
  IF OLD.role <> 'owner' OR NOT EXISTS (SELECT 1 FROM public.clubs AS c WHERE c.id = OLD.club_id) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members AS m WHERE m.club_id = OLD.club_id AND m.role = 'owner') THEN
    RETURN NULL;
  END IF;
  SELECT m.user_id INTO v_next
    FROM public.club_members AS m
   WHERE m.club_id = OLD.club_id
     AND NOT private.club_user_is_remote(m.user_id)
   ORDER BY private.saker_account_hidden_from_others(m.user_id), private.club_role_rank(m.role) DESC,
            m.joined_at, m.user_id
   LIMIT 1;
  IF v_next IS NULL THEN
    DELETE FROM public.clubs AS c WHERE c.id = OLD.club_id;
  ELSE
    UPDATE public.club_members AS m SET role = 'owner', updated_at = pg_catalog.now()
     WHERE m.club_id = OLD.club_id AND m.user_id = v_next;
    UPDATE public.content_reports AS cr SET target_owner_user_id = v_next
     WHERE cr.target_type = 'club' AND cr.target_id = OLD.club_id AND cr.target_owner_user_id = OLD.user_id;
    PERFORM private.club_log(OLD.club_id, NULL, 'owner_replaced', v_next, NULL, '{}'::jsonb);
  END IF;
  RETURN NULL;
END;
$function$;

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
      SELECT m.user_id, m.joined_at, m.hide_from_leaderboard
        FROM public.club_members AS m
       WHERE m.club_id = p_club_id
         AND m.share_activity
         AND (m.user_id = v_caller OR NOT private.saker_account_hidden_from_others(m.user_id))
         -- CHANGED: totals from other servers count only when the club allows it (a member
         -- always sees their own).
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
      SELECT d.id AS challenge_id, s.user_id, s.joined_at, sc.progress,
             (s.user_id = v_caller
              OR (NOT s.hide_from_leaderboard AND private.club_subject_visible(v_caller, s.user_id))) AS shown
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
                           THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id) END,
             'participants', (SELECT count(*) FROM rows_ AS r WHERE r.challenge_id = d.id),
             'completed', CASE WHEN d.kind = 'goal'
                               THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id) >= d.target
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

-- CHANGED: someone from another server may join when the club's reach allows their server.
CREATE OR REPLACE FUNCTION public.join_club(p_club_id uuid, p_invite_code text DEFAULT NULL, p_share_activity boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_club public.clubs%ROWTYPE;
  v_pending text;
  v_owner uuid;
  v_status text;
BEGIN
  SELECT * INTO v_club FROM public.clubs AS c WHERE c.id = p_club_id AND NOT c.moderation_hidden;
  v_owner := private.club_owner(p_club_id);
  IF v_club.id IS NULL OR v_owner IS NULL OR NOT private.club_subject_visible(v_caller, v_owner) THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  IF private.club_role(p_club_id, v_caller) IS NOT NULL THEN
    RAISE EXCEPTION 'Already a member.' USING ERRCODE = '55000', HINT = 'club_already_member';
  END IF;
  -- CHANGED: a stand-in joins only when this server and the club accept its server.
  IF private.club_user_is_remote(v_caller) AND NOT private.club_remote_allowed(p_club_id, v_caller) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Your social features are paused.' USING ERRCODE = '42501', HINT = 'club_suspended';
  END IF;
  SELECT r.kind INTO v_pending FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = v_caller;
  IF v_pending = 'invite' THEN
    PERFORM private.club_add_member(p_club_id, v_caller, 'member', p_share_activity);
    PERFORM private.club_log(p_club_id, v_caller, 'invite_accepted', v_caller, NULL, '{}'::jsonb);
    v_status := 'member';
  ELSIF EXISTS (SELECT 1 FROM public.club_bans AS b WHERE b.club_id = p_club_id AND b.user_id = v_caller) THEN
    RAISE EXCEPTION 'You can''t join this club.' USING ERRCODE = '42501', HINT = 'club_banned';
  ELSIF v_club.visibility = 'public' THEN
    PERFORM private.club_add_member(p_club_id, v_caller, 'member', p_share_activity);
    PERFORM private.club_log(p_club_id, v_caller, 'joined', v_caller, NULL, '{}'::jsonb);
    v_status := 'member';
  ELSIF v_pending = 'request' THEN
    UPDATE public.club_join_requests AS r SET share_activity = coalesce(p_share_activity, false)
     WHERE r.club_id = p_club_id AND r.user_id = v_caller;
    v_status := 'requested';
  ELSE
    IF v_club.invite_code IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(coalesce(p_invite_code, ''))) THEN
      RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
    END IF;
    IF (SELECT count(*) FROM public.club_join_requests AS r WHERE r.user_id = v_caller AND r.kind = 'request') >= 20 THEN
      RAISE EXCEPTION 'Too many open requests.' USING ERRCODE = '54000', HINT = 'club_request_limit';
    END IF;
    INSERT INTO public.club_join_requests (club_id, user_id, kind, share_activity)
    VALUES (p_club_id, v_caller, 'request', coalesce(p_share_activity, false));
    v_status := 'requested';
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'status', v_status, 'club', private.club_summary(p_club_id, v_caller));
END;
$function$;

-- CHANGED: a request from another server can be approved while the club's reach allows it.
CREATE OR REPLACE FUNCTION public.decide_club_request(p_club_id uuid, p_user_id uuid, p_approve boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_request public.club_join_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_request FROM public.club_join_requests AS r
   WHERE r.club_id = p_club_id AND r.user_id = p_user_id FOR UPDATE;
  IF v_request.user_id IS NULL OR NOT private.club_subject_visible(v_caller, p_user_id) THEN
    RAISE EXCEPTION 'Request not found.' USING ERRCODE = 'P0002', HINT = 'club_request_not_found';
  END IF;
  IF coalesce(p_approve, false) THEN
    IF v_request.kind <> 'request' THEN
      RAISE EXCEPTION 'Only a request can be approved.' USING ERRCODE = '55000', HINT = 'club_invalid';
    END IF;
    IF private.saker_account_hidden_from_others(p_user_id)
       OR (private.club_user_is_remote(p_user_id) AND NOT private.club_remote_allowed(p_club_id, p_user_id)) THEN
      RAISE EXCEPTION 'Request not found.' USING ERRCODE = 'P0002', HINT = 'club_request_not_found';
    END IF;
    PERFORM private.club_add_member(p_club_id, p_user_id, 'member', v_request.share_activity);
    PERFORM private.club_log(p_club_id, v_caller, 'request_approved', p_user_id, NULL, '{}'::jsonb);
  ELSE
    DELETE FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = p_user_id;
    PERFORM private.club_log(p_club_id, v_caller,
      CASE v_request.kind WHEN 'invite' THEN 'invite_withdrawn' ELSE 'request_declined' END,
      p_user_id, NULL, '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'user_id', p_user_id,
                            'approved', coalesce(p_approve, false));
END;
$function$;

-- CHANGED: someone from another server cannot be made a moderator.
CREATE OR REPLACE FUNCTION public.set_club_member_role(p_club_id uuid, p_user_id uuid, p_role text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner']);
  v_target_role text := private.club_role(p_club_id, p_user_id);
BEGIN
  IF coalesce(p_role, '') NOT IN ('moderator', 'member') THEN
    RAISE EXCEPTION 'Unknown role.' USING ERRCODE = '22023', HINT = 'club_invalid';
  END IF;
  IF v_target_role IS NULL OR NOT private.club_subject_visible(v_caller, p_user_id) THEN
    RAISE EXCEPTION 'Not a member.' USING ERRCODE = 'P0002', HINT = 'club_member_not_found';
  END IF;
  -- CHANGED: moderators are people on this server.
  IF p_role = 'moderator' AND private.club_user_is_remote(p_user_id) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_remote_member';
  END IF;
  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'Use transfer for the owner.' USING ERRCODE = '55000', HINT = 'club_invalid';
  END IF;
  UPDATE public.club_members AS m SET role = p_role, updated_at = pg_catalog.now()
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  PERFORM private.club_log(p_club_id, v_caller,
    CASE p_role WHEN 'moderator' THEN 'moderator_added' ELSE 'moderator_removed' END, p_user_id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'user_id', p_user_id, 'role', p_role);
END;
$function$;

-- CHANGED: a club cannot be handed to someone on another server.
CREATE OR REPLACE FUNCTION public.transfer_club_ownership(p_club_id uuid, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner']);
BEGIN
  IF p_user_id IS NULL OR p_user_id = v_caller OR private.club_role(p_club_id, p_user_id) IS NULL
     OR NOT private.club_subject_visible(v_caller, p_user_id) THEN
    RAISE EXCEPTION 'Not a member.' USING ERRCODE = 'P0002', HINT = 'club_member_not_found';
  END IF;
  -- CHANGED: owners are people on this server.
  IF private.club_user_is_remote(p_user_id) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_remote_member';
  END IF;
  IF (SELECT count(*) FROM public.club_members AS m WHERE m.user_id = p_user_id AND m.role = 'owner') >= 5 THEN
    RAISE EXCEPTION 'They own the most clubs allowed.' USING ERRCODE = '54000', HINT = 'club_owner_limit';
  END IF;
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  UPDATE public.club_members AS m SET role = 'moderator', updated_at = pg_catalog.now()
   WHERE m.club_id = p_club_id AND m.user_id = v_caller;
  UPDATE public.club_members AS m SET role = 'owner', muted_until = NULL, updated_at = pg_catalog.now()
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  PERFORM private.club_log(p_club_id, v_caller, 'ownership_transferred', p_user_id, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'owner', private.club_person(p_user_id));
END;
$function$;

-- ===========================================================================
-- For a club's owner (home side)
-- ===========================================================================

-- Owner only. Who may join from other servers (p_reach) and whether their totals count
-- (p_count_remote); null keeps the current value. Narrowing the reach removes the members and
-- requests from servers it no longer allows; their servers learn it on their next check.
CREATE OR REPLACE FUNCTION public.set_club_federation(
  p_club_id uuid, p_reach text DEFAULT NULL, p_count_remote boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner']);
  v_club public.clubs%ROWTYPE;
  v_reach text;
  v_removed integer := 0;
  v_shadows uuid[];
BEGIN
  IF p_reach IS NOT NULL AND p_reach NOT IN ('all', 'cloud', 'local') THEN
    RAISE EXCEPTION 'Unknown reach.' USING ERRCODE = '22023', HINT = 'club_invalid';
  END IF;
  SELECT * INTO v_club FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  v_reach := coalesce(p_reach, v_club.reach);
  UPDATE public.clubs AS c
     SET reach = v_reach,
         count_remote = coalesce(p_count_remote, c.count_remote),
         updated_at = pg_catalog.now()
   WHERE c.id = p_club_id;

  SELECT coalesce(array_agg(rp.shadow_user_id), '{}'::uuid[]) INTO v_shadows
    FROM saker_fed.remote_people AS rp
   WHERE NOT saker_fed.reach_allows(v_reach, rp.origin)
     AND (EXISTS (SELECT 1 FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = rp.shadow_user_id)
          OR EXISTS (SELECT 1 FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = rp.shadow_user_id));
  IF pg_catalog.cardinality(v_shadows) > 0 THEN
    DELETE FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = ANY (v_shadows);
    GET DIAGNOSTICS v_removed = ROW_COUNT;
    DELETE FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = ANY (v_shadows);
    INSERT INTO saker_fed.club_refusals (token, reason)
    SELECT cm.token, 'club_closed_to_server' FROM saker_fed.club_members AS cm
     WHERE cm.club_id = p_club_id AND cm.shadow_user_id = ANY (v_shadows)
    ON CONFLICT (token) DO UPDATE SET reason = excluded.reason, created_at = pg_catalog.now();
    DELETE FROM saker_fed.club_members AS cm WHERE cm.club_id = p_club_id AND cm.shadow_user_id = ANY (v_shadows);
  END IF;
  DELETE FROM saker_fed.club_join_requests AS r
   WHERE r.club_id = p_club_id AND NOT saker_fed.reach_allows(v_reach, r.origin);

  PERFORM private.club_log(p_club_id, v_caller, 'federation_changed', NULL, NULL,
    jsonb_build_object('reach', v_reach, 'count_remote', coalesce(p_count_remote, v_club.count_remote),
                       'removed', v_removed));
  RETURN jsonb_build_object('schema_version', 1, 'club', private.club_summary(p_club_id, v_caller),
                            'removed', v_removed);
END;
$function$;

-- ===========================================================================
-- For the app (signed-in people on this server, joining clubs elsewhere)
-- ===========================================================================

-- Joins (or asks to join) a club on another server. p_server is the server's address, with or
-- without https://; p_name is the club's name as the app saw it, shown until the first answer.
CREATE OR REPLACE FUNCTION public.federation_club_join(
  p_server text, p_club_id uuid, p_invite_code text DEFAULT NULL,
  p_share_activity boolean DEFAULT false, p_name text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_host text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_server, '')));
  v_origin text;
  v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_invite_code, ''))), '');
  v_row saker_fed.club_memberships;
BEGIN
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Your social features are paused.' USING ERRCODE = '42501', HINT = 'club_suspended';
  END IF;
  v_host := pg_catalog.regexp_replace(pg_catalog.regexp_replace(v_host, '^https?://', ''), '/+$', '');
  IF v_host !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?$' THEN
    RAISE EXCEPTION 'Write the server as its address, for example saker.fit.' USING ERRCODE = '22023', HINT = 'club_server_invalid';
  END IF;
  -- Other servers are reached over HTTPS; http exists only for two test servers on one machine.
  v_origin := CASE WHEN saker_fed.here() LIKE 'http://%' THEN 'http://' ELSE 'https://' END || v_host;
  IF p_club_id IS NULL OR NOT saker_fed.valid_origin(v_origin) THEN
    RAISE EXCEPTION 'Write the server as its address, for example saker.fit.' USING ERRCODE = '22023', HINT = 'club_server_invalid';
  END IF;
  IF v_origin = saker_fed.here() THEN
    RAISE EXCEPTION 'That club is on this server.' USING ERRCODE = '22023', HINT = 'club_server_is_here';
  END IF;
  IF NOT saker_fed.clubs_open_to(v_origin) THEN
    RAISE EXCEPTION 'This server does not join clubs on that server.' USING ERRCODE = '42501', HINT = 'club_server_closed';
  END IF;
  IF v_code IS NOT NULL AND v_code !~ '^[0-9A-F]{12}$' THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('club_fed_join:' || v_caller::text, 0));
  IF (SELECT count(*) FROM saker_fed.club_memberships AS m
       WHERE m.user_id = v_caller AND m.status <> 'leaving') >= 50 THEN
    RAISE EXCEPTION 'Club limit reached.' USING ERRCODE = '54000', HINT = 'club_membership_limit';
  END IF;

  INSERT INTO saker_fed.club_memberships AS m
    (user_id, origin, remote_club_id, token, invite_code, share_activity, club)
  VALUES (v_caller, v_origin, p_club_id, encode(extensions.gen_random_bytes(32), 'hex'), v_code,
          coalesce(p_share_activity, false),
          saker_fed.clean_club(jsonb_build_object('name', p_name)))
  ON CONFLICT (user_id, origin, remote_club_id) DO UPDATE
    -- Joining again after leaving or ending starts over with a new token.
    SET token = CASE WHEN m.status IN ('ended', 'leaving') THEN excluded.token ELSE m.token END,
        status = CASE WHEN m.status IN ('ended', 'leaving') THEN 'requesting' ELSE m.status END,
        attempts = CASE WHEN m.status IN ('ended', 'leaving') THEN 0 ELSE m.attempts END,
        checked_at = CASE WHEN m.status IN ('ended', 'leaving') THEN NULL ELSE m.checked_at END,
        end_reason = CASE WHEN m.status IN ('ended', 'leaving') THEN NULL ELSE m.end_reason END,
        invite_code = coalesce(excluded.invite_code, m.invite_code),
        share_activity = excluded.share_activity
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('schema_version', 1, 'membership_id', v_row.id, 'status', v_row.status);
END;
$function$;

-- Leaves a club on another server (or withdraws the request, or clears an ended membership).
CREATE OR REPLACE FUNCTION public.federation_club_leave(p_membership_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
BEGIN
  -- Never delivered, or already over: nothing to tell the other server.
  DELETE FROM saker_fed.club_memberships AS m
   WHERE m.id = p_membership_id AND m.user_id = v_caller AND m.status IN ('requesting', 'ended');
  UPDATE saker_fed.club_memberships AS m
     SET status = 'leaving', attempts = 0, checked_at = NULL
   WHERE m.id = p_membership_id AND m.user_id = v_caller;
  RETURN jsonb_build_object('schema_version', 1, 'membership_id', p_membership_id, 'left', true);
END;
$function$;

-- The caller's clubs on other servers, newest first.
CREATE OR REPLACE FUNCTION public.federation_clubs()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
BEGIN
  RETURN jsonb_build_object(
    'schema_version', 1,
    'clubs', (SELECT coalesce(jsonb_agg(m.club || jsonb_build_object(
                       'membership_id', m.id,
                       'remote_club_id', m.remote_club_id,
                       'server', pg_catalog.regexp_replace(m.origin, '^https?://', ''),
                       'federation_status', m.status,
                       'end_reason', m.end_reason,
                       'share_activity', m.share_activity)
                     ORDER BY m.created_at DESC), '[]'::jsonb)
                FROM saker_fed.club_memberships AS m
               WHERE m.user_id = v_caller AND m.status <> 'leaving'));
END;
$function$;

-- ===========================================================================
-- For the Saker API: the joining side (server A)
-- ===========================================================================

-- Asked of server A by server B: "is this membership really yours?"
CREATE OR REPLACE FUNCTION saker_fed.api_club_confirm(
  p_member text, p_member_id uuid, p_club_id uuid, p_club_origin text, p_token text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT saker_fed.clubs_open_to(p_club_origin) AND EXISTS (
    SELECT 1
      FROM saker_fed.club_memberships m
      JOIN public.user_profiles up ON up.id = m.user_id
     WHERE m.token = p_token
       AND m.status IN ('requesting', 'waiting', 'member')
       AND m.user_id = p_member_id
       AND up.username = p_member
       AND m.remote_club_id = p_club_id
       AND m.origin = p_club_origin)
$$;

-- Where one of this person's clubs on another server lives, for the API to forward a request.
CREATE OR REPLACE FUNCTION saker_fed.api_club_viewer_route(p_user uuid, p_membership_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('token', m.token, 'origin', m.origin, 'club_id', m.remote_club_id,
                            'status', m.status,
                            'server', regexp_replace(m.origin, '^https?://', ''))
    FROM saker_fed.club_memberships m
   WHERE m.id = p_membership_id AND m.user_id = p_user
     AND m.status IN ('waiting', 'member')
     AND saker_fed.clubs_open_to(m.origin)
$$;

-- Remembers the device's month for this membership and, when the person lets their activity
-- count, returns their totals for it to send along. Null otherwise.
CREATE OR REPLACE FUNCTION saker_fed.api_club_viewer_totals(
  p_user uuid, p_membership_id uuid, p_period_start date, p_day_starts timestamptz[])
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row saker_fed.club_memberships;
BEGIN
  SELECT * INTO v_row FROM saker_fed.club_memberships m
   WHERE m.id = p_membership_id AND m.user_id = p_user AND m.status = 'member';
  IF NOT FOUND OR NOT saker_fed.current_window(p_period_start, p_day_starts) THEN
    RETURN NULL;
  END IF;
  UPDATE saker_fed.club_memberships m
     SET period_start = p_period_start, day_starts = p_day_starts
   WHERE m.id = p_membership_id;
  IF NOT v_row.share_activity THEN
    RETURN NULL;
  END IF;
  RETURN saker_fed.member_totals(p_user, p_period_start, p_day_starts);
END
$$;

-- Notes what the club's server answered to a forwarded request: the summary and the member's own
-- consent, which the club's server keeps.
CREATE OR REPLACE FUNCTION saker_fed.api_club_viewer_after(p_user uuid, p_membership_id uuid, p_answer jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_share jsonb := coalesce(p_answer -> 'membership' -> 'share_activity', p_answer -> 'share_activity');
BEGIN
  IF jsonb_typeof(p_answer) <> 'object' THEN RETURN; END IF;
  UPDATE saker_fed.club_memberships m
     SET share_activity = CASE WHEN jsonb_typeof(v_share) = 'boolean' THEN (v_share #>> '{}')::boolean
                               ELSE m.share_activity END,
         club = CASE WHEN jsonb_typeof(p_answer -> 'club') = 'object'
                     THEN m.club || saker_fed.clean_club(p_answer -> 'club') ELSE m.club END
   WHERE m.id = p_membership_id AND m.user_id = p_user;
END
$$;

-- Work for the joining side: memberships to deliver, to check, or to end.
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_memberships(p_limit integer DEFAULT 50)
RETURNS TABLE (
  membership_id uuid, status text, token text, origin text, club_id uuid,
  member text, member_id uuid, display_name text, invite_code text, share_activity boolean,
  totals jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id
      FROM saker_fed.club_memberships m
     WHERE m.status IN ('requesting', 'waiting', 'member', 'leaving')
       AND (m.checked_at IS NULL
            OR m.checked_at < now() - make_interval(secs => least(3600, 30 * power(2, least(m.attempts, 7)))))
     ORDER BY m.checked_at NULLS FIRST
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  ), touched AS (
    UPDATE saker_fed.club_memberships m SET checked_at = now()
      FROM due WHERE m.id = due.id
    RETURNING m.*
  )
  SELECT t.id, t.status, t.token, t.origin, t.remote_club_id, up.username, t.user_id,
         left(up.display_name, 80), t.invite_code, t.share_activity,
         CASE WHEN t.status = 'member' AND t.share_activity
                   AND saker_fed.current_window(t.period_start, t.day_starts)
              THEN saker_fed.member_totals(t.user_id, t.period_start, t.day_starts) END
    FROM touched t
    JOIN public.user_profiles up ON up.id = t.user_id
   WHERE up.username IS NOT NULL;
END
$$;

-- Records what the club's server answered for one membership. p_outcome: delivered (the request
-- arrived), synced (p_answer is the club's answer) or failed (unreachable; tried again).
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

  IF p_outcome = 'failed' THEN
    UPDATE saker_fed.club_memberships m
       SET attempts = m.attempts + 1,
           last_error = left(coalesce(p_answer ->> 'error', 'unreachable'), 200)
     WHERE m.id = p_membership_id;
    -- A server that stays unreachable for a leave is given up on (its trigger is skipped).
    IF v_row.status = 'leaving' AND v_row.attempts + 1 >= 8 THEN
      UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
      DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
    END IF;
    -- So is a request that could never be delivered (about two days of tries).
    UPDATE saker_fed.club_memberships m SET status = 'ended', end_reason = 'club_server_unreachable'
     WHERE m.id = p_membership_id AND m.status = 'requesting' AND m.attempts >= 50;
    RETURN;
  END IF;

  IF v_row.status = 'leaving' THEN
    -- Told; nothing more to tell.
    UPDATE saker_fed.club_memberships m SET status = 'ended' WHERE m.id = p_membership_id;
    DELETE FROM saker_fed.club_memberships m WHERE m.id = p_membership_id;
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

-- Memberships whose account was deleted, still to be told to the club's server.
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_departures(p_limit integer DEFAULT 50)
RETURNS TABLE (token text, origin text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT d.token FROM saker_fed.club_departures d
     WHERE d.attempts < 10
     ORDER BY d.attempts, d.created_at
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE saker_fed.club_departures d SET attempts = d.attempts + 1
    FROM due WHERE d.token = due.token
  RETURNING d.token, d.origin;
END
$$;

CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_departure_result(p_token text, p_outcome text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM saker_fed.club_departures d WHERE d.token = p_token AND p_outcome = 'delivered'
$$;

-- ===========================================================================
-- For the Saker API: the club's side (server B). No sign-in; every call is checked another way.
-- ===========================================================================

-- A club as another server may see it before joining.
CREATE OR REPLACE FUNCTION saker_fed.public_club(p_club uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', c.id, 'name', c.name, 'description', c.description, 'visibility', c.visibility,
    'member_count', (SELECT count(*) FROM public.club_members m WHERE m.club_id = c.id),
    'created_at', c.created_at, 'reach', c.reach)
    FROM public.clubs c WHERE c.id = p_club
$$;

-- Whether another server's people may see and join this club at all.
CREATE OR REPLACE FUNCTION saker_fed.club_open_to(p_club uuid, p_origin text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT saker_fed.valid_origin(p_origin)
     AND p_origin IS DISTINCT FROM saker_fed.here()
     AND saker_fed.clubs_open_to(p_origin)
     AND EXISTS (
       SELECT 1 FROM public.clubs c
        WHERE c.id = p_club AND NOT c.moderation_hidden
          AND saker_fed.reach_allows(c.reach, p_origin)
          AND private.club_owner(c.id) IS NOT NULL
          AND NOT private.saker_account_hidden_from_others(private.club_owner(c.id)))
$$;

-- Public clubs here that people on p_origin may join, matching p_query (at least 2 characters,
-- or empty for the largest). The asking server names itself; that only filters the list, since
-- joining is checked by calling that server back.
CREATE OR REPLACE FUNCTION saker_fed.api_club_directory(p_origin text, p_query text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_query text := private.club_clean_text(p_query);
  v_pattern text;
BEGIN
  IF NOT saker_fed.valid_origin(p_origin) OR p_origin = saker_fed.here()
     OR NOT saker_fed.clubs_open_to(p_origin) OR char_length(v_query) = 1 THEN
    RETURN jsonb_build_object('clubs', '[]'::jsonb);
  END IF;
  v_pattern := '%' || replace(replace(replace(lower(v_query), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  RETURN jsonb_build_object('clubs', (
    SELECT coalesce(jsonb_agg(saker_fed.public_club(x.id) ORDER BY x.members DESC, x.created_at DESC, x.id), '[]'::jsonb)
      FROM (
        SELECT c.id, c.created_at,
               (SELECT count(*) FROM public.club_members m WHERE m.club_id = c.id) AS members
          FROM public.clubs c
         WHERE c.visibility = 'public'
           AND (v_query = '' OR c.name_key LIKE v_pattern OR lower(c.description) LIKE v_pattern)
           AND saker_fed.club_open_to(c.id, p_origin)
         ORDER BY members DESC, c.created_at DESC, c.id
         LIMIT 30
      ) x));
END
$$;

-- One club by its id (a public club) or by its invite code (any club), for a link or a code.
CREATE OR REPLACE FUNCTION saker_fed.api_club_lookup(p_origin text, p_club_id uuid, p_invite_code text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_code text := upper(btrim(coalesce(p_invite_code, '')));
  v_club uuid;
BEGIN
  IF v_code <> '' THEN
    SELECT c.id INTO v_club FROM public.clubs c WHERE v_code ~ '^[0-9A-F]{12}$' AND c.invite_code = v_code;
  ELSE
    SELECT c.id INTO v_club FROM public.clubs c WHERE c.id = p_club_id AND c.visibility = 'public';
  END IF;
  IF v_club IS NULL OR NOT saker_fed.club_open_to(v_club, p_origin) THEN
    RETURN jsonb_build_object('club', NULL);
  END IF;
  RETURN jsonb_build_object('club', saker_fed.public_club(v_club));
END
$$;

-- Another server says one of its people wants to join a club here. Nothing is trusted until this
-- server has called that server back. The answer is always the same.
CREATE OR REPLACE FUNCTION saker_fed.api_club_request_join(
  p_member text, p_member_id uuid, p_member_origin text, p_display_name text,
  p_club_id uuid, p_invite_code text, p_share_activity boolean, p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  answer CONSTANT jsonb := jsonb_build_object('ok', true);
  v_code text := nullif(upper(btrim(coalesce(p_invite_code, ''))), '');
BEGIN
  IF p_member IS NULL OR p_member !~ '^[a-z0-9_]{3,24}$'
     OR p_member_id IS NULL OR p_club_id IS NULL
     OR NOT saker_fed.valid_origin(p_member_origin)
     -- Both servers must use the same scheme (https outside test setups).
     OR split_part(p_member_origin, ':', 1) <> split_part(saker_fed.here(), ':', 1)
     OR p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$'
     OR (v_code IS NOT NULL AND v_code !~ '^[0-9A-F]{12}$')
     OR NOT saker_fed.club_open_to(p_club_id, p_member_origin) THEN
    RETURN answer;
  END IF;
  -- Limits on what one server, and all servers together, can queue or create.
  IF (SELECT count(*) FROM saker_fed.club_join_requests r WHERE r.origin = p_member_origin) >= 50
     OR (SELECT count(*) FROM saker_fed.club_join_requests r WHERE r.club_id = p_club_id) >= 50
     OR (SELECT count(*) FROM saker_fed.club_join_requests) >= 2000
     OR (SELECT count(*) FROM saker_fed.remote_people rp
          WHERE rp.origin = p_member_origin AND rp.created_at > now() - interval '1 day') >= 100
     OR (SELECT count(*) FROM saker_fed.remote_people rp
          WHERE rp.created_at > now() - interval '1 day') >= 2000 THEN
    RETURN answer;
  END IF;
  BEGIN
    INSERT INTO saker_fed.club_join_requests
      (token, origin, username, remote_user_id, display_name, club_id, invite_code, share_activity)
    VALUES (p_token, p_member_origin, p_member, p_member_id,
            left(nullif(btrim(regexp_replace(coalesce(p_display_name, ''), '[[:cntrl:]]', '', 'g')), ''), 80),
            p_club_id, v_code, coalesce(p_share_activity, false))
    -- A request already waiting keeps its own token.
    ON CONFLICT (origin, remote_user_id, club_id) DO NOTHING;
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
  RETURN answer;
END
$$;

-- Join requests that still need the call back.
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_unverified(p_limit integer DEFAULT 50)
RETURNS TABLE (token text, origin text, member text, member_id uuid, club_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT r.token FROM saker_fed.club_join_requests r
     WHERE r.attempts < 6
     ORDER BY r.attempts, r.created_at
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  )
  UPDATE saker_fed.club_join_requests r SET attempts = r.attempts + 1
    FROM due WHERE r.token = due.token
  RETURNING r.token, r.origin, r.username, r.remote_user_id, r.club_id;
END
$$;

-- The other server confirmed (or denied) a join request. On yes, the stand-in joins (or asks to
-- join) through the normal join_club rules.
CREATE OR REPLACE FUNCTION saker_fed.api_club_worker_verified(p_token text, p_confirmed boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  request saker_fed.club_join_requests;
  shadow uuid;
  v_hint text;
  v_state text;
BEGIN
  DELETE FROM saker_fed.club_join_requests r WHERE r.token = p_token RETURNING * INTO request;
  IF request.token IS NULL OR NOT coalesce(p_confirmed, false) THEN RETURN; END IF;
  IF NOT saker_fed.club_open_to(request.club_id, request.origin) THEN
    INSERT INTO saker_fed.club_refusals (token, reason) VALUES (request.token, 'club_closed_to_server')
    ON CONFLICT (token) DO NOTHING;
    RETURN;
  END IF;
  BEGIN
    shadow := saker_fed.ensure_shadow(request.origin, request.username, request.remote_user_id, request.display_name);
    PERFORM saker_fed.act_as(shadow);
    IF private.club_role(request.club_id, shadow) IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.club_join_requests r
                        WHERE r.club_id = request.club_id AND r.user_id = shadow AND r.kind = 'request') THEN
      PERFORM public.join_club(request.club_id, request.invite_code, request.share_activity);
    END IF;
    -- One token per person and club: a new one (joining again) replaces the old.
    DELETE FROM saker_fed.club_members cm WHERE cm.club_id = request.club_id AND cm.shadow_user_id = shadow;
    INSERT INTO saker_fed.club_members (token, origin, club_id, shadow_user_id)
    VALUES (request.token, request.origin, request.club_id, shadow);
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT, v_state = RETURNED_SQLSTATE;
    INSERT INTO saker_fed.club_refusals (token, reason)
    VALUES (request.token, saker_fed.refusal(v_hint, v_state) ->> 'reason')
    ON CONFLICT (token) DO NOTHING;
  END;
END
$$;

-- The confirmed membership behind a token, while this server and the club still accept its
-- server. A membership the club no longer accepts is removed here and then.
CREATE OR REPLACE FUNCTION saker_fed.club_member_for(p_token text) RETURNS saker_fed.club_members
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row saker_fed.club_members;
BEGIN
  SELECT * INTO v_row FROM saker_fed.club_members cm WHERE cm.token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT saker_fed.club_open_to(v_row.club_id, v_row.origin)
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_row.club_id AND NOT c.moderation_hidden) THEN
    DELETE FROM public.club_members m WHERE m.club_id = v_row.club_id AND m.user_id = v_row.shadow_user_id AND m.role <> 'owner';
    DELETE FROM public.club_join_requests r WHERE r.club_id = v_row.club_id AND r.user_id = v_row.shadow_user_id;
    DELETE FROM saker_fed.club_members cm WHERE cm.token = p_token;
    INSERT INTO saker_fed.club_refusals (token, reason) VALUES (p_token, 'club_closed_to_server')
    ON CONFLICT (token) DO UPDATE SET reason = excluded.reason, created_at = now();
    RETURN NULL;
  END IF;
  RETURN v_row;
END
$$;

-- The member's server checks the membership, sends the member's display name and (when they let
-- their activity count) their month's totals, and gets the club's summary back.
CREATE OR REPLACE FUNCTION saker_fed.api_club_sync(p_token text, p_display_name text, p_totals jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_member saker_fed.club_members;
  v_role text;
  v_pending text;
  v_share boolean;
  v_reason text;
BEGIN
  IF NOT saker_fed.open_to(NULL) THEN
    RETURN jsonb_build_object('status', 'ended', 'reason', 'club_server_closed');
  END IF;
  v_member := saker_fed.club_member_for(p_token);
  IF v_member.token IS NULL THEN
    IF EXISTS (SELECT 1 FROM saker_fed.club_join_requests r WHERE r.token = p_token) THEN
      RETURN jsonb_build_object('status', 'waiting');
    END IF;
    SELECT r.reason INTO v_reason FROM saker_fed.club_refusals r WHERE r.token = p_token;
    IF v_reason IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'ended', 'reason', v_reason);
    END IF;
    RETURN jsonb_build_object('status', 'unknown');
  END IF;

  v_role := private.club_role(v_member.club_id, v_member.shadow_user_id);
  SELECT r.kind INTO v_pending FROM public.club_join_requests r
   WHERE r.club_id = v_member.club_id AND r.user_id = v_member.shadow_user_id;
  IF v_role IS NULL AND v_pending IS NULL THEN
    -- Removed, banned, declined, or the club was deleted.
    DELETE FROM saker_fed.club_members cm WHERE cm.token = p_token;
    RETURN jsonb_build_object('status', 'ended', 'reason', 'club_removed');
  END IF;

  UPDATE saker_fed.remote_people rp
     SET display_name = left(nullif(btrim(regexp_replace(coalesce(p_display_name, ''), '[[:cntrl:]]', '', 'g')), ''), 80)
   WHERE rp.shadow_user_id = v_member.shadow_user_id AND p_display_name IS NOT NULL;

  IF v_role IS NOT NULL THEN
    SELECT m.share_activity INTO v_share FROM public.club_members m
     WHERE m.club_id = v_member.club_id AND m.user_id = v_member.shadow_user_id;
    IF v_share THEN
      PERFORM saker_fed.store_progress(v_member.shadow_user_id, p_totals);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_role IS NOT NULL THEN 'member' ELSE 'waiting' END,
    'share_activity', coalesce(v_share, false),
    'club', private.club_summary(v_member.club_id, v_member.shadow_user_id));
END
$$;

-- The member's server says they left (or withdrew their request, or their account is gone).
CREATE OR REPLACE FUNCTION saker_fed.api_club_leave(p_token text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_member saker_fed.club_members;
BEGIN
  DELETE FROM saker_fed.club_join_requests r WHERE r.token = p_token;
  DELETE FROM saker_fed.club_members cm WHERE cm.token = p_token RETURNING * INTO v_member;
  IF v_member.token IS NULL THEN RETURN; END IF;
  BEGIN
    PERFORM saker_fed.act_as(v_member.shadow_user_id);
    IF private.club_role(v_member.club_id, v_member.shadow_user_id) IS NOT NULL THEN
      PERFORM public.leave_club(v_member.club_id);
    ELSE
      PERFORM public.withdraw_club_request(v_member.club_id);
    END IF;
  EXCEPTION WHEN others THEN
    -- Never leaves a stand-in behind: remove it directly.
    DELETE FROM public.club_members m
     WHERE m.club_id = v_member.club_id AND m.user_id = v_member.shadow_user_id AND m.role <> 'owner';
    DELETE FROM public.club_join_requests r
     WHERE r.club_id = v_member.club_id AND r.user_id = v_member.shadow_user_id;
  END;
END
$$;

CREATE OR REPLACE FUNCTION saker_fed.safe_uuid(p_text text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN p_text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN p_text::uuid END
$$;

-- One request from a member on another server, run as their stand-in through the normal club
-- functions, so the club's rules decide what they may see and do. p_op names one of a fixed list;
-- p_args are its arguments; p_totals (with 'club') are the member's month totals, stored only
-- while they let their activity count. A refusal is {ok: false, reason: <the app's key>}.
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

-- ===========================================================================
-- Who may call what
-- ===========================================================================
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA saker_fed FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA saker_fed FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION
  public.federation_club_join(text, uuid, text, boolean, text),
  public.federation_club_leave(uuid),
  public.federation_clubs(),
  public.set_club_federation(uuid, text, boolean)
FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.federation_club_join(text, uuid, text, boolean, text),
  public.federation_club_leave(uuid),
  public.federation_clubs(),
  public.set_club_federation(uuid, text, boolean)
TO authenticated, service_role;
COMMENT ON FUNCTION public.set_club_federation(uuid, text, boolean) IS
  'Clubs across servers (20261213120000_club_federation.sql): owner only.';

GRANT USAGE ON SCHEMA saker_fed TO saker_semantic;
-- The following functions of 20261208100000 onwards keep their own grants.
GRANT EXECUTE ON FUNCTION
  saker_fed.api_club_confirm(text, uuid, uuid, text, text),
  saker_fed.api_club_viewer_route(uuid, uuid),
  saker_fed.api_club_viewer_totals(uuid, uuid, date, timestamptz[]),
  saker_fed.api_club_viewer_after(uuid, uuid, jsonb),
  saker_fed.api_club_worker_memberships(integer),
  saker_fed.api_club_worker_membership_result(uuid, text, jsonb),
  saker_fed.api_club_worker_departures(integer),
  saker_fed.api_club_worker_departure_result(text, text),
  saker_fed.api_club_directory(text, text),
  saker_fed.api_club_lookup(text, uuid, text),
  saker_fed.api_club_request_join(text, uuid, text, text, uuid, text, boolean, text),
  saker_fed.api_club_worker_unverified(integer),
  saker_fed.api_club_worker_verified(text, boolean),
  saker_fed.api_club_sync(text, text, jsonb),
  saker_fed.api_club_leave(text),
  saker_fed.api_club_call(text, text, jsonb, jsonb)
TO saker_semantic;

COMMIT;

NOTIFY pgrst, 'reload schema';
