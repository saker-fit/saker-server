-- Forward only: two Daily Baseline post fixes.
--
-- (a) ensure_post(target_date) no longer recreates a daily post the author
--     deleted. It used to look only at live rows (deleted = false), so after
--     the author deleted a Daily Baseline post the next app launch's recap
--     call inserted a fresh one for the same date. Now a deleted daily row
--     for that user and date means "no post": the function returns NULL.
--     A live row is still returned as before, and a date with no row at all
--     still gets one.
--
-- (b) ensure_recap_post_if_enabled(target_date) also returns NULL (no post)
--     when the author turned the Social module off
--     (user_settings.social_enabled = false, 20261112140000), in addition to
--     the existing daily_recap_post_enabled switch.
--     ensure_yesterday_post_if_enabled() delegates to it, so the legacy entry
--     point follows the same rule without changes.
--
-- Bodies are the production baseline's with only those checks added;
-- signatures, SECURITY DEFINER, search_path and grants are unchanged.
BEGIN;

CREATE OR REPLACE FUNCTION public.ensure_post(target_date date)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _caller UUID := auth.uid();
  _post_id UUID;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Try to find existing daily post
  SELECT id INTO _post_id
    FROM user_posts
   WHERE user_id = _caller
     AND post_date = target_date
     AND post_type = 'daily'
     AND deleted = false;

  IF _post_id IS NOT NULL THEN
    RETURN _post_id;
  END IF;

  -- The author deleted this date's daily post: do not bring it back.
  IF EXISTS (
    SELECT 1
      FROM user_posts
     WHERE user_id = _caller
       AND post_date = target_date
       AND post_type = 'daily'
       AND deleted = true
  ) THEN
    RETURN NULL;
  END IF;

  -- Insert new daily post
  INSERT INTO user_posts (user_id, post_date, post_type)
  VALUES (_caller, target_date, 'daily')
  ON CONFLICT (user_id, post_date) WHERE post_type = 'daily' AND deleted = false
  DO NOTHING;

  SELECT id INTO _post_id
    FROM user_posts
   WHERE user_id = _caller
     AND post_date = target_date
     AND post_type = 'daily'
     AND deleted = false;

  RETURN _post_id;
END;
$$;

COMMENT ON FUNCTION public.ensure_post(date) IS
  'Returns the caller''s live daily post for the date, creating it unless the caller already deleted that date''s daily post (then NULL).';

CREATE OR REPLACE FUNCTION public.ensure_recap_post_if_enabled(target_date date)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _caller UUID := auth.uid();
  _enabled BOOLEAN := false;
  _server_today DATE := (now() AT TIME ZONE 'UTC')::date;
  _post_id UUID;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF target_date IS NULL THEN
    RAISE EXCEPTION 'target_date is required';
  END IF;

  -- Client-local yesterday can be one date ahead/behind UTC near the date line,
  -- but auto recap creation should never reach arbitrarily far back or forward.
  IF target_date < (_server_today - 7) OR target_date > (_server_today + 1) THEN
    RAISE EXCEPTION 'target_date is outside the allowed recap window';
  END IF;

  -- Recaps need both the recap switch and the Social module.
  SELECT COALESCE(us.daily_recap_post_enabled, false)
         AND COALESCE(us.social_enabled, true)
    INTO _enabled
    FROM public.user_settings us
   WHERE us.id = _caller;

  IF NOT COALESCE(_enabled, false) THEN
    RETURN NULL;
  END IF;

  _post_id := public.ensure_post(target_date);
  RETURN _post_id;
END;
$$;

COMMENT ON FUNCTION public.ensure_recap_post_if_enabled(date) IS
  'Creates the caller''s automatic Daily Baseline post for the date when daily_recap_post_enabled and social_enabled are both on; NULL otherwise.';

NOTIFY pgrst, 'reload schema';

COMMIT;
