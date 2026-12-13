-- Blocked-word filter: usernames, a list that ships with the code, and text
-- that arrives from other servers (App Store guideline 1.2).
--
-- Before this migration public._check_vulgarity (latest:
-- 20261114130200_social_content_caps.sql) already refused posts, comments,
-- display names, bios and food names that contain a word from
-- public.banned_words. Three gaps are closed here:
--
-- 1. The list was never written by a migration: production had 10 words added
--    by hand, and a new or self-hosted database had none, so the filter did
--    nothing there. The words are now inserted here (existing rows are kept;
--    an operator may add or remove rows afterwards, and removed rows are not
--    put back unless this file is replayed on an empty ledger). The list is
--    slurs and direct self-harm abuse only; ordinary swearing is allowed.
--    Words that are also food or sport terms are left out on purpose, because
--    the same list guards food names.
--
-- 2. Usernames were not checked. A username is [a-z0-9_]{3,24}, so the word
--    rule (whole words) is applied to the parts between underscores and
--    digits, and words of six letters or more are also refused anywhere in
--    the name, with the usual digit-for-letter swaps undone. As for display
--    names, only a changed username is checked, and rows written by the
--    sign-up trigger are never refused.
--
-- 3. Text from other servers:
--      * a post another server sends (saker_fed.posts) is not stored when its
--        text contains a blocked word, and comments on it that do are dropped;
--      * a display name another server sends for a followed account
--        (saker_fed.accounts) is blanked, so the handle is shown instead;
--      * a follow from a person whose handle is a blocked word is refused
--        (saker_fed.remote_people; api_worker_verified drops the request).
--    Comments from other servers on posts here already pass through
--    public.add_comment and the post_comments trigger.
--
-- A word now also matches with a plural "s". The refusal keeps the message
-- 'Entry contains prohibited language.' (P0001), which app builds map to
-- product copy. No existing row is changed or rechecked.
BEGIN;
SET LOCAL lock_timeout = '10s';

INSERT INTO public.banned_words (word) VALUES
  ('chink'), ('cunt'), ('faggot'), ('kike'), ('nigga'), ('nigger'),
  ('retard'), ('spic'), ('tranny'), ('wetback'),
  ('chinaman'), ('chinky'), ('fag'), ('faggit'), ('faggy'), ('gook'),
  ('heil hitler'), ('jigaboo'), ('kill yourself'), ('kyke'), ('kys'),
  ('mongoloid'), ('n1gga'), ('n1gger'), ('niggaz'), ('nigguh'), ('nigglet'),
  ('niglet'), ('raghead'), ('retarded'), ('sandnigger'), ('shemale'),
  ('spick'), ('towelhead'), ('trannie'), ('zipperhead')
ON CONFLICT (word) DO NOTHING;

-- True when the text contains a blocked word as a whole word (or its plural).
CREATE OR REPLACE FUNCTION public._has_banned_word(p_text text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT p_text IS NOT NULL
     AND pg_catalog.btrim(p_text) <> ''
     AND EXISTS (
       SELECT 1 FROM public.banned_words bw
        WHERE pg_catalog.lower(p_text)
              ~ ('\m' || pg_catalog.replace(pg_catalog.lower(bw.word), ' ', '\s+') || 's?\M')
     );
$$;

-- True when a username contains a blocked word: as one of its parts, or (for
-- single words of six letters or more) anywhere in it.
CREATE OR REPLACE FUNCTION public._username_has_banned_word(p_username text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH u AS (
    SELECT pg_catalog.lower(p_username) AS raw,
           pg_catalog.replace(pg_catalog.lower(p_username), '_', '') AS joined
  )
  SELECT p_username IS NOT NULL
     AND (
       public._has_banned_word(
         pg_catalog.regexp_replace(u.raw, '[^a-z]+', ' ', 'g'))
       OR EXISTS (
         SELECT 1 FROM public.banned_words bw
          WHERE pg_catalog.char_length(bw.word) >= 6
            AND bw.word !~ '\s'
            AND (pg_catalog.strpos(u.joined, pg_catalog.lower(bw.word)) > 0
              OR pg_catalog.strpos(
                   pg_catalog.translate(u.joined, '01345', 'oieas'),
                   pg_catalog.lower(bw.word)) > 0)
       )
     )
    FROM u;
$$;

REVOKE ALL ON FUNCTION public._has_banned_word(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._username_has_banned_word(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._check_vulgarity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _text_to_check TEXT;
  _old_display_name TEXT;
  _old_bio TEXT;
  _old_username TEXT;
  _had_row BOOLEAN;
BEGIN
  -- Build the text to check based on table
  IF TG_TABLE_NAME = 'food_cache' THEN
    _text_to_check := COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.brand, '');
  ELSIF TG_TABLE_NAME = 'user_posts' THEN
    _text_to_check := COALESCE(NEW.caption, '') || ' ' || COALESCE(NEW.title, '');
  ELSIF TG_TABLE_NAME = 'custom_foods' THEN
    _text_to_check := COALESCE(NEW.food_name, '') || ' ' || COALESCE(NEW.brand, '');
  ELSIF TG_TABLE_NAME = 'post_comments' THEN
    IF TG_OP = 'UPDATE' AND NEW.body IS NOT DISTINCT FROM OLD.body THEN
      RETURN NEW;
    END IF;
    _text_to_check := COALESCE(NEW.body, '');
  ELSIF TG_TABLE_NAME = 'user_profiles' THEN
    -- Rows written by another trigger (sign-up) are never refused here.
    IF pg_trigger_depth() > 1 THEN
      RETURN NEW;
    END IF;
    -- An upsert (INSERT ... ON CONFLICT DO UPDATE, as the app saves its
    -- profile) fires this as an INSERT even when the row exists: compare
    -- with the stored row so unchanged text is never refused.
    IF TG_OP = 'INSERT' THEN
      SELECT p.display_name, p.bio, p.username
        INTO _old_display_name, _old_bio, _old_username
        FROM public.user_profiles p
       WHERE p.id = NEW.id;
      _had_row := FOUND;
    ELSE
      _old_display_name := OLD.display_name;
      _old_bio := OLD.bio;
      _old_username := OLD.username;
      _had_row := true;
    END IF;
    IF (NOT _had_row OR NEW.username IS DISTINCT FROM _old_username)
       AND public._username_has_banned_word(NEW.username) THEN
      RAISE EXCEPTION 'Entry contains prohibited language.';
    END IF;
    _text_to_check := '';
    IF NOT _had_row OR NEW.display_name IS DISTINCT FROM _old_display_name THEN
      _text_to_check := _text_to_check || ' ' || COALESCE(NEW.display_name, '');
    END IF;
    IF NOT _had_row OR NEW.bio IS DISTINCT FROM _old_bio THEN
      _text_to_check := _text_to_check || ' ' || COALESCE(NEW.bio, '');
    END IF;
  ELSE
    RETURN NEW;
  END IF;

  IF public._has_banned_word(_text_to_check) THEN
    RAISE EXCEPTION 'Entry contains prohibited language.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vulgarity_user_profiles ON public.user_profiles;
CREATE TRIGGER trg_vulgarity_user_profiles
  BEFORE INSERT OR UPDATE OF display_name, bio, username ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public._check_vulgarity();

-- ── Text from other servers ──────────────────────────────────────────────────

-- A post with a blocked word is not stored; comments on it with one are dropped.
CREATE OR REPLACE FUNCTION saker_fed.filter_post() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public._has_banned_word((NEW.card - 'comments')::text) THEN
    RETURN NULL;
  END IF;
  IF pg_catalog.jsonb_typeof(NEW.card -> 'comments') = 'array'
     AND public._has_banned_word((NEW.card -> 'comments')::text) THEN
    NEW.card := pg_catalog.jsonb_set(NEW.card, '{comments}', coalesce((
      SELECT pg_catalog.jsonb_agg(c.value ORDER BY c.n)
        FROM pg_catalog.jsonb_array_elements(NEW.card -> 'comments')
             WITH ORDINALITY AS c (value, n)
       WHERE NOT public._has_banned_word(c.value::text)
    ), '[]'::jsonb));
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS filter_post ON saker_fed.posts;
CREATE TRIGGER filter_post
  BEFORE INSERT OR UPDATE OF card ON saker_fed.posts
  FOR EACH ROW EXECUTE FUNCTION saker_fed.filter_post();

-- A followed account's display name with a blocked word is not kept; the app
-- shows the handle instead.
CREATE OR REPLACE FUNCTION saker_fed.filter_account_name() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public._has_banned_word(NEW.display_name) THEN
    NEW.display_name := NULL;
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS filter_account_name ON saker_fed.accounts;
CREATE TRIGGER filter_account_name
  BEFORE INSERT OR UPDATE OF display_name ON saker_fed.accounts
  FOR EACH ROW EXECUTE FUNCTION saker_fed.filter_account_name();

-- A person on another server whose handle is a blocked word cannot follow
-- anyone here. saker_fed.api_worker_verified treats the refusal like any
-- other follow that is not possible: the request ends and nothing is kept.
CREATE OR REPLACE FUNCTION saker_fed.refuse_banned_handle() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public._username_has_banned_word(NEW.username) THEN
    RAISE EXCEPTION 'Entry contains prohibited language.';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS refuse_banned_handle ON saker_fed.remote_people;
CREATE TRIGGER refuse_banned_handle
  BEFORE INSERT OR UPDATE OF username ON saker_fed.remote_people
  FOR EACH ROW EXECUTE FUNCTION saker_fed.refuse_banned_handle();

REVOKE ALL ON FUNCTION saker_fed.filter_post() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION saker_fed.filter_account_name() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION saker_fed.refuse_banned_handle() FROM PUBLIC, anon, authenticated;

COMMIT;
