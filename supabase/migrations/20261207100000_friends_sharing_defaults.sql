-- Forward only: new accounts share activities and heart rate with friends by default.
--
-- Owner decision (Dec 7 2026): before launch, a new account starts with
--   activity_visibility      = 'friends'
--   athlete_stats_visibility = 'friends'
--   share_heart_rate         = true
-- so friends (mutual follows) see complete activity posts: distance, pace, average/max heart
-- rate and the heart-rate zone chart. Everything else keeps its private default (lift numbers,
-- bodyweight, run performances, training history, attribute ratings, progression, Arena,
-- partial-handle search). Strangers and one-way followers still see none of it, because every
-- read goes through private.saker_post_viewer_visibility, which needs 'public' or a mutual
-- friendship.
--
-- Existing accounts keep exactly what they see today:
--   1. Every existing account without a user_privacy_settings row gets one now that spells out
--      the old defaults (all private, all off). A missing row still reads as all private in
--      every helper (their COALESCE fallbacks are unchanged), so this changes nothing for them.
--   2. Only then do the column defaults change, and only new rows pick them up.
--   3. A trigger on auth.users creates the row for each new account at sign-up, with the new
--      column defaults. Its own exception block: it can never fail a sign-up (the account then
--      simply has no row and reads as all private, as before).
-- Users change any of it in Settings -> Privacy (app) or on saker.fit.

BEGIN;

-- 1. Pin today's effective settings for existing accounts that have no row.
INSERT INTO public.user_privacy_settings (
  user_id, activity_visibility, athlete_stats_visibility, share_heart_rate
)
SELECT u.id, 'private', 'private', false
  FROM auth.users AS u
 WHERE NOT EXISTS (SELECT 1 FROM public.user_privacy_settings AS s WHERE s.user_id = u.id)
ON CONFLICT (user_id) DO NOTHING;

-- 2. New defaults for new rows.
ALTER TABLE public.user_privacy_settings
  ALTER COLUMN activity_visibility SET DEFAULT 'friends',
  ALTER COLUMN athlete_stats_visibility SET DEFAULT 'friends',
  ALTER COLUMN share_heart_rate SET DEFAULT true;

-- 3. The row for each new account.
CREATE OR REPLACE FUNCTION private.saker_default_privacy_settings_on_signup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  BEGIN
    INSERT INTO public.user_privacy_settings (user_id)
    VALUES (new.id)
    ON CONFLICT (user_id) DO NOTHING;
  EXCEPTION
    WHEN others THEN
      RAISE WARNING 'saker_default_privacy_settings_on_signup: row not created (%)', sqlstate;
  END;
  RETURN new;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_default_privacy_settings_on_signup() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.saker_default_privacy_settings_on_signup() FROM anon, authenticated;

CREATE TRIGGER saker_default_privacy_settings
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.saker_default_privacy_settings_on_signup();

COMMIT;
