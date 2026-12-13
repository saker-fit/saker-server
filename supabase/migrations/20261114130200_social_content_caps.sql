-- Wave 2, package A, item D (audit P1-S4): caption length and banned words on
-- comments and profile text.
--
-- 1. user_posts.caption is at most 2,000 characters (char_length), as the
--    check constraint user_posts_caption_length. It applies to every insert
--    and update, including update_post_caption, update_post_text and the
--    create_*_post functions, without changing them. Production's longest
--    caption was 33 characters (read-only check, 2026-11-14); the
--    constraint is added NOT VALID and then validated.
--
-- 2. The banned-word trigger function public._check_vulgarity (latest:
--    20261113100100_user_posts_title.sql) also checks
--      * post_comments.body, on insert and when the body changes;
--      * user_profiles.display_name and user_profiles.bio, each only when its
--        value changes (or on the insert of a new row), so existing rows and
--        unrelated profile updates are never refused. An upsert of an
--        existing row (the app saves its profile that way) is compared with
--        the stored row.
--    Profile rows written by another trigger (pg_trigger_depth() > 1: the
--    auth.users sign-up trigger and its ON CONFLICT path) are not checked,
--    so a sign-up can never fail on this rule; the name is checked the next
--    time the user changes it. The existing food_cache, user_posts and
--    custom_foods branches are unchanged. The refusal keeps the existing
--    message 'Entry contains prohibited language.' (P0001), which app builds
--    already map to product copy.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.user_posts
  DROP CONSTRAINT IF EXISTS user_posts_caption_length;
ALTER TABLE public.user_posts
  ADD CONSTRAINT user_posts_caption_length
  CHECK (caption IS NULL OR char_length(caption) <= 2000)
  NOT VALID;
ALTER TABLE public.user_posts
  VALIDATE CONSTRAINT user_posts_caption_length;

COMMENT ON CONSTRAINT user_posts_caption_length ON public.user_posts IS
  'Post captions are at most 2,000 characters (char_length).';

CREATE OR REPLACE FUNCTION public._check_vulgarity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _text_to_check TEXT;
  _found BOOLEAN;
  _old_display_name TEXT;
  _old_bio TEXT;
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
      SELECT p.display_name, p.bio
        INTO _old_display_name, _old_bio
        FROM public.user_profiles p
       WHERE p.id = NEW.id;
      _had_row := FOUND;
    ELSE
      _old_display_name := OLD.display_name;
      _old_bio := OLD.bio;
      _had_row := true;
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

  -- Skip check if text is empty
  IF _text_to_check IS NULL OR trim(_text_to_check) = '' THEN
    RETURN NEW;
  END IF;

  -- Check against banned words using word-boundary regex
  SELECT EXISTS (
    SELECT 1 FROM banned_words bw
    WHERE lower(_text_to_check) ~* ('\m' || lower(bw.word) || '\M')
  ) INTO _found;

  IF _found THEN
    RAISE EXCEPTION 'Entry contains prohibited language.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vulgarity_post_comments ON public.post_comments;
CREATE TRIGGER trg_vulgarity_post_comments
  BEFORE INSERT OR UPDATE OF body ON public.post_comments
  FOR EACH ROW EXECUTE FUNCTION public._check_vulgarity();

DROP TRIGGER IF EXISTS trg_vulgarity_user_profiles ON public.user_profiles;
CREATE TRIGGER trg_vulgarity_user_profiles
  BEFORE INSERT OR UPDATE OF display_name, bio ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public._check_vulgarity();

COMMIT;

NOTIFY pgrst, 'reload schema';
