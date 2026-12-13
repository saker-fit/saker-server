-- Forward only: an optional author-written title on every post.
--
-- user_posts.title is NULL unless the author typed one; the app then shows
-- the title each post type shows today (workout name or "Strength Training",
-- activity name or type, "Daily Baseline", passport event name). Editing a
-- post title never renames the linked workout or activity.
--
-- update_post_text(target_post_id, new_title, new_caption) edits both at
-- once. update_post_caption, create_workout_post and create_activity_post
-- keep their signatures: a defaulted title parameter on them would create an
-- ambiguous PostgREST overload for older app builds.
--
-- The banned-word trigger (_check_vulgarity) now checks the title together
-- with the caption.
--
-- Additive: older clients never select or write the column. Table grants and
-- the owner-only user_posts RLS already cover it.
BEGIN;

ALTER TABLE public.user_posts
  ADD COLUMN IF NOT EXISTS title text;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.user_posts'::regclass
       AND conname = 'user_posts_title_length'
  ) THEN
    ALTER TABLE public.user_posts
      ADD CONSTRAINT user_posts_title_length
      CHECK (title IS NULL OR char_length(btrim(title)) BETWEEN 1 AND 80);
  END IF;
END
$constraint$;

COMMENT ON COLUMN public.user_posts.title IS
  'Optional author-written post title (1-80 characters after trimming). NULL means the app shows the post type''s default title.';

-- ---------------------------------------------------------------------------
-- Banned words: same function as the baseline, with the title added to the
-- user_posts text.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._check_vulgarity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _text_to_check TEXT;
  _found BOOLEAN;
BEGIN
  -- Build the text to check based on table
  IF TG_TABLE_NAME = 'food_cache' THEN
    _text_to_check := COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.brand, '');
  ELSIF TG_TABLE_NAME = 'user_posts' THEN
    _text_to_check := COALESCE(NEW.caption, '') || ' ' || COALESCE(NEW.title, '');
  ELSIF TG_TABLE_NAME = 'custom_foods' THEN
    _text_to_check := COALESCE(NEW.food_name, '') || ' ' || COALESCE(NEW.brand, '');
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

REVOKE ALL ON FUNCTION public._check_vulgarity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._check_vulgarity() TO service_role;

-- ---------------------------------------------------------------------------
-- update_post_text
-- ---------------------------------------------------------------------------
-- Ownership mirrors update_post_caption (only the author's own row is
-- written; moderation-hidden posts stay editable by their author), but a
-- missing, deleted or someone else's post is an error instead of a silent
-- no-op so the app can tell the author the edit did not save. The caption is
-- stored exactly as sent, as update_post_caption does.
CREATE OR REPLACE FUNCTION public.update_post_text(
  target_post_id uuid,
  new_title text,
  new_caption text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _owner uuid;
  _deleted boolean;
  _title text := NULLIF(btrim(COALESCE(new_title, '')), '');
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF target_post_id IS NULL THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  IF _title IS NOT NULL AND char_length(_title) > 80 THEN
    RAISE EXCEPTION 'Title must be 80 characters or less'
      USING ERRCODE = '22023';
  END IF;

  SELECT up.user_id, up.deleted
    INTO _owner, _deleted
    FROM public.user_posts AS up
   WHERE up.id = target_post_id
   FOR UPDATE;

  IF NOT FOUND OR _owner IS DISTINCT FROM _caller THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(_deleted, false) THEN
    RAISE EXCEPTION 'Post not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.user_posts
     SET title = _title,
         caption = new_caption,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = _caller;
END;
$function$;

COMMENT ON FUNCTION public.update_post_text(uuid, text, text) IS
  'Author edits a live post''s title (blank stores NULL, max 80 characters) and caption together.';

REVOKE ALL ON FUNCTION public.update_post_text(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_post_text(uuid, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
