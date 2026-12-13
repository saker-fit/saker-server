-- Forward only: a "Followers" audience for activity and athlete stats, and the new default.
--
-- Owner decision (Dec 7 2026): stats should be visible to followers by default, as on
-- Strava and Hevy, and as the onboarding "Followers (recommended)" choice already promises.
-- Until now the audiences were private / friends (mutual follows) / public, so an approved
-- follower whom the owner did not follow back saw blank stats.
--
--   1. activity_visibility and athlete_stats_visibility also accept 'followers'.
--   2. private.saker_post_viewer_visibility (the one place every feed, post detail, Passport,
--      badge and storage read asks) treats 'followers' as: the viewer has an accepted follow of
--      the owner and neither has blocked the other. Friends are followers, so a 'followers'
--      audience includes them. 'friends' and 'public' are unchanged. The signature and the
--      returned columns are unchanged.
--   3. New rows default to 'followers' for both audiences (heart-rate sharing stays on, from
--      20261207100000). Existing rows are not changed: every account that existed on Dec 7 has
--      an explicit row (20261207100000 pinned the old private values), and no account signed
--      up between that migration and this one.
-- Older app builds read an unknown audience as private in their settings screen; the server
-- decides what other people see, so nothing leaks either way.

BEGIN;

-- 1. Allowed values.
ALTER TABLE public.user_privacy_settings
  DROP CONSTRAINT user_privacy_settings_activity_visibility_check,
  DROP CONSTRAINT user_privacy_settings_athlete_stats_visibility_check;
ALTER TABLE public.user_privacy_settings
  ADD CONSTRAINT user_privacy_settings_activity_visibility_check
    CHECK (activity_visibility = ANY (ARRAY['private'::text, 'followers'::text, 'friends'::text, 'public'::text])),
  ADD CONSTRAINT user_privacy_settings_athlete_stats_visibility_check
    CHECK (athlete_stats_visibility = ANY (ARRAY['private'::text, 'followers'::text, 'friends'::text, 'public'::text]));

-- 2. The viewer check.
CREATE OR REPLACE FUNCTION private.saker_post_viewer_visibility(p_viewer uuid, p_owner uuid)
 RETURNS TABLE(activity boolean, heart_rate boolean, lifts boolean, bodyweight boolean, run_performances boolean, training_history boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH settings AS (
    SELECT COALESCE(s.activity_visibility, 'private') AS activity_visibility,
           COALESCE(s.athlete_stats_visibility, 'private') AS stats_visibility,
           COALESCE(s.share_heart_rate, false) AS share_heart_rate,
           COALESCE(s.share_lift_numbers, false) AS share_lift_numbers,
           COALESCE(s.share_bodyweight, false) AS share_bodyweight,
           COALESCE(s.share_run_performances, false) AS share_run_performances,
           COALESCE(s.share_training_history, false) AS share_training_history
      FROM (SELECT 1) AS one
      LEFT JOIN public.user_privacy_settings AS s ON s.user_id = p_owner
  ),
  audience AS (
    SELECT st.*,
           p_owner IS NOT NULL AND p_viewer IS NOT DISTINCT FROM p_owner AS is_owner,
           CASE WHEN p_viewer IS NULL OR p_owner IS NULL OR p_viewer = p_owner THEN false
                ELSE public.saker_are_friends(p_viewer, p_owner) END AS is_friend,
           CASE WHEN p_viewer IS NULL OR p_owner IS NULL OR p_viewer = p_owner THEN false
                ELSE EXISTS (SELECT 1 FROM public.user_follows AS f
                              WHERE f.status = 'accepted'
                                AND f.follower_id = p_viewer AND f.following_id = p_owner)
                     AND NOT EXISTS (SELECT 1 FROM public.user_blocks AS b
                                      WHERE (b.blocker_id = p_viewer AND b.blocked_id = p_owner)
                                         OR (b.blocker_id = p_owner AND b.blocked_id = p_viewer))
           END AS is_follower
      FROM settings AS st
  ),
  reach AS (
    SELECT a.*,
           (a.activity_visibility = 'public' AND p_viewer IS NOT NULL)
             OR (a.activity_visibility = 'followers' AND a.is_follower)
             OR (a.activity_visibility = 'friends' AND a.is_friend) AS activity_audience,
           (a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
             OR (a.stats_visibility = 'followers' AND a.is_follower)
             OR (a.stats_visibility = 'friends' AND a.is_friend) AS stats_audience
      FROM audience AS a
  )
  SELECT r.is_owner OR r.activity_audience,
         r.is_owner OR (r.share_heart_rate AND r.stats_audience),
         r.is_owner OR (r.share_lift_numbers AND r.stats_audience),
         r.is_owner OR (r.share_bodyweight AND r.stats_audience),
         r.is_owner OR (r.share_run_performances AND r.stats_audience),
         r.is_owner OR (r.share_training_history AND r.stats_audience)
    FROM reach AS r;
$function$;

REVOKE ALL ON FUNCTION private.saker_post_viewer_visibility(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION private.saker_post_viewer_visibility(uuid, uuid) FROM anon, authenticated;

-- 3. New default.
ALTER TABLE public.user_privacy_settings
  ALTER COLUMN activity_visibility SET DEFAULT 'followers',
  ALTER COLUMN athlete_stats_visibility SET DEFAULT 'followers';

COMMIT;
