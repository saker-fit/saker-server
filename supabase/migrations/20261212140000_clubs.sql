-- Forward only: clubs (Clubs, version 1), built on monthly challenges (20261212120000).
--
-- A club lives on one server and its members are that server's own users. Clubs do not federate:
-- a stand-in account for someone on another Saker server can never join, be invited or appear.
-- Clubs are free (no Saker Pro check anywhere).
--
-- Part 1. Moderation foundation (reports and platform moderation reach clubs)
--   * content_reports and moderation_action_log accept the target types 'club' (a club's name and
--     description) and 'club_post'. public._normalize_content_report_target_type and
--     public.submit_content_report accept them too, so club reports use the same table, rate limits,
--     duplicate handling, report e-mail trigger and /ops queue (list_content_reports,
--     get_content_report_detail) as posts, comments and profiles. A club report snapshots the
--     club's name, description and visibility; a club post report snapshots the post's text.
--     Only someone who can see the club (or the post) can report it.
--   * Platform admins (service role only, like hide_post): public.hide_club, restore_club,
--     hide_club_post and restore_club_post. Each needs a reviewer note, can resolve a matching
--     report, and appends to moderation_action_log. A hidden club disappears for everyone; its
--     members see it in their list as removed and can only leave (the owner can delete it).
--
-- Part 2. Clubs
--   public.clubs               name, description, public or private, invite code (private clubs).
--   public.club_members        role (one owner, moderators, members), consent to count activity,
--                              hide from leaderboards, mute.
--   public.club_join_requests  a request (from someone with the private club's invite code) or an
--                              invite (from the owner or a moderator to a username).
--   public.club_bans           people removed and banned by the owner or a moderator.
--   public.club_posts          text posts in the club feed.
--   public.club_challenges     club challenges (each member against the target) and the club goal
--                              (one shared total per month), with the metrics of monthly challenges.
--   public.club_audit_log      what the owner and moderators did, readable by them.
--   public.club_blocked_terms  reserved and blocked words for club names and descriptions.
-- Every table has RLS on and no client grants; the app goes through the SECURITY DEFINER
-- functions below, which check auth.uid(), public.saker_account_access_allowed() and the caller's
-- role in the club. Rows cascade with the club; member, request and post rows cascade with the
-- account. When an owner's account goes, the longest-standing moderator (else member) becomes
-- owner, and an empty club is deleted.
--
-- Who sees what
--   * Public club: anyone on the server can find it (club_directory) and join, unless the owner
--     and they have blocked each other, the owner is suspended or deleting, or they are banned.
--   * Private club: only members, people it invited, and people who asked to join (with the invite
--     code a member shared) see its name; club_preview shows name, description and member count to
--     someone holding the code. Joining needs an owner or moderator to approve the request, or an
--     invite that the person accepts.
--   * Feed, members, challenges, goal and leaderboards: members only.
--   * Blocks and suspensions, as in get_notifications: posts, members, requests and leaderboard rows
--     of someone the caller blocked, who blocked the caller, or who is suspended or deleting are
--     left out (the caller's own rows always show). The rows stay; unblocking shows them again.
--   * Activity: a member's activity counts toward the club's challenges and goal only while they
--     turn on "Count my activity in this club" (share_activity, off by default, asked when they
--     join). Club members then see a number for them (never their activities). This consent is per
--     club and separate from their activity audience, which keeps controlling who sees their
--     activities. A member can also hide from leaderboards (hide_from_leaderboard): they still see
--     their own row and still count toward the goal total.
--   * Progress uses private.challenge_progress and the device-local month rules of monthly
--     challenges (private.challenge_check_window: the app sends its local day starts; only the
--     current month can be read; private.challenge_period_is_current for creating).
--     Leaderboards rank by progress, then earlier membership, then user id.
--
-- Limits (SQL, raised as SQLSTATE 54000 with a HINT key the app maps to fixed copy)
--   name 3 to 48 characters after trimming and collapsing spaces, description up to 500, no
--   reserved or blocked words; club names are unique ignoring case; own at most 5 clubs; create at
--   most 3 clubs a day; be in at most 50 clubs; at most 500 members a club; at most 20 open requests
--   per person and 100 open invites per club; at most 30 invites per club a day; posts up to 2000
--   characters, at most 5 per person in 5 minutes and 60 a day; at most 10 challenges and one goal
--   per club per month.

BEGIN;

SET LOCAL lock_timeout = '10s';

-- ===========================================================================
-- Part 1. Moderation foundation
-- ===========================================================================
ALTER TABLE public.content_reports DROP CONSTRAINT content_reports_target_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type = ANY (ARRAY['post'::text, 'comment'::text, 'user_profile'::text,
                                  'club'::text, 'club_post'::text]));
ALTER TABLE public.moderation_action_log DROP CONSTRAINT moderation_action_log_target_type_check;
ALTER TABLE public.moderation_action_log ADD CONSTRAINT moderation_action_log_target_type_check
  CHECK (target_type = ANY (ARRAY['post'::text, 'comment'::text, 'user_profile'::text,
                                  'club'::text, 'club_post'::text]));

-- Keeps the search_path pin from 20261115100400_function_search_path_pins.sql.
CREATE OR REPLACE FUNCTION public._normalize_content_report_target_type(p_target_type text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, extensions
AS $function$
DECLARE
  _normalized TEXT := replace(replace(lower(btrim(COALESCE(p_target_type, ''))), '-', '_'), ' ', '_');
BEGIN
  IF _normalized NOT IN ('post', 'comment', 'user_profile', 'club', 'club_post') THEN
    RAISE EXCEPTION 'Invalid report target type';
  END IF;

  RETURN _normalized;
END;
$function$;

-- ===========================================================================
-- Part 2. Club tables
-- ===========================================================================
CREATE TABLE public.club_blocked_terms (
  term text PRIMARY KEY
    CONSTRAINT club_blocked_terms_term_check CHECK (term = lower(btrim(term)) AND char_length(term) BETWEEN 2 AND 48),
  match text NOT NULL DEFAULT 'word'
    CONSTRAINT club_blocked_terms_match_check CHECK (match IN ('exact', 'word', 'contains')),
  kind text NOT NULL DEFAULT 'blocked'
    CONSTRAINT club_blocked_terms_kind_check CHECK (kind IN ('reserved', 'blocked')),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.club_blocked_terms IS
  'Words a club name (and, for blocked words, a description) may not use. match: exact = the whole '
  'name; word = a whole word anywhere; contains = anywhere. reserved = names that could pass for '
  'Saker staff; blocked = abuse. The operator adds rows with SQL; no client access.';
ALTER TABLE public.club_blocked_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.club_blocked_terms FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.club_blocked_terms TO service_role;

INSERT INTO public.club_blocked_terms (term, match, kind) VALUES
  ('saker', 'exact', 'reserved'),
  ('saker fit', 'exact', 'reserved'),
  ('saker pro', 'exact', 'reserved'),
  ('saker official', 'contains', 'reserved'),
  ('saker team', 'contains', 'reserved'),
  ('saker support', 'contains', 'reserved'),
  ('saker staff', 'contains', 'reserved'),
  ('official', 'word', 'reserved'),
  ('admin', 'word', 'reserved'),
  ('admins', 'word', 'reserved'),
  ('administrator', 'word', 'reserved'),
  ('moderator', 'word', 'reserved'),
  ('moderators', 'word', 'reserved'),
  ('staff', 'word', 'reserved'),
  ('support', 'word', 'reserved'),
  ('system', 'word', 'reserved'),
  ('fuck', 'contains', 'blocked'),
  ('shit', 'word', 'blocked'),
  -- 'word', not 'contains': a place name such as Scunthorpe must not be refused.
  ('cunt', 'word', 'blocked'),
  ('cunts', 'word', 'blocked'),
  ('nazi', 'word', 'blocked'),
  ('nazis', 'word', 'blocked'),
  ('porn', 'contains', 'blocked')
ON CONFLICT (term) DO NOTHING;

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
    CONSTRAINT clubs_name_check CHECK (char_length(name) BETWEEN 3 AND 48 AND name = btrim(name)),
  name_key text GENERATED ALWAYS AS (lower(name)) STORED,
  description text NOT NULL DEFAULT ''
    CONSTRAINT clubs_description_check CHECK (char_length(description) <= 500),
  visibility text NOT NULL DEFAULT 'public'
    CONSTRAINT clubs_visibility_check CHECK (visibility IN ('public', 'private')),
  invite_code text NOT NULL DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
    CONSTRAINT clubs_invite_code_check CHECK (invite_code ~ '^[0-9A-F]{12}$'),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  moderation_hidden boolean NOT NULL DEFAULT false,
  moderation_hidden_reason text
    CONSTRAINT clubs_moderation_hidden_reason_check CHECK (moderation_hidden_reason IS NULL OR char_length(moderation_hidden_reason) <= 120),
  moderation_hidden_source text,
  moderation_hidden_at timestamptz,
  moderation_hidden_by_user_id uuid,
  moderation_restored_at timestamptz,
  moderation_restored_by_user_id uuid
);
CREATE UNIQUE INDEX clubs_name_key_unique ON public.clubs (name_key);
CREATE UNIQUE INDEX clubs_invite_code_unique ON public.clubs (invite_code);
CREATE INDEX clubs_directory ON public.clubs (visibility, created_at DESC) WHERE NOT moderation_hidden;
CREATE INDEX clubs_created_by ON public.clubs (created_by, created_at DESC);
COMMENT ON TABLE public.clubs IS
  'Clubs v1: a group on this server with an owner, moderators and members. No client access; read '
  'and changed through the club RPCs. moderation_hidden is set only by hide_club (service role).';

CREATE TABLE public.club_members (
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member'
    CONSTRAINT club_members_role_check CHECK (role IN ('owner', 'moderator', 'member')),
  share_activity boolean NOT NULL DEFAULT false,
  hide_from_leaderboard boolean NOT NULL DEFAULT false,
  muted_until timestamptz,
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);
CREATE UNIQUE INDEX club_members_one_owner ON public.club_members (club_id) WHERE role = 'owner';
CREATE INDEX club_members_user ON public.club_members (user_id, club_id);
COMMENT ON TABLE public.club_members IS
  'Club membership. share_activity: the member''s consent for their activity to count toward the '
  'club''s challenges and goal (off by default). hide_from_leaderboard: others do not see their row.';

CREATE TABLE public.club_join_requests (
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind text NOT NULL
    CONSTRAINT club_join_requests_kind_check CHECK (kind IN ('request', 'invite')),
  invited_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  share_activity boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);
CREATE INDEX club_join_requests_user ON public.club_join_requests (user_id, created_at DESC);
-- Account deletion sets these to null; each foreign key gets a covering index.
CREATE INDEX club_join_requests_invited_by ON public.club_join_requests (invited_by) WHERE invited_by IS NOT NULL;
COMMENT ON TABLE public.club_join_requests IS
  'An open request to join a private club (kind request, approved by the owner or a moderator) or an '
  'open invite (kind invite, accepted by the person).';

CREATE TABLE public.club_bans (
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  banned_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);
COMMENT ON TABLE public.club_bans IS 'People the owner or a moderator removed and banned from a club.';
CREATE INDEX club_bans_user ON public.club_bans (user_id);
CREATE INDEX club_bans_banned_by ON public.club_bans (banned_by) WHERE banned_by IS NOT NULL;

CREATE TABLE public.club_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  removed_at timestamptz,
  removed_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  moderation_hidden boolean NOT NULL DEFAULT false,
  moderation_hidden_reason text,
  moderation_hidden_source text,
  moderation_hidden_at timestamptz,
  moderation_hidden_by_user_id uuid,
  moderation_restored_at timestamptz,
  moderation_restored_by_user_id uuid,
  CONSTRAINT club_posts_body_check CHECK (
    (deleted_at IS NOT NULL AND body = '')
    OR (deleted_at IS NULL AND char_length(body) BETWEEN 1 AND 2000 AND body = btrim(body)))
);
CREATE INDEX club_posts_feed ON public.club_posts (club_id, created_at DESC, id DESC);
CREATE INDEX club_posts_author ON public.club_posts (author_id, created_at DESC);
CREATE INDEX club_posts_removed_by ON public.club_posts (removed_by) WHERE removed_by IS NOT NULL;
COMMENT ON TABLE public.club_posts IS
  'Club feed posts. The author''s delete blanks the text (deleted_at); a club moderator''s removal '
  '(removed_at) and a platform hide (moderation_hidden) keep it out of the feed but keep the text '
  'for review.';

CREATE TABLE public.club_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'challenge'
    CONSTRAINT club_challenges_kind_check CHECK (kind IN ('challenge', 'goal')),
  metric text NOT NULL
    CONSTRAINT club_challenges_metric_check
    CHECK (metric IN ('distance', 'active_minutes', 'lifting_sessions', 'food_log_days')),
  sport text
    CONSTRAINT club_challenges_sport_check CHECK (sport IS NULL OR sport IN ('run', 'ride', 'walk', 'swim')),
  target numeric NOT NULL
    CONSTRAINT club_challenges_target_check CHECK (target > 0 AND target <= 100000000),
  period_start date NOT NULL
    CONSTRAINT club_challenges_period_check CHECK (period_start = date_trunc('month', period_start)::date),
  created_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT club_challenges_sport_metric_check CHECK ((metric = 'distance') = (sport IS NOT NULL))
);
CREATE INDEX club_challenges_month ON public.club_challenges (club_id, period_start, created_at);
CREATE UNIQUE INDEX club_challenges_one_goal ON public.club_challenges (club_id, period_start) WHERE kind = 'goal';
CREATE INDEX club_challenges_created_by ON public.club_challenges (created_by) WHERE created_by IS NOT NULL;
COMMENT ON TABLE public.club_challenges IS
  'Club challenges (each consenting member against target) and the club goal (the consenting '
  'members'' total against target), for one device-local calendar month. Units as public.challenges.';

CREATE TABLE public.club_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  club_id uuid NOT NULL REFERENCES public.clubs (id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  action text NOT NULL
    CONSTRAINT club_audit_log_action_check CHECK (char_length(action) BETWEEN 1 AND 48),
  target_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  target_post_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT club_audit_log_details_check CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX club_audit_log_club ON public.club_audit_log (club_id, created_at DESC);
CREATE INDEX club_audit_log_actor ON public.club_audit_log (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX club_audit_log_target_user ON public.club_audit_log (target_user_id) WHERE target_user_id IS NOT NULL;
COMMENT ON TABLE public.club_audit_log IS
  'What a club''s owner and moderators did (approve, invite, remove, mute, roles, posts, challenges). '
  'Readable by the club''s owner and moderators through get_club_members.';

DO $tables$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clubs', 'club_members', 'club_join_requests', 'club_bans', 'club_posts',
                           'club_challenges', 'club_audit_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
                   'USING ((SELECT public.saker_account_access_allowed())) '
                   'WITH CHECK ((SELECT public.saker_account_access_allowed()))', t);
    EXECUTE format('CREATE TRIGGER a_saker_account_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier()', t);
  END LOOP;
END $tables$;
-- club_blocked_terms gets the same fence as every other RLS table in public.
CREATE POLICY saker_live_account ON public.club_blocked_terms AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));
CREATE TRIGGER a_saker_account_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON public.club_blocked_terms
  FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier();

-- ===========================================================================
-- Helpers (no client can run them)
-- ===========================================================================
CREATE FUNCTION private.club_require_caller()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501', HINT = 'club_not_signed_in';
  END IF;
  RETURN v_caller;
END;
$function$;

-- A block in either direction.
CREATE FUNCTION private.club_blocked(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_a IS NOT NULL AND p_b IS NOT NULL AND p_a <> p_b AND EXISTS (
    SELECT 1 FROM public.user_blocks AS b
     WHERE (b.blocker_id = p_a AND b.blocked_id = p_b)
        OR (b.blocker_id = p_b AND b.blocked_id = p_a));
$function$;

-- Whether p_viewer may see p_subject's club content (posts, member rows, requests, leaderboard
-- rows): always their own; otherwise no block either way and the subject is not suspended or
-- deleting.
CREATE FUNCTION private.club_subject_visible(p_viewer uuid, p_subject uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_viewer IS NOT NULL AND p_subject IS NOT NULL AND (
    p_viewer = p_subject
    OR (NOT private.club_blocked(p_viewer, p_subject)
        AND NOT private.saker_account_hidden_from_others(p_subject)));
$function$;

-- A stand-in account for someone on another Saker server (clubs do not federate).
CREATE FUNCTION private.club_user_is_remote(p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM saker_fed.remote_people AS rp WHERE rp.shadow_user_id = p_user);
$function$;

CREATE FUNCTION private.club_role(p_club uuid, p_user uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT m.role FROM public.club_members AS m WHERE m.club_id = p_club AND m.user_id = p_user;
$function$;

CREATE FUNCTION private.club_owner(p_club uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT m.user_id FROM public.club_members AS m WHERE m.club_id = p_club AND m.role = 'owner';
$function$;

-- Whether p_viewer may see the club at all (name, description, member count).
CREATE FUNCTION private.club_can_view(p_club uuid, p_viewer uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_viewer IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.clubs AS c
     WHERE c.id = p_club
       AND NOT c.moderation_hidden
       AND (
         EXISTS (SELECT 1 FROM public.club_members AS m WHERE m.club_id = c.id AND m.user_id = p_viewer)
         OR EXISTS (SELECT 1 FROM public.club_join_requests AS r WHERE r.club_id = c.id AND r.user_id = p_viewer)
         OR (c.visibility = 'public'
             AND private.club_subject_visible(p_viewer, private.club_owner(c.id))
             AND NOT EXISTS (SELECT 1 FROM public.club_bans AS b WHERE b.club_id = c.id AND b.user_id = p_viewer))
       ));
$function$;

-- Trimmed, single-spaced text with control characters removed.
CREATE FUNCTION private.club_clean_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', ' ', 'g'),
           '[[:space:]]+', ' ', 'g'));
$function$;

-- Multi-line text (descriptions, posts): control characters other than newlines removed, at most
-- two newlines in a row, trimmed.
CREATE FUNCTION private.club_clean_body(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
           pg_catalog.regexp_replace(
             pg_catalog.regexp_replace(coalesce(p_text, ''), E'\r\n?', E'\n', 'g'),
             E'[\\x01-\\x09\\x0B-\\x1F\\x7F]', ' ', 'g'),
           E'\n{3,}', E'\n\n', 'g'));
$function$;

-- Whether p_text uses a term from club_blocked_terms (p_name_only: reserved terms count too).
CREATE FUNCTION private.club_uses_blocked_term(p_text text, p_name_only boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH t AS (
    SELECT pg_catalog.lower(pg_catalog.regexp_replace(coalesce(p_text, ''), '[^[:alnum:]]+', ' ', 'g')) AS words,
           pg_catalog.lower(coalesce(p_text, '')) AS raw
  )
  SELECT EXISTS (
    SELECT 1
      FROM public.club_blocked_terms AS bt, t
     WHERE (p_name_only OR bt.kind = 'blocked')
       AND CASE bt.match
             WHEN 'exact' THEN pg_catalog.btrim(t.words) = bt.term
             WHEN 'word' THEN (' ' || t.words || ' ') LIKE ('% ' || bt.term || ' %')
             ELSE pg_catalog.strpos(pg_catalog.replace(t.words, ' ', ''), pg_catalog.replace(bt.term, ' ', '')) > 0
                  OR pg_catalog.strpos(t.raw, bt.term) > 0
           END);
$function$;

-- Validates a club name and description; raises 22023 with a HINT key.
CREATE FUNCTION private.club_check_text(p_name text, p_description text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF char_length(p_name) < 3 THEN
    RAISE EXCEPTION 'Club name is too short.' USING ERRCODE = '22023', HINT = 'club_name_too_short';
  END IF;
  IF char_length(p_name) > 48 THEN
    RAISE EXCEPTION 'Club name is too long.' USING ERRCODE = '22023', HINT = 'club_name_too_long';
  END IF;
  IF p_name !~ '[[:alnum:]]' THEN
    RAISE EXCEPTION 'Club name needs a letter or number.' USING ERRCODE = '22023', HINT = 'club_name_invalid';
  END IF;
  IF private.club_uses_blocked_term(p_name, true) THEN
    RAISE EXCEPTION 'Club name is not allowed.' USING ERRCODE = '22023', HINT = 'club_name_not_allowed';
  END IF;
  IF char_length(coalesce(p_description, '')) > 500 THEN
    RAISE EXCEPTION 'Club description is too long.' USING ERRCODE = '22023', HINT = 'club_description_too_long';
  END IF;
  IF private.club_uses_blocked_term(p_description, false) THEN
    RAISE EXCEPTION 'Club description is not allowed.' USING ERRCODE = '22023', HINT = 'club_description_not_allowed';
  END IF;
END;
$function$;

CREATE FUNCTION private.club_log(
  p_club uuid, p_actor uuid, p_action text, p_target_user uuid, p_target_post uuid, p_details jsonb)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.club_audit_log (club_id, actor_id, action, target_user_id, target_post_id, details)
  VALUES (p_club, p_actor, p_action, p_target_user, p_target_post, coalesce(p_details, '{}'::jsonb));
$function$;

-- Loads an active (not hidden) club the caller can use, with the caller's role; raises P0002 when
-- it is missing, hidden or not visible to the caller.
CREATE FUNCTION private.club_require_role(p_club uuid, p_caller uuid, p_roles text[])
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_role text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clubs AS c WHERE c.id = p_club AND NOT c.moderation_hidden) THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  v_role := private.club_role(p_club, p_caller);
  IF v_role IS NULL THEN
    IF private.club_can_view(p_club, p_caller) THEN
      RAISE EXCEPTION 'Members only.' USING ERRCODE = '42501', HINT = 'club_members_only';
    END IF;
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  IF NOT (v_role = ANY (p_roles)) THEN
    RAISE EXCEPTION 'Not allowed in this club.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  -- Owner and moderator actions (every list without 'member') are refused to a suspended or
  -- deleting account: it keeps reading and can leave, but cannot run the club.
  IF NOT ('member' = ANY (p_roles)) AND private.saker_account_hidden_from_others(p_caller) THEN
    RAISE EXCEPTION 'Not allowed in this club.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  RETURN v_role;
END;
$function$;

CREATE FUNCTION private.club_role_rank(p_role text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE p_role WHEN 'owner' THEN 3 WHEN 'moderator' THEN 2 WHEN 'member' THEN 1 ELSE 0 END;
$function$;

-- Adds a member, enforcing the per-person and per-club limits.
CREATE FUNCTION private.club_add_member(p_club uuid, p_user uuid, p_role text, p_share boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (SELECT count(*) FROM public.club_members AS m WHERE m.user_id = p_user) >= 50 THEN
    RAISE EXCEPTION 'Club limit reached.' USING ERRCODE = '54000', HINT = 'club_membership_limit';
  END IF;
  -- Serialise joins to one club so the member cap holds.
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club FOR UPDATE;
  IF (SELECT count(*) FROM public.club_members AS m WHERE m.club_id = p_club) >= 500 THEN
    RAISE EXCEPTION 'This club is full.' USING ERRCODE = '54000', HINT = 'club_full';
  END IF;
  INSERT INTO public.club_members (club_id, user_id, role, share_activity)
  VALUES (p_club, p_user, p_role, coalesce(p_share, false));
  DELETE FROM public.club_join_requests AS r WHERE r.club_id = p_club AND r.user_id = p_user;
END;
$function$;

-- When an owner's membership row goes (account deletion), the longest-standing moderator, else
-- member, becomes owner; a club with no members left is deleted. Someone suspended or being
-- deleted only becomes owner when nobody else is left (a suspended owner hides a public club).
-- Reports about the club follow it to the new owner: they are about the club, not the person.
CREATE FUNCTION private.club_members_after_delete()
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

CREATE TRIGGER club_members_owner_succession
  AFTER DELETE ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION private.club_members_after_delete();

-- Account deletion keeps moderation evidence about clubs (round 6, OPF-01 / FX-03, with two
-- changes). A report about a club concerns the club, which outlives its owner (see the
-- succession above), so the owner's deletion neither scrubs nor schedules it; the report moves
-- to the new owner. Club post reports keep club_id and club_post_id when scrubbed, like post_id.
-- Otherwise identical to 20261206110000_security_hardening_round6.sql.
CREATE OR REPLACE FUNCTION private.saker_deletion_retain_moderation(p_user_id uuid)
RETURNS TABLE(deleted_reports integer, deleted_log_rows integer,
              retained_reports integer, retained_log_rows integer, scrubbed_reports integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_purge timestamptz := now() + interval '365 days';
  v_report_ids uuid[];
  v_keep boolean := private.saker_deletion_keeps_moderation_content(p_user_id);
BEGIN
  deleted_reports := 0;
  deleted_log_rows := 0;
  PERFORM set_config('app.account_deletion', 'on', true);

  -- Reports about this account (its content or profile): kept for ban-evasion review and
  -- appeals, ids kept as pseudonyms, purged after 365 days. FX-03: unless the account was
  -- suspended or actioned, the snapshot keeps only ids and timestamps and the free-text notes
  -- go; id, reason, status, resolution and timestamps stay.
  SELECT coalesce(array_agg(cr.id), '{}'::uuid[]) INTO v_report_ids
    FROM public.content_reports AS cr
   WHERE (cr.target_owner_user_id = p_user_id AND cr.target_type <> 'club')
      OR (cr.target_type = 'user_profile' AND cr.target_id = p_user_id);
  UPDATE public.content_reports AS cr
     SET purge_after = least(coalesce(cr.purge_after, v_purge), v_purge),
         target_preview_snapshot = CASE WHEN v_keep THEN cr.target_preview_snapshot
           ELSE private.saker_scrub_jsonb_keep(cr.target_preview_snapshot,
                  ARRAY['post_id', 'comment_id', 'parent_comment_id', 'author_id', 'user_id',
                        'post_date', 'created_at', 'club_id', 'club_post_id'])
         END,
         reporter_note = CASE WHEN v_keep THEN cr.reporter_note END,
         reviewer_note = CASE WHEN v_keep THEN cr.reviewer_note END
   WHERE cr.id = ANY (v_report_ids);
  GET DIAGNOSTICS retained_reports = ROW_COUNT;
  IF NOT v_keep THEN
    UPDATE public.moderation_action_log AS mal
       SET metadata = mal.metadata - 'reviewer_note'
     WHERE mal.metadata ? 'reviewer_note'
       AND (mal.report_id = ANY (v_report_ids)
            OR (mal.target_owner_user_id = p_user_id AND mal.target_type <> 'club')
            OR (mal.target_type = 'user_profile' AND mal.target_id = p_user_id));
  END IF;

  -- Reports this account filed: the report stays (it concerns someone else) without the
  -- reporter's id or note.
  UPDATE public.content_reports AS cr
     SET reporter_user_id = NULL,
         reporter_note = NULL
   WHERE cr.reporter_user_id = p_user_id;
  GET DIAGNOSTICS scrubbed_reports = ROW_COUNT;
  UPDATE public.moderation_action_log AS mal
     SET actor_user_id = NULL
   WHERE mal.actor_user_id = p_user_id AND mal.actor_kind = 'reporter';

  -- Log rows about this account, or written by it as a moderator: kept, purged after 365 days.
  -- Only purge_after changes; the append-only guard allows that during deletion (it compares
  -- every other column).
  WITH marked AS (
    SELECT mal.id FROM public.moderation_action_log AS mal
     WHERE mal.report_id = ANY (v_report_ids)
        OR (mal.target_owner_user_id = p_user_id AND mal.target_type <> 'club')
        OR (mal.target_type = 'user_profile' AND mal.target_id = p_user_id)
        OR (mal.actor_user_id = p_user_id AND mal.actor_kind <> 'reporter')
  )
  UPDATE public.moderation_action_log AS mal
     SET purge_after = least(coalesce(mal.purge_after, v_purge), v_purge)
    FROM marked
   WHERE mal.id = marked.id;
  GET DIAGNOSTICS retained_log_rows = ROW_COUNT;
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_deletion_retain_moderation(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- One profile as a small JSON object.
CREATE FUNCTION private.club_person(p_user uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'user_id', p_user,
    'display_name', coalesce(nullif(pg_catalog.btrim(p.display_name), ''), p.username, 'Athlete'),
    'username', p.username,
    'avatar_url', p.avatar_url)
    FROM (SELECT p_user AS id) AS x
    LEFT JOIN public.user_profiles AS p ON p.id = x.id;
$function$;

CREATE FUNCTION private.club_summary(p_club uuid, p_viewer uuid)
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
    'pending', (SELECT r.kind FROM public.club_join_requests AS r WHERE r.club_id = c.id AND r.user_id = p_viewer))
    FROM public.clubs AS c
   WHERE c.id = p_club;
$function$;

DO $acl$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname = 'private' AND p.proname LIKE 'club\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END $acl$;

-- ===========================================================================
-- Reports: submit_content_report learns 'club' and 'club_post'
-- (re-created from the baseline definition; only the two marked branches are new).
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.submit_content_report(p_target_type text, p_target_id uuid, p_reason text, p_note text DEFAULT NULL::text)
RETURNS TABLE(report_id uuid, status text, created boolean, already_reported boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _target_type TEXT := public._normalize_content_report_target_type(p_target_type);
  _reason TEXT := public._normalize_content_report_reason(p_reason);
  _note TEXT := public._normalize_content_report_note(p_note);
  _target_owner_user_id UUID;
  _target_preview_snapshot JSONB := '{}'::jsonb;
  _existing_report_id UUID;
  _existing_status TEXT;
  _daily_limit CONSTANT INT := 20;
  _burst_limit CONSTANT INT := 5;
  _burst_window INTERVAL := interval '10 minutes';
  _daily_count INT := 0;
  _burst_count INT := 0;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Report target is required';
  END IF;

  SELECT cr.id, cr.status, cr.target_owner_user_id
    INTO _existing_report_id, _existing_status, _target_owner_user_id
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.target_type = _target_type
     AND cr.target_id = p_target_id
     AND cr.status IN ('open', 'under_review')
   ORDER BY cr.created_at DESC, cr.id DESC
   LIMIT 1;

  IF _existing_report_id IS NOT NULL THEN
    PERFORM public._insert_moderation_action_log(
      _existing_report_id,
      _caller,
      'reporter',
      'duplicate_report_returned',
      _target_type,
      p_target_id,
      _target_owner_user_id,
      jsonb_build_object(
        'reason', _reason,
        'note_present', _note IS NOT NULL
      )
    );

    RETURN QUERY
    SELECT _existing_report_id, _existing_status, false, true;
    RETURN;
  END IF;

  SELECT count(*)::INT
    INTO _daily_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - interval '1 day';

  IF _daily_count >= _daily_limit THEN
    RAISE EXCEPTION 'Daily report limit reached';
  END IF;

  SELECT count(*)::INT
    INTO _burst_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - _burst_window;

  IF _burst_count >= _burst_limit THEN
    RAISE EXCEPTION 'Too many reports submitted in a short period';
  END IF;

  IF _target_type = 'post' THEN
    SELECT
      up.user_id,
      jsonb_build_object(
        'post_id', up.id,
        'author_id', up.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'post_type', up.post_type,
        'post_date', up.post_date,
        'caption', left(COALESCE(up.caption, ''), 280),
        'image_url', up.image_url
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_posts up
      JOIN public.user_profiles prof ON prof.id = up.user_id
     WHERE up.id = p_target_id
       AND COALESCE(up.deleted, false) = false
       AND public._can_view_post(_caller, up.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Post not found or not visible';
    END IF;
  ELSIF _target_type = 'comment' THEN
    SELECT
      pc.user_id,
      jsonb_build_object(
        'comment_id', pc.id,
        'post_id', pc.post_id,
        'author_id', pc.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'parent_comment_id', pc.parent_comment_id,
        'body_excerpt', left(pc.body, 280),
        'created_at', pc.created_at
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.post_comments pc
      JOIN public.user_profiles prof ON prof.id = pc.user_id
     WHERE pc.id = p_target_id
       AND public._can_view_reportable_comment(_caller, pc.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Comment not found or not visible';
    END IF;
  -- Clubs v1: a club's name and description, reported by someone who can see the club.
  ELSIF _target_type = 'club' THEN
    SELECT
      private.club_owner(c.id),
      jsonb_build_object(
        'club_id', c.id,
        'name', c.name,
        'description_excerpt', left(c.description, 500),
        'visibility', c.visibility,
        'owner_id', private.club_owner(c.id),
        'member_count', (SELECT count(*) FROM public.club_members m WHERE m.club_id = c.id)
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.clubs c
     WHERE c.id = p_target_id
       AND private.club_can_view(c.id, _caller);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Club not found or not visible';
    END IF;
  -- Clubs v1: a club post, reported by a member who can see it.
  ELSIF _target_type = 'club_post' THEN
    SELECT
      cp.author_id,
      jsonb_build_object(
        'club_post_id', cp.id,
        'club_id', cp.club_id,
        'club_name', c.name,
        'author_id', cp.author_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'body_excerpt', left(cp.body, 500),
        'created_at', cp.created_at
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.club_posts cp
      JOIN public.clubs c ON c.id = cp.club_id
      LEFT JOIN public.user_profiles prof ON prof.id = cp.author_id
     WHERE cp.id = p_target_id
       AND cp.deleted_at IS NULL
       AND cp.removed_at IS NULL
       AND NOT cp.moderation_hidden
       AND NOT c.moderation_hidden
       AND private.club_role(cp.club_id, _caller) IS NOT NULL
       AND private.club_subject_visible(_caller, cp.author_id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Club post not found or not visible';
    END IF;
  ELSE
    SELECT
      prof.id,
      jsonb_build_object(
        'user_id', prof.id,
        'username', prof.username,
        'display_name', prof.display_name,
        'avatar_url', prof.avatar_url,
        'bio_excerpt', left(COALESCE(prof.bio, ''), 280),
        'is_public', prof.is_public
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_profiles prof
     WHERE prof.id = p_target_id
       AND public._can_see_user(_caller, prof.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Profile not found or not visible';
    END IF;
  END IF;

  IF _caller = _target_owner_user_id THEN
    RAISE EXCEPTION 'Cannot report your own content';
  END IF;

  BEGIN
    INSERT INTO public.content_reports (
      reporter_user_id,
      target_type,
      target_id,
      target_owner_user_id,
      reason,
      reporter_note,
      target_preview_snapshot
    )
    VALUES (
      _caller,
      _target_type,
      p_target_id,
      _target_owner_user_id,
      _reason,
      _note,
      _target_preview_snapshot
    )
    RETURNING content_reports.id, content_reports.status
      INTO report_id, status;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT cr.id, cr.status
        INTO report_id, status
        FROM public.content_reports cr
       WHERE cr.reporter_user_id = _caller
         AND cr.target_type = _target_type
         AND cr.target_id = p_target_id
         AND cr.status IN ('open', 'under_review')
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT 1;

      IF report_id IS NULL THEN
        RAISE;
      END IF;

      PERFORM public._insert_moderation_action_log(
        report_id,
        _caller,
        'reporter',
        'duplicate_report_returned',
        _target_type,
        p_target_id,
        _target_owner_user_id,
        jsonb_build_object(
          'reason', _reason,
          'note_present', _note IS NOT NULL,
          'race_recovered', true
        )
      );

      RETURN QUERY
      SELECT report_id, status, false, true;
      RETURN;
  END;

  PERFORM public._insert_moderation_action_log(
    report_id,
    _caller,
    'reporter',
    'report_submitted',
    _target_type,
    p_target_id,
    _target_owner_user_id,
    jsonb_build_object(
      'reason', _reason,
      'note_present', _note IS NOT NULL,
      'snapshot_keys', (
        SELECT COALESCE(jsonb_agg(snapshot_key.key ORDER BY snapshot_key.key), '[]'::jsonb)
          FROM jsonb_object_keys(_target_preview_snapshot) AS snapshot_key(key)
      )
    )
  );

  RETURN QUERY
  SELECT report_id, status, true, false;
END;
$function$;

-- ===========================================================================
-- Platform moderation of clubs (service role only, like hide_post)
-- ===========================================================================
CREATE FUNCTION public.hide_club(
  p_club_id uuid, p_actor_user_id uuid, p_reviewer_note text, p_hidden_reason text,
  p_action_source text DEFAULT 'admin', p_report_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _actor uuid := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note text := public._normalize_moderation_note(p_reviewer_note, true);
  _reason text := public._normalize_moderation_reason(p_hidden_reason);
  _source text := public._normalize_moderation_action_source(p_action_source);
  _report public.content_reports%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Club not found';
  END IF;
  IF p_report_id IS NOT NULL THEN
    SELECT * INTO _report FROM public.content_reports AS cr WHERE cr.id = p_report_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;
    IF _report.target_type <> 'club' OR _report.target_id <> p_club_id THEN
      RAISE EXCEPTION 'Report target does not match club';
    END IF;
  END IF;

  UPDATE public.clubs AS c
     SET moderation_hidden = true,
         moderation_hidden_reason = _reason,
         moderation_hidden_source = _source,
         moderation_hidden_at = pg_catalog.now(),
         moderation_hidden_by_user_id = _actor,
         moderation_restored_at = NULL,
         moderation_restored_by_user_id = NULL,
         updated_at = pg_catalog.now()
   WHERE c.id = p_club_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports AS cr
       SET status = 'resolved', reviewer_user_id = _actor, reviewer_note = _note,
           resolution_code = 'action_hide_club', resolved_at = pg_catalog.now()
     WHERE cr.id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id, _actor, 'moderator', 'club_hidden', 'club', p_club_id, private.club_owner(p_club_id),
    jsonb_build_object('reviewer_note', _note, 'hidden_reason', _reason, 'action_source', _source));

  RETURN jsonb_build_object('club_id', p_club_id, 'moderation_hidden', true, 'report_id', p_report_id);
END;
$function$;

CREATE FUNCTION public.restore_club(
  p_club_id uuid, p_actor_user_id uuid, p_reviewer_note text DEFAULT NULL, p_report_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _actor uuid := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note text := public._normalize_moderation_note(p_reviewer_note, false);
  _report public.content_reports%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Club not found';
  END IF;
  IF p_report_id IS NOT NULL THEN
    SELECT * INTO _report FROM public.content_reports AS cr WHERE cr.id = p_report_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;
    IF _report.target_type <> 'club' OR _report.target_id <> p_club_id THEN
      RAISE EXCEPTION 'Report target does not match club';
    END IF;
  END IF;

  UPDATE public.clubs AS c
     SET moderation_hidden = false,
         moderation_restored_at = pg_catalog.now(),
         moderation_restored_by_user_id = _actor,
         updated_at = pg_catalog.now()
   WHERE c.id = p_club_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports AS cr
       SET status = 'resolved', reviewer_user_id = _actor, reviewer_note = _note,
           resolution_code = 'action_restore_club', resolved_at = pg_catalog.now()
     WHERE cr.id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id, _actor, 'moderator', 'club_restored', 'club', p_club_id, private.club_owner(p_club_id),
    jsonb_build_object('reviewer_note', _note));

  RETURN jsonb_build_object('club_id', p_club_id, 'moderation_hidden', false, 'report_id', p_report_id);
END;
$function$;

CREATE FUNCTION public.hide_club_post(
  p_post_id uuid, p_actor_user_id uuid, p_reviewer_note text, p_hidden_reason text,
  p_action_source text DEFAULT 'admin', p_report_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _actor uuid := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note text := public._normalize_moderation_note(p_reviewer_note, true);
  _reason text := public._normalize_moderation_reason(p_hidden_reason);
  _source text := public._normalize_moderation_action_source(p_action_source);
  _owner uuid;
  _club uuid;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT cp.author_id, cp.club_id INTO _owner, _club
    FROM public.club_posts AS cp WHERE cp.id = p_post_id FOR UPDATE;
  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Club post not found';
  END IF;
  IF p_report_id IS NOT NULL THEN
    SELECT * INTO _report FROM public.content_reports AS cr WHERE cr.id = p_report_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;
    IF _report.target_type <> 'club_post' OR _report.target_id <> p_post_id THEN
      RAISE EXCEPTION 'Report target does not match club post';
    END IF;
  END IF;

  UPDATE public.club_posts AS cp
     SET moderation_hidden = true,
         moderation_hidden_reason = _reason,
         moderation_hidden_source = _source,
         moderation_hidden_at = pg_catalog.now(),
         moderation_hidden_by_user_id = _actor,
         moderation_restored_at = NULL,
         moderation_restored_by_user_id = NULL
   WHERE cp.id = p_post_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports AS cr
       SET status = 'resolved', reviewer_user_id = _actor, reviewer_note = _note,
           resolution_code = 'action_hide_club_post', resolved_at = pg_catalog.now()
     WHERE cr.id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id, _actor, 'moderator', 'club_post_hidden', 'club_post', p_post_id, _owner,
    jsonb_build_object('reviewer_note', _note, 'hidden_reason', _reason, 'action_source', _source,
                       'club_id', _club));

  RETURN jsonb_build_object('club_post_id', p_post_id, 'moderation_hidden', true, 'report_id', p_report_id);
END;
$function$;

CREATE FUNCTION public.restore_club_post(
  p_post_id uuid, p_actor_user_id uuid, p_reviewer_note text DEFAULT NULL, p_report_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _actor uuid := public._assert_moderation_actor_user_id(p_actor_user_id);
  _note text := public._normalize_moderation_note(p_reviewer_note, false);
  _owner uuid;
  _report public.content_reports%ROWTYPE;
BEGIN
  SELECT cp.author_id INTO _owner FROM public.club_posts AS cp WHERE cp.id = p_post_id FOR UPDATE;
  IF _owner IS NULL THEN
    RAISE EXCEPTION 'Club post not found';
  END IF;
  IF p_report_id IS NOT NULL THEN
    SELECT * INTO _report FROM public.content_reports AS cr WHERE cr.id = p_report_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Report not found';
    END IF;
    IF _report.target_type <> 'club_post' OR _report.target_id <> p_post_id THEN
      RAISE EXCEPTION 'Report target does not match club post';
    END IF;
  END IF;

  UPDATE public.club_posts AS cp
     SET moderation_hidden = false,
         moderation_restored_at = pg_catalog.now(),
         moderation_restored_by_user_id = _actor
   WHERE cp.id = p_post_id;

  IF p_report_id IS NOT NULL THEN
    UPDATE public.content_reports AS cr
       SET status = 'resolved', reviewer_user_id = _actor, reviewer_note = _note,
           resolution_code = 'action_restore_club_post', resolved_at = pg_catalog.now()
     WHERE cr.id = p_report_id;
  END IF;

  PERFORM public._insert_moderation_action_log(
    p_report_id, _actor, 'moderator', 'club_post_restored', 'club_post', p_post_id, _owner,
    jsonb_build_object('reviewer_note', _note));

  RETURN jsonb_build_object('club_post_id', p_post_id, 'moderation_hidden', false, 'report_id', p_report_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.hide_club(uuid, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_club(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hide_club_post(uuid, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_club_post(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hide_club(uuid, uuid, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_club(uuid, uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hide_club_post(uuid, uuid, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_club_post(uuid, uuid, text, uuid) TO service_role;

-- ===========================================================================
-- App RPCs: reading
-- ===========================================================================

-- Public clubs on this server matching p_query (name or description; at least 2 characters, or
-- empty for the newest), plus the caller's own clubs that match. Hidden clubs, clubs whose owner
-- and the caller have blocked each other, and clubs that banned the caller are left out.
CREATE FUNCTION public.club_directory(p_query text DEFAULT NULL, p_limit integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_query text := private.club_clean_text(p_query);
  v_pattern text;
  v_items jsonb;
BEGIN
  IF char_length(v_query) = 1 THEN
    RETURN jsonb_build_object('schema_version', 1, 'clubs', '[]'::jsonb);
  END IF;
  v_pattern := '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
                 pg_catalog.lower(v_query), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  SELECT coalesce(jsonb_agg(private.club_summary(x.id, v_caller) ORDER BY x.members DESC, x.created_at DESC, x.id), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT c.id, c.created_at,
             (SELECT count(*) FROM public.club_members AS m WHERE m.club_id = c.id) AS members
        FROM public.clubs AS c
       WHERE NOT c.moderation_hidden
         AND (v_query = '' OR c.name_key LIKE v_pattern OR pg_catalog.lower(c.description) LIKE v_pattern)
         AND (c.visibility = 'public' OR private.club_role(c.id, v_caller) IS NOT NULL)
         AND private.club_can_view(c.id, v_caller)
       ORDER BY members DESC, c.created_at DESC, c.id
       LIMIT least(greatest(coalesce(p_limit, 30), 1), 50)
    ) AS x;
  RETURN jsonb_build_object('schema_version', 1, 'clubs', v_items);
END;
$function$;

-- The caller's clubs (including removed ones, so they can leave), open invites and requests.
CREATE FUNCTION public.my_clubs()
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
    'clubs', (SELECT coalesce(jsonb_agg(private.club_summary(m.club_id, v_caller) ORDER BY m.joined_at DESC), '[]'::jsonb)
                FROM public.club_members AS m WHERE m.user_id = v_caller),
    'invites', (SELECT coalesce(jsonb_agg(private.club_summary(r.club_id, v_caller)
                                          || jsonb_build_object('invited_by', CASE
                                               WHEN private.club_subject_visible(v_caller, r.invited_by)
                                               THEN private.club_person(r.invited_by) END)
                                          ORDER BY r.created_at DESC), '[]'::jsonb)
                  FROM public.club_join_requests AS r
                  JOIN public.clubs AS c ON c.id = r.club_id
                 WHERE r.user_id = v_caller AND r.kind = 'invite' AND NOT c.moderation_hidden),
    'requests', (SELECT coalesce(jsonb_agg(private.club_summary(r.club_id, v_caller) ORDER BY r.created_at DESC), '[]'::jsonb)
                   FROM public.club_join_requests AS r
                   JOIN public.clubs AS c ON c.id = r.club_id
                  WHERE r.user_id = v_caller AND r.kind = 'request' AND NOT c.moderation_hidden));
END;
$function$;

-- A private club's name, description and member count for someone holding its invite code.
CREATE FUNCTION public.club_preview(p_invite_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_club uuid;
BEGIN
  SELECT c.id INTO v_club
    FROM public.clubs AS c
   WHERE c.invite_code = pg_catalog.upper(pg_catalog.btrim(coalesce(p_invite_code, '')))
     AND NOT c.moderation_hidden
     AND private.club_subject_visible(v_caller, private.club_owner(c.id))
     AND NOT EXISTS (SELECT 1 FROM public.club_bans AS b WHERE b.club_id = c.id AND b.user_id = v_caller);
  IF v_club IS NULL THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'club', private.club_summary(v_club, v_caller));
END;
$function$;

-- One club: summary, the caller's membership, and for members the current month's challenges and
-- goal with progress and leaderboards. The device-local month follows monthly challenges.
-- Other members' progress, cached for 10 minutes per person, metric and month window. Progress
-- depends only on the person and the window (not the club), so one row serves every club they
-- share activity with. Without it a 500-member club recomputed every member's month on each
-- open. The caller's own figure is always fresh. Rows older than 40 days are dropped as new ones
-- are written; rows go with the account.
CREATE TABLE private.club_progress_cache (
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  metric text NOT NULL,
  sport text NOT NULL DEFAULT '',
  window_from timestamptz NOT NULL,
  window_to timestamptz NOT NULL,
  progress numeric NOT NULL,
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, metric, sport, window_from, window_to)
);
CREATE INDEX club_progress_cache_computed ON private.club_progress_cache (computed_at);
ALTER TABLE private.club_progress_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.club_progress_cache FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.club_member_progress(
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

CREATE FUNCTION public.get_club(p_club_id uuid, p_period_start date, p_day_starts timestamptz[])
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
BEGIN
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);
  SELECT c.moderation_hidden INTO v_hidden FROM public.clubs AS c WHERE c.id = p_club_id;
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
                             AND private.club_subject_visible(v_caller, r.user_id)));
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

-- The club feed, newest first, for members. Removed, deleted and hidden posts and posts by
-- accounts the caller blocked, who blocked the caller, or who are suspended are left out.
-- Paging is by (created_at, id): p_before and p_before_id are the last post shown, so posts
-- written in the same instant are neither skipped nor repeated.
CREATE FUNCTION public.get_club_posts(
  p_club_id uuid, p_before timestamptz DEFAULT NULL, p_limit integer DEFAULT 30, p_before_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator', 'member']);
  v_posts jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(private.club_person(p.author_id) || jsonb_build_object(
           'id', p.id,
           'body', p.body,
           'created_at', p.created_at,
           'is_mine', p.author_id = v_caller,
           'author_role', private.club_role(p_club_id, p.author_id),
           'can_remove', p.author_id = v_caller
                         OR (v_role IN ('owner', 'moderator')
                             AND private.club_role_rank(v_role) > private.club_role_rank(private.club_role(p_club_id, p.author_id))))
           ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
    INTO v_posts
    FROM (
      SELECT cp.*
        FROM public.club_posts AS cp
       WHERE cp.club_id = p_club_id
         AND cp.deleted_at IS NULL
         AND cp.removed_at IS NULL
         AND NOT cp.moderation_hidden
         AND (p_before IS NULL
              OR cp.created_at < p_before
              OR (p_before_id IS NOT NULL AND cp.created_at = p_before AND cp.id < p_before_id))
         AND private.club_subject_visible(v_caller, cp.author_id)
       ORDER BY cp.created_at DESC, cp.id DESC
       LIMIT least(greatest(coalesce(p_limit, 30), 1), 50)
    ) AS p;
  RETURN jsonb_build_object('schema_version', 1, 'posts', v_posts);
END;
$function$;

-- Members (all members see roles); owners and moderators also get open requests and invites,
-- bans, mutes and the club's recent audit log.
CREATE FUNCTION public.get_club_members(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator', 'member']);
  v_is_mod boolean := v_role IN ('owner', 'moderator');
  v_result jsonb;
BEGIN
  v_result := jsonb_build_object(
    'schema_version', 1,
    'my_role', v_role,
    'members', (
      SELECT coalesce(jsonb_agg(private.club_person(m.user_id) || jsonb_build_object(
               'role', m.role,
               'joined_at', m.joined_at,
               'is_self', m.user_id = v_caller,
               'muted_until', CASE WHEN v_is_mod AND m.muted_until > pg_catalog.now() THEN m.muted_until END)
               ORDER BY private.club_role_rank(m.role) DESC, m.joined_at, m.user_id), '[]'::jsonb)
        FROM public.club_members AS m
       WHERE m.club_id = p_club_id
         AND private.club_subject_visible(v_caller, m.user_id)));
  IF v_is_mod THEN
    v_result := v_result || jsonb_build_object(
      'requests', (
        SELECT coalesce(jsonb_agg(private.club_person(r.user_id) || jsonb_build_object('created_at', r.created_at)
                                  ORDER BY r.created_at), '[]'::jsonb)
          FROM public.club_join_requests AS r
         WHERE r.club_id = p_club_id AND r.kind = 'request'
           AND private.club_subject_visible(v_caller, r.user_id)),
      'invites', (
        SELECT coalesce(jsonb_agg(private.club_person(r.user_id) || jsonb_build_object('created_at', r.created_at)
                                  ORDER BY r.created_at), '[]'::jsonb)
          FROM public.club_join_requests AS r
         WHERE r.club_id = p_club_id AND r.kind = 'invite'
           AND private.club_subject_visible(v_caller, r.user_id)),
      'bans', (
        SELECT coalesce(jsonb_agg(private.club_person(b.user_id) || jsonb_build_object('created_at', b.created_at)
                                  ORDER BY b.created_at DESC), '[]'::jsonb)
          FROM public.club_bans AS b
         WHERE b.club_id = p_club_id),
      'log', (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'action', l.action,
                 'created_at', l.created_at,
                 'actor', CASE WHEN l.actor_id IS NOT NULL THEN private.club_person(l.actor_id) END,
                 'target', CASE WHEN l.target_user_id IS NOT NULL THEN private.club_person(l.target_user_id) END)
                 ORDER BY l.created_at DESC, l.id DESC), '[]'::jsonb)
          FROM (SELECT * FROM public.club_audit_log AS a WHERE a.club_id = p_club_id
                 ORDER BY a.created_at DESC, a.id DESC LIMIT 50) AS l));
  END IF;
  RETURN v_result;
END;
$function$;

-- ===========================================================================
-- App RPCs: clubs and membership
-- ===========================================================================
CREATE FUNCTION public.create_club(p_name text, p_description text DEFAULT '', p_visibility text DEFAULT 'public')
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_name text := private.club_clean_text(p_name);
  v_description text := private.club_clean_body(p_description);
  v_club uuid;
BEGIN
  IF private.club_user_is_remote(v_caller) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Your social features are paused.' USING ERRCODE = '42501', HINT = 'club_suspended';
  END IF;
  IF coalesce(p_visibility, '') NOT IN ('public', 'private') THEN
    RAISE EXCEPTION 'Unknown visibility.' USING ERRCODE = '22023', HINT = 'club_invalid';
  END IF;
  PERFORM private.club_check_text(v_name, v_description);
  -- Serialise this person's creations so the limits hold.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('club_create:' || v_caller::text, 0));
  IF (SELECT count(*) FROM public.club_members AS m WHERE m.user_id = v_caller AND m.role = 'owner') >= 5 THEN
    RAISE EXCEPTION 'You own the most clubs allowed.' USING ERRCODE = '54000', HINT = 'club_owner_limit';
  END IF;
  IF (SELECT count(*) FROM public.clubs AS c
       WHERE c.created_by = v_caller AND c.created_at > pg_catalog.now() - interval '1 day') >= 3 THEN
    RAISE EXCEPTION 'Too many new clubs today.' USING ERRCODE = '54000', HINT = 'club_create_rate';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs AS c WHERE c.name_key = pg_catalog.lower(v_name)) THEN
    RAISE EXCEPTION 'That club name is taken.' USING ERRCODE = '23505', HINT = 'club_name_taken';
  END IF;
  INSERT INTO public.clubs (name, description, visibility, created_by)
  VALUES (v_name, v_description, p_visibility, v_caller)
  RETURNING id INTO v_club;
  PERFORM private.club_add_member(v_club, v_caller, 'owner', false);
  PERFORM private.club_log(v_club, v_caller, 'club_created', NULL, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club', private.club_summary(v_club, v_caller));
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'That club name is taken.' USING ERRCODE = '23505', HINT = 'club_name_taken';
END;
$function$;

-- Owner only. Null arguments keep the current value.
CREATE FUNCTION public.update_club(
  p_club_id uuid, p_name text DEFAULT NULL, p_description text DEFAULT NULL,
  p_visibility text DEFAULT NULL, p_rotate_invite_code boolean DEFAULT false)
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
  v_name text;
  v_description text;
BEGIN
  SELECT * INTO v_club FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  v_name := CASE WHEN p_name IS NULL THEN v_club.name ELSE private.club_clean_text(p_name) END;
  v_description := CASE WHEN p_description IS NULL THEN v_club.description ELSE private.club_clean_body(p_description) END;
  IF p_visibility IS NOT NULL AND p_visibility NOT IN ('public', 'private') THEN
    RAISE EXCEPTION 'Unknown visibility.' USING ERRCODE = '22023', HINT = 'club_invalid';
  END IF;
  IF v_name <> v_club.name OR v_description <> v_club.description THEN
    PERFORM private.club_check_text(v_name, v_description);
  END IF;
  IF pg_catalog.lower(v_name) <> v_club.name_key
     AND EXISTS (SELECT 1 FROM public.clubs AS c WHERE c.name_key = pg_catalog.lower(v_name)) THEN
    RAISE EXCEPTION 'That club name is taken.' USING ERRCODE = '23505', HINT = 'club_name_taken';
  END IF;
  UPDATE public.clubs AS c
     SET name = v_name,
         description = v_description,
         visibility = coalesce(p_visibility, c.visibility),
         invite_code = CASE WHEN coalesce(p_rotate_invite_code, false)
                            THEN pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 12))
                            ELSE c.invite_code END,
         updated_at = pg_catalog.now()
   WHERE c.id = p_club_id;
  PERFORM private.club_log(p_club_id, v_caller, 'club_updated', NULL, NULL,
    jsonb_build_object('name_changed', v_name <> v_club.name,
                       'description_changed', v_description <> v_club.description,
                       'visibility', coalesce(p_visibility, v_club.visibility),
                       'invite_code_rotated', coalesce(p_rotate_invite_code, false)));
  RETURN jsonb_build_object('schema_version', 1, 'club', private.club_summary(p_club_id, v_caller));
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'That club name is taken.' USING ERRCODE = '23505', HINT = 'club_name_taken';
END;
$function$;

-- Owner only; also allowed when Saker moderators removed the club.
CREATE FUNCTION public.delete_club(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
BEGIN
  IF private.club_role(p_club_id, v_caller) IS DISTINCT FROM 'owner' THEN
    IF private.club_role(p_club_id, v_caller) IS NOT NULL THEN
      RAISE EXCEPTION 'Only the owner can delete the club.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
    END IF;
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  DELETE FROM public.clubs AS c WHERE c.id = p_club_id;
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'deleted', true);
END;
$function$;

-- Join a public club, accept an invite, or (private club, with its invite code) ask to join.
-- p_share_activity is the consent to count the caller's activity in this club.
CREATE FUNCTION public.join_club(p_club_id uuid, p_invite_code text DEFAULT NULL, p_share_activity boolean DEFAULT false)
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
  IF private.club_user_is_remote(v_caller) THEN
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

-- Withdraw the caller's own request, or decline an invite.
CREATE FUNCTION public.withdraw_club_request(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_kind text;
BEGIN
  DELETE FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = v_caller
  RETURNING r.kind INTO v_kind;
  IF v_kind = 'invite' THEN
    PERFORM private.club_log(p_club_id, v_caller, 'invite_declined', v_caller, NULL, '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'withdrawn', v_kind IS NOT NULL);
END;
$function$;

-- Leave a club. The owner must hand the club to someone else first (or delete it).
CREATE FUNCTION public.leave_club(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_role(p_club_id, v_caller);
BEGIN
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Not a member.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  IF v_role = 'owner' THEN
    RAISE EXCEPTION 'Transfer the club before leaving.' USING ERRCODE = '55000', HINT = 'club_owner_must_transfer';
  END IF;
  DELETE FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = v_caller;
  PERFORM private.club_log(p_club_id, v_caller, 'left', v_caller, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'left', true);
END;
$function$;

-- The caller's own switches in a club. Null keeps the current value.
CREATE FUNCTION public.set_club_membership(
  p_club_id uuid, p_share_activity boolean DEFAULT NULL, p_hide_from_leaderboard boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator', 'member']);
  v_row public.club_members%ROWTYPE;
BEGIN
  UPDATE public.club_members AS m
     SET share_activity = coalesce(p_share_activity, m.share_activity),
         hide_from_leaderboard = coalesce(p_hide_from_leaderboard, m.hide_from_leaderboard),
         updated_at = pg_catalog.now()
   WHERE m.club_id = p_club_id AND m.user_id = v_caller
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'role', v_role,
                            'share_activity', v_row.share_activity,
                            'hide_from_leaderboard', v_row.hide_from_leaderboard);
END;
$function$;

-- Owner or moderator: invite someone on this server by username.
CREATE FUNCTION public.invite_to_club(p_club_id uuid, p_username text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_target uuid;
BEGIN
  SELECT p.id INTO v_target FROM public.user_profiles AS p
   WHERE pg_catalog.lower(p.username) = pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, '')))
     AND pg_catalog.btrim(coalesce(p_username, '')) <> '';
  IF v_target IS NULL OR v_target = v_caller
     OR NOT private.club_subject_visible(v_caller, v_target)
     OR private.club_user_is_remote(v_target) THEN
    RAISE EXCEPTION 'No one with that username can be invited.' USING ERRCODE = 'P0002', HINT = 'club_user_not_found';
  END IF;
  IF private.club_role(p_club_id, v_target) IS NOT NULL THEN
    RAISE EXCEPTION 'Already a member.' USING ERRCODE = '55000', HINT = 'club_already_member';
  END IF;
  IF (SELECT count(*) FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.kind = 'invite') >= 100 THEN
    RAISE EXCEPTION 'Too many open invites.' USING ERRCODE = '54000', HINT = 'club_invite_limit';
  END IF;
  IF (SELECT count(*) FROM public.club_audit_log AS a
       WHERE a.club_id = p_club_id AND a.action = 'invited'
         AND a.created_at > pg_catalog.now() - interval '1 day') >= 30 THEN
    RAISE EXCEPTION 'Too many invites today.' USING ERRCODE = '54000', HINT = 'club_invite_rate';
  END IF;
  -- An invite lifts a ban; an open request becomes an approved invite.
  DELETE FROM public.club_bans AS b WHERE b.club_id = p_club_id AND b.user_id = v_target;
  INSERT INTO public.club_join_requests (club_id, user_id, kind, invited_by)
  VALUES (p_club_id, v_target, 'invite', v_caller)
  ON CONFLICT (club_id, user_id) DO UPDATE SET kind = 'invite', invited_by = excluded.invited_by;
  PERFORM private.club_log(p_club_id, v_caller, 'invited', v_target, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'invited', private.club_person(v_target));
END;
$function$;

-- Owner or moderator: approve or decline a request; can also withdraw an open invite (p_approve false).
CREATE FUNCTION public.decide_club_request(p_club_id uuid, p_user_id uuid, p_approve boolean)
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
    IF private.saker_account_hidden_from_others(p_user_id) OR private.club_user_is_remote(p_user_id) THEN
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

-- Owner only: make a member a moderator or a moderator a member.
CREATE FUNCTION public.set_club_member_role(p_club_id uuid, p_user_id uuid, p_role text)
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

-- Owner only: hand the club to another member. The previous owner stays as a moderator.
CREATE FUNCTION public.transfer_club_ownership(p_club_id uuid, p_user_id uuid)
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

-- Owner or moderator, on someone with a lower role: mute (p_mute_hours, 1 to 720), unmute,
-- remove, ban (remove and keep out) or unban.
CREATE FUNCTION public.moderate_club_member(
  p_club_id uuid, p_user_id uuid, p_action text, p_mute_hours integer DEFAULT 24)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_target_role text := private.club_role(p_club_id, p_user_id);
BEGIN
  IF coalesce(p_action, '') NOT IN ('mute', 'unmute', 'remove', 'ban', 'unban') THEN
    RAISE EXCEPTION 'Unknown action.' USING ERRCODE = '22023', HINT = 'club_invalid';
  END IF;
  IF p_action = 'unban' THEN
    -- A moderator cannot lift a ban the owner made (or one whose author left the club).
    IF v_role <> 'owner' AND EXISTS (
         SELECT 1 FROM public.club_bans AS b
          WHERE b.club_id = p_club_id AND b.user_id = p_user_id
            AND (b.banned_by IS NULL
                 OR coalesce(private.club_role(p_club_id, b.banned_by), '') NOT IN ('moderator'))) THEN
      RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
    END IF;
    DELETE FROM public.club_bans AS b WHERE b.club_id = p_club_id AND b.user_id = p_user_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Not banned.' USING ERRCODE = 'P0002', HINT = 'club_member_not_found';
    END IF;
    PERFORM private.club_log(p_club_id, v_caller, 'unbanned', p_user_id, NULL, '{}'::jsonb);
    RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'user_id', p_user_id, 'action', p_action);
  END IF;
  IF p_action = 'ban' AND v_target_role IS NULL THEN
    -- Ban someone who is not (or no longer) a member, for example after a spam request.
    IF NOT EXISTS (SELECT 1 FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = p_user_id) THEN
      RAISE EXCEPTION 'Not a member.' USING ERRCODE = 'P0002', HINT = 'club_member_not_found';
    END IF;
  ELSIF v_target_role IS NULL OR NOT private.club_subject_visible(v_caller, p_user_id) THEN
    RAISE EXCEPTION 'Not a member.' USING ERRCODE = 'P0002', HINT = 'club_member_not_found';
  END IF;
  IF p_user_id = v_caller OR private.club_role_rank(v_target_role) >= private.club_role_rank(v_role) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  IF p_action = 'mute' THEN
    IF p_mute_hours IS NULL OR p_mute_hours NOT BETWEEN 1 AND 720 THEN
      RAISE EXCEPTION 'Mute for 1 hour to 30 days.' USING ERRCODE = '22023', HINT = 'club_invalid';
    END IF;
    UPDATE public.club_members AS m
       SET muted_until = pg_catalog.now() + pg_catalog.make_interval(hours => p_mute_hours), updated_at = pg_catalog.now()
     WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  ELSIF p_action = 'unmute' THEN
    UPDATE public.club_members AS m SET muted_until = NULL, updated_at = pg_catalog.now()
     WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
  ELSE
    DELETE FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = p_user_id;
    DELETE FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.user_id = p_user_id;
    IF p_action = 'ban' THEN
      INSERT INTO public.club_bans (club_id, user_id, banned_by) VALUES (p_club_id, p_user_id, v_caller)
      ON CONFLICT (club_id, user_id) DO NOTHING;
    END IF;
  END IF;
  PERFORM private.club_log(p_club_id, v_caller,
    CASE p_action WHEN 'mute' THEN 'muted' WHEN 'unmute' THEN 'unmuted' WHEN 'remove' THEN 'removed' ELSE 'banned' END,
    p_user_id, NULL,
    CASE WHEN p_action = 'mute' THEN jsonb_build_object('hours', p_mute_hours) ELSE '{}'::jsonb END);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'user_id', p_user_id, 'action', p_action);
END;
$function$;

-- ===========================================================================
-- App RPCs: posts
-- ===========================================================================
CREATE FUNCTION public.create_club_post(p_club_id uuid, p_body text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator', 'member']);
  v_body text := private.club_clean_body(p_body);
  v_id uuid;
BEGIN
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Your social features are paused.' USING ERRCODE = '42501', HINT = 'club_suspended';
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members AS m
              WHERE m.club_id = p_club_id AND m.user_id = v_caller AND m.muted_until > pg_catalog.now()) THEN
    RAISE EXCEPTION 'You are muted in this club.' USING ERRCODE = '42501', HINT = 'club_muted';
  END IF;
  IF char_length(v_body) < 1 THEN
    RAISE EXCEPTION 'Write something first.' USING ERRCODE = '22023', HINT = 'club_post_empty';
  END IF;
  IF char_length(v_body) > 2000 THEN
    RAISE EXCEPTION 'Post is too long.' USING ERRCODE = '22023', HINT = 'club_post_too_long';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('club_post:' || v_caller::text, 0));
  IF (SELECT count(*) FROM public.club_posts AS p
       WHERE p.author_id = v_caller AND p.created_at > pg_catalog.now() - interval '5 minutes') >= 5
     OR (SELECT count(*) FROM public.club_posts AS p
          WHERE p.author_id = v_caller AND p.created_at > pg_catalog.now() - interval '1 day') >= 60 THEN
    RAISE EXCEPTION 'Posting too fast.' USING ERRCODE = '54000', HINT = 'club_post_rate';
  END IF;
  INSERT INTO public.club_posts (club_id, author_id, body) VALUES (p_club_id, v_caller, v_body)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('schema_version', 1, 'post',
    private.club_person(v_caller) || jsonb_build_object(
      'id', v_id, 'body', v_body, 'created_at', pg_catalog.now(), 'is_mine', true,
      'author_role', v_role, 'can_remove', true));
END;
$function$;

-- The author deletes their post (its text is blanked); an owner or moderator removes someone
-- else's (lower role), which keeps the text for review and writes the club audit log.
CREATE FUNCTION public.delete_club_post(p_post_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_post public.club_posts%ROWTYPE;
  v_role text;
BEGIN
  SELECT * INTO v_post FROM public.club_posts AS p
   WHERE p.id = p_post_id AND p.deleted_at IS NULL AND p.removed_at IS NULL FOR UPDATE;
  IF v_post.id IS NULL THEN
    RAISE EXCEPTION 'Post not found.' USING ERRCODE = 'P0002', HINT = 'club_post_not_found';
  END IF;
  IF v_post.author_id = v_caller THEN
    -- A post Saker hid stays as it is (the text is moderation evidence); it is already gone
    -- for everyone else.
    IF v_post.moderation_hidden THEN
      RAISE EXCEPTION 'Post not found.' USING ERRCODE = 'P0002', HINT = 'club_post_not_found';
    END IF;
    UPDATE public.club_posts AS p SET body = '', deleted_at = pg_catalog.now() WHERE p.id = p_post_id;
    RETURN jsonb_build_object('schema_version', 1, 'post_id', p_post_id, 'deleted', true);
  END IF;
  v_role := private.club_require_role(v_post.club_id, v_caller, ARRAY['owner', 'moderator']);
  IF v_post.moderation_hidden OR NOT private.club_subject_visible(v_caller, v_post.author_id) THEN
    RAISE EXCEPTION 'Post not found.' USING ERRCODE = 'P0002', HINT = 'club_post_not_found';
  END IF;
  IF private.club_role_rank(private.club_role(v_post.club_id, v_post.author_id)) >= private.club_role_rank(v_role) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  UPDATE public.club_posts AS p SET removed_at = pg_catalog.now(), removed_by = v_caller WHERE p.id = p_post_id;
  PERFORM private.club_log(v_post.club_id, v_caller, 'post_removed', v_post.author_id, p_post_id, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'post_id', p_post_id, 'removed', true);
END;
$function$;

-- ===========================================================================
-- App RPCs: club challenges and goal
-- ===========================================================================
CREATE FUNCTION public.create_club_challenge(
  p_club_id uuid, p_kind text, p_metric text, p_sport text, p_target numeric, p_period_start date)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_id uuid;
BEGIN
  IF coalesce(p_kind, '') NOT IN ('challenge', 'goal')
     OR coalesce(p_metric, '') NOT IN ('distance', 'active_minutes', 'lifting_sessions', 'food_log_days')
     OR (p_metric = 'distance') <> (p_sport IS NOT NULL)
     OR (p_sport IS NOT NULL AND p_sport NOT IN ('run', 'ride', 'walk', 'swim'))
     OR p_target IS NULL OR p_target <= 0
     OR p_target > (CASE WHEN p_kind = 'goal' THEN 100000000 ELSE 10000000 END) THEN
    RAISE EXCEPTION 'Check the challenge.' USING ERRCODE = '22023', HINT = 'club_challenge_invalid';
  END IF;
  IF p_metric = 'food_log_days' AND p_kind = 'challenge' AND p_target > 31 THEN
    RAISE EXCEPTION 'A month has at most 31 days.' USING ERRCODE = '22023', HINT = 'club_challenge_invalid';
  END IF;
  IF NOT private.challenge_period_is_current(p_period_start) THEN
    RAISE EXCEPTION 'Only the current month.' USING ERRCODE = '22023', HINT = 'club_month_not_current';
  END IF;
  PERFORM 1 FROM public.clubs AS c WHERE c.id = p_club_id FOR UPDATE;
  IF p_kind = 'goal' AND EXISTS (SELECT 1 FROM public.club_challenges AS cc
                                  WHERE cc.club_id = p_club_id AND cc.period_start = p_period_start AND cc.kind = 'goal') THEN
    RAISE EXCEPTION 'The club already has a goal this month.' USING ERRCODE = '54000', HINT = 'club_goal_exists';
  END IF;
  IF p_kind = 'challenge' AND (SELECT count(*) FROM public.club_challenges AS cc
                                WHERE cc.club_id = p_club_id AND cc.period_start = p_period_start
                                  AND cc.kind = 'challenge') >= 10 THEN
    RAISE EXCEPTION 'Too many challenges this month.' USING ERRCODE = '54000', HINT = 'club_challenge_limit';
  END IF;
  INSERT INTO public.club_challenges (club_id, kind, metric, sport, target, period_start, created_by)
  VALUES (p_club_id, p_kind, p_metric, p_sport, p_target, p_period_start, v_caller)
  RETURNING id INTO v_id;
  PERFORM private.club_log(p_club_id, v_caller, CASE p_kind WHEN 'goal' THEN 'goal_created' ELSE 'challenge_created' END,
                           NULL, NULL, jsonb_build_object('challenge_id', v_id, 'metric', p_metric,
                                                          'sport', p_sport, 'target', p_target));
  RETURN jsonb_build_object('schema_version', 1, 'challenge_id', v_id);
END;
$function$;

CREATE FUNCTION public.delete_club_challenge(p_challenge_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_challenge public.club_challenges%ROWTYPE;
  v_role text;
BEGIN
  SELECT * INTO v_challenge FROM public.club_challenges AS cc WHERE cc.id = p_challenge_id;
  IF v_challenge.id IS NULL THEN
    RAISE EXCEPTION 'Challenge not found.' USING ERRCODE = 'P0002', HINT = 'club_challenge_not_found';
  END IF;
  v_role := private.club_require_role(v_challenge.club_id, v_caller, ARRAY['owner', 'moderator']);
  DELETE FROM public.club_challenges AS cc WHERE cc.id = p_challenge_id;
  PERFORM private.club_log(v_challenge.club_id, v_caller,
    CASE v_challenge.kind WHEN 'goal' THEN 'goal_deleted' ELSE 'challenge_deleted' END, NULL, NULL,
    jsonb_build_object('challenge_id', p_challenge_id));
  RETURN jsonb_build_object('schema_version', 1, 'challenge_id', p_challenge_id, 'deleted', true);
END;
$function$;

-- ===========================================================================
-- Function ACLs
-- ===========================================================================
DO $acl$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname IN ('club_directory', 'my_clubs', 'club_preview', 'get_club', 'get_club_posts',
                                'get_club_members', 'create_club', 'update_club', 'delete_club', 'join_club',
                                'withdraw_club_request', 'leave_club', 'set_club_membership', 'invite_to_club',
                                'decide_club_request', 'set_club_member_role', 'transfer_club_ownership',
                                'moderate_club_member', 'create_club_post', 'delete_club_post',
                                'create_club_challenge', 'delete_club_challenge') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f);
    EXECUTE format('COMMENT ON FUNCTION %s IS %L', f,
                   'Clubs v1 (20261212140000_clubs.sql): authenticated only, caller and club role checked.');
  END LOOP;
END $acl$;

COMMIT;

NOTIFY pgrst, 'reload schema';
