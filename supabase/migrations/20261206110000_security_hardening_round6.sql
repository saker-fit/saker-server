-- Forward only: security hardening, round 6 (follow-up to 20261206100000_security_hardening_round1.sql,
-- which must be applied first). Database findings of the sixth review
-- (docs/security/audit-2026-12/FINDINGS_REGISTER.md). Each change names its finding id.
--
-- Connect AI and sessions
--   OPC-01 / OP-AU-01  public.revoke_my_ai_connections() (authenticated, own connections only)
--           sets revoked_at on every live private.ai_connections row of auth.uid() and returns
--           the count; the app's "sign out of all devices" and the website's "sign out
--           everywhere" call it before ending the sessions. admin_revoke_account_sessions also
--           revokes the account's AI connections and returns {"revoked_sessions": n,
--           "revoked_ai_connections": m}. (The website drops the Redis grants itself.)
-- Privacy
--   OPE-01  get_user_badges: each badge family follows the owner's switches for other viewers
--           (running/cycling: share_run_performances; bench/squat/deadlift/strength_club:
--           share_lift_numbers; sets: share_training_history; rhr: share_heart_rate;
--           sleep_streak/steps_day: show_sleep; races: share_run_performances and the Passport
--           section, tier from the entries that viewer can see). The owner sees everything.
--           get_progression_leaderboard returns ranked_xp_week only on the caller's own row
--           (NULL for others; the rank still orders by it).
--   OPE-02  heart-rate zone chart images (storage paths with '_hr_zones_') are dropped from
--           image_url/image_urls of feeds and post detail, and refused by the two post-image
--           storage read helpers, unless the viewer may see the owner's heart rate
--           (share_heart_rate) and activities (activity_visibility). The owner sees them.
-- Account deletion and moderation
--   OPF-01  (recommended design, owner sign-off pending; isolated in
--           private.saker_deletion_retain_moderation, private.saker_record_deleted_suspended_identity,
--           private.saker_flag_returning_suspended_identity and
--           private.saker_purge_deleted_account_moderation) account deletion no longer removes
--           content reports or moderation log rows in which the account is the target or a
--           moderator: they are kept with the account's id as a pseudonym and purged after
--           365 days (purge_after). FX-03: content and notes are kept in clear only when the
--           account was suspended or actioned; otherwise they are scrubbed (see below). Reports the account filed about others are kept without the
--           reporter (reporter_user_id and reporter_note NULL; actor_user_id NULL on its
--           'reporter' log rows). A socially suspended account leaves an HMAC-SHA256 of its
--           normalised email (key in private.saker_identity_hash_key, generated here) in
--           private.deleted_suspended_identities for 365 days; a new or changed Auth email that
--           matches is socially suspended (source 'system', not blocked from signing in) until
--           that date, then lifted by the daily job. R6V-03: federation publication report
--           cases follow the same rule (private.saker_publication_purge_reports). N4: the daily
--           job (private.saker_purge_deleted_account_moderation) applies the same retention and
--           keep-if-actioned scrub to content_reports and moderation_action_log rows whose
--           target account was removed directly in Auth (no purge_after yet).
--   OPF-02  admin_audit_logs.admin_user_id is ON DELETE SET NULL (nullable) and every row keeps
--           admin_label (the admin's email when written); UPDATE, DELETE and TRUNCATE are
--           refused except: the website's journal completion (R6V-01: payload status 'pending'
--           to 'succeeded'/'failed' once, saker_website lib/admin/mutate.ts), and, only as the
--           table owner (R6V-02), that SET NULL and the read-log retention job
--           (private.saker_purge_admin_audit_reads). API roles lose DELETE/TRUNCATE/TRIGGER/
--           REFERENCES on admin_audit_logs and moderation_action_log. Residual: the table owner
--           (postgres) and superusers can still disable triggers; that is database custody.
--           delete_account_owned_data refuses an account holding the admin role:
--           SQLSTATE P0001, message 'admin_account_cannot_be_deleted'.
-- Billing
--   OP-AU-02  saker_semantic.billing_carry_ai_usage(from, to): on a RevenueCat TRANSFER the
--           target account takes the larger of its own and the source's AI usage for the
--           current UTC month (per model) and day. Idempotent; the API calls it before writing.
-- Arena
--   OP-DB-02 / OPA-02  arena_event_results is readable directly only by its own participant
--           (and a verified admin); get_arena_event drops result rows of blocked (either way),
--           suspended and deleting participants, hides who a participant is when the viewer
--           cannot see their profile, and returns other viewers only allow-listed scalar
--           metadata keys (R6V-04; heart-rate/power/cadence/energy keys only with
--           share_heart_rate). Sibling direct-read policies (events, waves, entries, room
--           participants) apply the block and hidden-account checks.
--   OPA-01  list_joinable_arena_rooms lists a friends-only room only when its owner turned on
--           arena_presence_visible (as list_saker_arena_friends).
-- Admin
--   OPB-03  is_verified_admin() also needs a second factor (amr totp, mfa/totp, mfa/phone or
--           mfa/webauthn) entered within the last 12 hours, as the website's getAdminAccess.
-- Integrity
--   OP-DB-01  workouts.planned_workout_id and workout_sessions.planned_workout_id must name a
--           planned workout of the same account ('Planner parent is not owned.', 42501).
-- Final review (FABLE_FINAL_REVIEW.md)
--   FX-01   public.food_cache text is bounded on every write by a BEFORE trigger
--           (private.saker_food_cache_bound_text): control, line/paragraph separator and bidi
--           characters become spaces; N2: zero-width and other invisible format characters
--           (U+200B-200F, U+2060-206F, U+FEFF, U+061C, U+180E, tag characters U+E0000-E007F)
--           are removed; then name 100, brand 50, serving_description 120, image_url 512
--           characters, off_categories at most 40 entries of 80 characters. CHECK constraints
--           back it up; they are added NOT VALID and existing rows are normalised once, then
--           validated. N1: the trigger function is SECURITY DEFINER (owner postgres,
--           search_path ''), so service_role writes (the website's /ops flagged-food verify,
--           unverify and edit actions) work while the helpers stay executable by no API role.
--           Deploy safety: the one-time normalisation cannot abort the migration: a name that
--           cleans to nothing becomes 'Unnamed food', a row that still cannot be rewritten is
--           reported with a WARNING (per-row fallback), and a constraint that some row still
--           violates stays NOT VALID (enforced on new writes) with a WARNING.
--   FX-03   deletion keeps the full report content (content_reports.target_preview_snapshot,
--           reporter and reviewer notes, the moderation log's reviewer_note, publication case
--           evidence and notes) only for an account that was socially suspended or had a
--           moderation action taken against it (private.saker_deletion_keeps_moderation_content).
--           For every other deleted account those fields are reduced to ids, reason, status and
--           timestamps (private.saker_scrub_jsonb_keep), so the kept rows are pseudonymous.
--   FX-04   an INSERT into admin_audit_logs by any role other than the table owner must carry
--           created_at within 5 minutes of now() (private.saker_admin_audit_logs_insert_time).

BEGIN;

SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

DO $precheck$
BEGIN
  IF to_regprocedure('public.export_my_social_data()') IS NULL THEN
    RAISE EXCEPTION 'round 6 requires 20261206100000_security_hardening_round1.sql';
  END IF;
END
$precheck$;

-- OPC-01 ----------------------------------------------------------------------------------------

CREATE FUNCTION public.revoke_my_ai_connections()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.saker_sync_require_caller();
  v_revoked integer;
BEGIN
  -- First-party sessions only: an assistant token cannot end other assistants' access.
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'First party required.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.saker_sync_lock_account(v_caller);
  UPDATE private.ai_connections
     SET revoked_at = clock_timestamp()
   WHERE user_id = v_caller AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  RETURN v_revoked;
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_my_ai_connections() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_my_ai_connections() TO authenticated;
COMMENT ON FUNCTION public.revoke_my_ai_connections() IS
  'OPC-01: revokes every live Connect AI connection of the signed-in account (sets revoked_at); returns how many. Call before a global sign-out.';

CREATE OR REPLACE FUNCTION public.admin_revoke_account_sessions(p_user uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_deleted integer;
  v_ai integer;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'An account id is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM auth.sessions WHERE user_id = p_user;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  -- Round 6 (OPC-01): Connect AI delegations are not Auth sessions; end them too.
  UPDATE private.ai_connections
     SET revoked_at = clock_timestamp()
   WHERE user_id = p_user AND revoked_at IS NULL;
  GET DIAGNOSTICS v_ai = ROW_COUNT;
  RETURN jsonb_build_object('revoked_sessions', v_deleted, 'revoked_ai_connections', v_ai);
END;
$function$;
COMMENT ON FUNCTION public.admin_revoke_account_sessions(uuid) IS
  'Server Ops only: deletes the account''s auth.sessions rows (refresh tokens cascade) and revokes its Connect AI connections; returns {"revoked_sessions": n, "revoked_ai_connections": m}.';

-- OPE-01 ----------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_user_badges(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_owner boolean;
  v_vis record;
  v_sleep boolean := false;
  v_passport boolean := false;
  v_races integer := 0;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF p_user_id IS NULL OR NOT private.progression_shared_with(v_caller, p_user_id) THEN
    RETURN jsonb_build_object('schema_version', 1, 'visible', false);
  END IF;
  v_owner := v_caller = p_user_id;
  -- Round 6 (OPE-01): each badge family follows the owner's switch for that data.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, p_user_id);
  IF NOT v_owner THEN
    v_sleep := private._can_see_section(v_caller, p_user_id, 'show_sleep');
    v_passport := private._can_see_section(v_caller, p_user_id, 'show_hardware');
    IF v_passport AND v_vis.run_performances THEN
      SELECT count(*)::integer INTO v_races
        FROM public.user_event_participations AS p
       WHERE p.user_id = p_user_id AND p.deleted_at IS NULL;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'schema_version', 1,
    'visible', true,
    'badges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'key', top.badge_id,
               'tier_index', top.tier_index,
               'achieved_on', top.achieved_on,
               'earned_at', top.earned_at)
             ORDER BY top.sort_order, top.badge_id)
        FROM (
          SELECT DISTINCT ON (ub.badge_id)
                 ub.badge_id, ub.tier_index, ub.achieved_on, ub.earned_at, d.sort_order
            FROM public.user_badges AS ub
            JOIN public.badge_definitions AS d
              ON d.key = ub.badge_id AND d.is_active
            JOIN public.badge_tiers AS t
              ON t.badge_key = ub.badge_id AND t.tier_index = ub.tier_index
           WHERE ub.user_id = p_user_id
             AND (v_owner OR (
               CASE
                 WHEN d.category IN ('running', 'cycling') THEN v_vis.run_performances
                 WHEN ub.badge_id = 'sets' THEN v_vis.training_history
                 WHEN d.category = 'strength' THEN v_vis.lifts
                 WHEN d.category = 'heart' THEN v_vis.heart_rate
                 WHEN d.category IN ('recovery', 'steps') THEN v_sleep
                 -- Race count: only the Passport entries this viewer can see.
                 WHEN d.category = 'events' THEN t.threshold <= v_races
                 ELSE false
               END))
           ORDER BY ub.badge_id, ub.tier_index DESC
        ) AS top), '[]'::jsonb));
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_progression_leaderboard(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_rule private.progression_rule_versions;
  v_week_start date;
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_entries jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  v_rule := private.progression_active_rule();
  v_week_start := date_trunc('week',
    (now() AT TIME ZONE private.progression_user_timezone(v_caller))::date)::date;

  -- Same audience as get_exercise_leaderboard: the caller plus accepted
  -- follows, minus blocked and socially suspended accounts; others must
  -- also have opted in with share_progression. Ranked XP only.
  WITH visible AS (
    SELECT v_caller AS user_id
    UNION
    SELECT f.following_id
      FROM public.user_follows AS f
     WHERE f.follower_id = v_caller
       AND f.status = 'accepted'
       AND private.progression_shared_with(v_caller, f.following_id)
  ),
  scores AS (
    SELECT v.user_id,
           coalesce((SELECT sum(e.xp) FROM public.xp_events AS e
                      WHERE e.user_id = v.user_id AND e.revoked_at IS NULL
                        AND e.ranked AND e.local_day >= v_week_start), 0) AS ranked_xp,
           p.level
      FROM visible AS v
      JOIN public.user_progression AS p ON p.user_id = v.user_id
  ),
  ranked AS (
    SELECT s.*, row_number() OVER (ORDER BY s.ranked_xp DESC, s.user_id) AS rank
      FROM scores AS s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'rank', r.rank,
           'user_id', r.user_id,
           'display_name', coalesce(profile.display_name, 'User'),
           'avatar_url', profile.avatar_url,
           'level', r.level,
           'title', private.progression_title(r.level, v_rule.config) ->> 'title',
           -- Round 6 (OPE-01): XP amounts stay private; other rows carry the rank only.
           'ranked_xp_week', CASE WHEN r.user_id = v_caller THEN r.ranked_xp END,
           'is_self', r.user_id = v_caller) ORDER BY r.rank), '[]'::jsonb)
    INTO v_entries
    FROM (SELECT * FROM ranked ORDER BY rank LIMIT v_limit) AS r
    LEFT JOIN public.user_profiles AS profile ON profile.id = r.user_id;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'scope', 'friends_week',
    'week_start', v_week_start,
    'entries', v_entries);
END;
$function$;

-- OPE-02 ----------------------------------------------------------------------------------------

CREATE FUNCTION private.saker_post_images_for_viewer(p_urls text[], p_show_hr_charts boolean)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_urls IS NULL OR p_show_hr_charts IS TRUE THEN p_urls
    ELSE ARRAY(SELECT u.ref FROM unnest(p_urls) WITH ORDINALITY AS u(ref, n)
                WHERE pg_catalog.strpos(coalesce(u.ref, ''), '_hr_zones_') = 0
                ORDER BY u.n)
  END;
$function$;

CREATE FUNCTION private.saker_post_cover_for_viewer(p_cover text, p_urls text[], p_show_hr_charts boolean)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_cover IS NULL OR p_show_hr_charts IS TRUE
         OR pg_catalog.strpos(p_cover, '_hr_zones_') = 0 THEN p_cover
    ELSE (private.saker_post_images_for_viewer(p_urls, false))[1]
  END;
$function$;

-- True unless the object is a heart-rate zone chart the caller may not see.
CREATE FUNCTION private.saker_hr_chart_readable(p_caller uuid, p_path text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_folder text := pg_catalog.split_part(coalesce(p_path, ''), '/', 1);
BEGIN
  IF pg_catalog.strpos(coalesce(p_path, ''), '_hr_zones_') = 0 THEN
    RETURN true;
  END IF;
  IF v_folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM private.saker_post_viewer_visibility(p_caller, v_folder::uuid) AS v
     WHERE v.heart_rate AND v.activity);
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_post_images_for_viewer(text[], boolean),
  private.saker_post_cover_for_viewer(text, text[], boolean),
  private.saker_hr_chart_readable(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_social_feed(lim integer DEFAULT 20, cursor_post_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb, pr_badges jsonb, title text, total_calories_burned integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    feed.author_id,
    feed.author_username,
    feed.author_display_name,
    feed.author_avatar_url,
    feed.post_id,
    feed.post_date,
    feed.post_type,
    feed.caption,
    -- Round 6 (OPE-02): heart-rate zone charts follow share_heart_rate and activity_visibility.
    private.saker_post_cover_for_viewer(feed.image_url, feed.image_urls, vis.heart_rate AND vis.activity),
    feed.workout_name,
    feed.exercise_count,
    CASE WHEN vis.lifts THEN feed.total_volume_kg END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.duration_seconds END,
    feed.activity_type_label,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_distance_m END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_activity_seconds END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.avg_hr END,
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
    feed.sleep_seconds,
    feed.total_steps,
    CASE WHEN vis.heart_rate THEN feed.resting_hr END,
    feed.like_count,
    feed.liked_by_me,
    feed.comment_count,
    CASE WHEN vis.lifts THEN feed.muscle_volumes END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.hr_zone_data END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    private.saker_passport_payload_for_viewer(feed.passport_payload, vis.run_performances, vis.lifts),
    private.saker_post_images_for_viewer(feed.image_urls, vis.heart_rate AND vis.activity),
    feed.total_set_count,
    feed.workout_exercise_previews,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_name END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_source END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.max_hr END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_calories END,
    CASE WHEN (feed.post_type <> 'activity' OR (vis.activity AND vis.run_performances)) THEN feed.running_best_effort END,
    CASE WHEN (feed.post_type = 'workout' AND NOT vis.lifts) OR (feed.post_type = 'activity' AND NOT (vis.activity AND vis.run_performances)) THEN '[]'::jsonb WHEN feed.post_type = 'daily' AND NOT vis.heart_rate THEN private.post_pr_badges(feed.post_id, feed.sleep_seconds, feed.total_steps, NULL) ELSE feed.pr_badges END,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), feed.author_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = feed.author_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_social_feed_v126(lim, cursor_post_id)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  CROSS JOIN LATERAL private.saker_post_viewer_visibility(auth.uid(), feed.author_id) AS vis
  ORDER BY feed.ordinality;
$function$;
CREATE OR REPLACE FUNCTION public.get_community_feed(lim integer DEFAULT 20, page_offset integer DEFAULT 0)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb, visibility text, pr_badges jsonb, title text, total_calories_burned integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    feed.author_id,
    feed.author_username,
    feed.author_display_name,
    feed.author_avatar_url,
    feed.post_id,
    feed.post_date,
    feed.post_type,
    feed.caption,
    -- Round 6 (OPE-02): heart-rate zone charts follow share_heart_rate and activity_visibility.
    private.saker_post_cover_for_viewer(feed.image_url, feed.image_urls, vis.heart_rate AND vis.activity),
    feed.workout_name,
    feed.exercise_count,
    CASE WHEN vis.lifts THEN feed.total_volume_kg END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.duration_seconds END,
    feed.activity_type_label,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_distance_m END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_activity_seconds END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.avg_hr END,
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
    feed.sleep_seconds,
    feed.total_steps,
    CASE WHEN vis.heart_rate THEN feed.resting_hr END,
    feed.like_count,
    feed.liked_by_me,
    feed.comment_count,
    CASE WHEN vis.lifts THEN feed.muscle_volumes END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.hr_zone_data END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    private.saker_passport_payload_for_viewer(feed.passport_payload, vis.run_performances, vis.lifts),
    private.saker_post_images_for_viewer(feed.image_urls, vis.heart_rate AND vis.activity),
    feed.total_set_count,
    feed.workout_exercise_previews,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_name END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_source END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.max_hr END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_calories END,
    CASE WHEN (feed.post_type <> 'activity' OR (vis.activity AND vis.run_performances)) THEN feed.running_best_effort END,
    feed.visibility,
    CASE WHEN (feed.post_type = 'workout' AND NOT vis.lifts) OR (feed.post_type = 'activity' AND NOT (vis.activity AND vis.run_performances)) THEN '[]'::jsonb WHEN feed.post_type = 'daily' AND NOT vis.heart_rate THEN private.post_pr_badges(feed.post_id, feed.sleep_seconds, feed.total_steps, NULL) ELSE feed.pr_badges END,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), feed.author_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = feed.author_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_community_feed_v2(lim, page_offset)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  CROSS JOIN LATERAL private.saker_post_viewer_visibility(auth.uid(), feed.author_id) AS vis
  ORDER BY feed.ordinality;
$function$;
CREATE OR REPLACE FUNCTION public.get_discover_feed(lim integer DEFAULT 20, page_offset integer DEFAULT 0)
 RETURNS TABLE(author_id uuid, author_username text, author_display_name text, author_avatar_url text, post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], total_set_count integer, workout_exercise_previews jsonb, activity_name text, activity_source text, max_hr integer, activity_calories integer, running_best_effort jsonb, visibility text, pr_badges jsonb, title text, total_calories_burned integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT
    feed.author_id,
    feed.author_username,
    feed.author_display_name,
    feed.author_avatar_url,
    feed.post_id,
    feed.post_date,
    feed.post_type,
    feed.caption,
    -- Round 6 (OPE-02): heart-rate zone charts follow share_heart_rate and activity_visibility.
    private.saker_post_cover_for_viewer(feed.image_url, feed.image_urls, vis.heart_rate AND vis.activity),
    feed.workout_name,
    feed.exercise_count,
    CASE WHEN vis.lifts THEN feed.total_volume_kg END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.duration_seconds END,
    feed.activity_type_label,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_distance_m END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_activity_seconds END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.avg_hr END,
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
    feed.sleep_seconds,
    feed.total_steps,
    CASE WHEN vis.heart_rate THEN feed.resting_hr END,
    feed.like_count,
    feed.liked_by_me,
    feed.comment_count,
    CASE WHEN vis.lifts THEN feed.muscle_volumes END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.hr_zone_data END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    private.saker_passport_payload_for_viewer(feed.passport_payload, vis.run_performances, vis.lifts),
    private.saker_post_images_for_viewer(feed.image_urls, vis.heart_rate AND vis.activity),
    feed.total_set_count,
    feed.workout_exercise_previews,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_name END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_source END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.max_hr END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.activity_calories END,
    CASE WHEN (feed.post_type <> 'activity' OR (vis.activity AND vis.run_performances)) THEN feed.running_best_effort END,
    feed.visibility,
    -- Round 3 (DBF3-02): the same gate as the other feeds; lift and activity badges carry
    -- weights and distances.
    CASE
      WHEN (feed.post_type = 'workout' AND NOT vis.lifts)
        OR (feed.post_type = 'activity' AND NOT (vis.activity AND vis.run_performances))
      THEN '[]'::jsonb
      ELSE private.post_pr_badges(
        feed.post_id, feed.sleep_seconds, feed.total_steps,
        CASE WHEN vis.heart_rate THEN feed.resting_hr END
      )
    END,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), feed.author_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = feed.author_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_discover_feed_v1(lim, page_offset)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = feed.author_id
  CROSS JOIN LATERAL private.saker_post_viewer_visibility(auth.uid(), feed.author_id) AS vis
  ORDER BY feed.ordinality;
$function$;
CREATE OR REPLACE FUNCTION public.get_user_feed(target_user_id uuid, lim integer DEFAULT 20, cursor_post_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(post_id uuid, post_date date, post_type text, caption text, image_url text, workout_name text, exercise_count integer, total_volume_kg double precision, duration_seconds integer, activity_type_label text, total_distance_m double precision, total_activity_seconds integer, avg_hr integer, total_calories integer, sleep_seconds integer, total_steps integer, resting_hr integer, like_count integer, liked_by_me boolean, comment_count integer, muscle_volumes jsonb, hr_zone_data jsonb, passport_payload jsonb, image_urls text[], pr_badges jsonb, title text, total_calories_burned integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT
    feed.post_id,
    feed.post_date,
    feed.post_type,
    feed.caption,
    -- Round 6 (OPE-02): heart-rate zone charts follow share_heart_rate and activity_visibility.
    private.saker_post_cover_for_viewer(feed.image_url, feed.image_urls, vis.heart_rate AND vis.activity),
    feed.workout_name,
    feed.exercise_count,
    CASE WHEN vis.lifts THEN feed.total_volume_kg END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.duration_seconds END,
    feed.activity_type_label,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_distance_m END,
    CASE WHEN (feed.post_type <> 'activity' OR vis.activity) THEN feed.total_activity_seconds END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.avg_hr END,
    CASE
      WHEN feed.post_type = 'daily'
       AND NOT COALESCE(settings.daily_baseline_nutrition_enabled, true)
      THEN NULL
      ELSE feed.total_calories
    END,
    feed.sleep_seconds,
    feed.total_steps,
    CASE WHEN vis.heart_rate THEN feed.resting_hr END,
    feed.like_count,
    feed.liked_by_me,
    feed.comment_count,
    CASE WHEN vis.lifts THEN feed.muscle_volumes END,
    CASE WHEN vis.heart_rate AND (feed.post_type <> 'activity' OR vis.activity) THEN feed.hr_zone_data END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    private.saker_passport_payload_for_viewer(feed.passport_payload, vis.run_performances, vis.lifts),
    private.saker_post_images_for_viewer(feed.image_urls, vis.heart_rate AND vis.activity),
    CASE WHEN (feed.post_type = 'workout' AND NOT vis.lifts) OR (feed.post_type = 'activity' AND NOT (vis.activity AND vis.run_performances)) THEN '[]'::jsonb WHEN feed.post_type = 'daily' AND NOT vis.heart_rate THEN private.post_pr_badges(feed.post_id, feed.sleep_seconds, feed.total_steps, NULL) ELSE feed.pr_badges END,
    post.title,
    CASE
      WHEN feed.post_type = 'daily'
       AND public._can_see_section(auth.uid(), post.user_id, 'show_sleep')
      THEN (
        SELECT hs.total_calories
          FROM public.health_daily_summaries hs
         WHERE hs.user_id = post.user_id
           AND hs.summary_date = feed.post_date
         LIMIT 1
      )
    END
  FROM public._get_user_feed_v126(target_user_id, lim, cursor_post_id)
    WITH ORDINALITY AS feed
  JOIN public.user_posts post ON post.id = feed.post_id
  LEFT JOIN public.user_settings settings ON settings.id = post.user_id
  CROSS JOIN LATERAL private.saker_post_viewer_visibility(auth.uid(), post.user_id) AS vis
  ORDER BY feed.ordinality;
$function$;
CREATE OR REPLACE FUNCTION public.get_post_detail(target_post_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _result JSONB;
  _activity_id BIGINT;
  _author_id UUID;
  _post_date DATE;
  _post_type TEXT;
  _title TEXT;
  _nutrition_enabled BOOLEAN := true;
  _calories_burned INT;
  _vis RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  _result := public._get_post_detail_v122(target_post_id);
  IF _result IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT up.activity_id, up.user_id, up.post_date, up.post_type, up.title
    INTO _activity_id, _author_id, _post_date, _post_type, _title
    FROM public.user_posts up
   WHERE up.id = target_post_id;

  -- Round 2 (DBF-04): the author's privacy switches.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(auth.uid(), _author_id);

  -- Round 6 (OPE-02): heart-rate zone chart images (paths with '_hr_zones_') are shown to
  -- other viewers only when share_heart_rate and activity_visibility both allow it.
  IF NOT (_vis.heart_rate AND _vis.activity) THEN
    _result := _result || jsonb_build_object(
      'image_url', private.saker_post_cover_for_viewer(
        _result->>'image_url',
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(_result->'image_urls', '[]'::jsonb))),
        false),
      'image_urls', COALESCE(to_jsonb(private.saker_post_images_for_viewer(
        ARRAY(SELECT jsonb_array_elements_text(COALESCE(_result->'image_urls', '[]'::jsonb))),
        false)), '[]'::jsonb));
  END IF;

  IF _result->>'post_type' = 'activity' THEN
    _result := _result || jsonb_build_object(
      'running_best_effort',
      CASE WHEN _vis.activity AND _vis.run_performances THEN public._running_best_effort(
        (_result->>'author_id')::UUID,
        _activity_id
      ) END
    );
  END IF;

  _result := _result || jsonb_build_object(
    'pr_badges',
    private.post_pr_badges(
      target_post_id,
      NULLIF(_result->'health'->>'sleep_seconds', '')::INT,
      NULLIF(_result->'health'->>'steps', '')::INT,
      CASE WHEN _vis.heart_rate THEN NULLIF(_result->'health'->>'resting_hr', '')::INT END
    )
  );
  IF (_post_type = 'workout' AND NOT _vis.lifts)
     OR (_post_type = 'activity' AND NOT (_vis.activity AND _vis.run_performances)) THEN
    _result := _result || jsonb_build_object('pr_badges', '[]'::jsonb);
  END IF;

  IF _post_type = 'daily' THEN
    SELECT us.daily_baseline_nutrition_enabled
      INTO _nutrition_enabled
      FROM public.user_settings us
     WHERE us.id = _author_id;

    IF NOT COALESCE(_nutrition_enabled, true) THEN
      _result := _result || jsonb_build_object('nutrition', NULL::JSONB);
    END IF;

    IF public._can_see_section(auth.uid(), _author_id, 'show_sleep') THEN
      SELECT hs.total_calories
        INTO _calories_burned
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _author_id
         AND hs.summary_date = _post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := _result || jsonb_build_object(
    'title', _title,
    'total_calories_burned', _calories_burned
  );

  RETURN _result;
END;
$function$;
CREATE OR REPLACE FUNCTION public._can_read_post_images_object(p_caller_id uuid, p_object_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _name TEXT := NULLIF(btrim(p_object_name), '');
  _folder TEXT;
  _owner UUID;
BEGIN
  -- Only the current subject may ask, so the RPC is not a visibility oracle.
  IF p_caller_id IS NULL OR p_caller_id IS DISTINCT FROM auth.uid()
     OR _name IS NULL OR p_object_name IS DISTINCT FROM _name THEN
    RETURN false;
  END IF;

  _folder := split_part(_name, '/', 1);
  IF _folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN false;
  END IF;
  _owner := _folder::UUID;

  IF _owner = p_caller_id THEN
    RETURN true;
  END IF;

  -- Round 6 (OPE-02): a heart-rate zone chart follows share_heart_rate and activity_visibility.
  IF NOT private.saker_hr_chart_readable(p_caller_id, _name) THEN
    RETURN false;
  END IF;

  -- The owner's current profile photo.
  IF EXISTS (
    SELECT 1
      FROM public.user_profiles profile
     WHERE profile.id = _owner
       AND public._post_images_ref_matches(profile.avatar_url, _name)
  ) THEN
    -- Anyone the profile is visible to: public profiles and accepted
    -- followers, minus blocks and social suspension.
    IF public._can_see_user(p_caller_id, _owner) THEN
      RETURN true;
    END IF;

    -- A private owner who follows the caller, or asked to, already shows the
    -- caller their profile card in follow requests, followers and
    -- notifications.
    IF NOT public._is_user_socially_suspended(_owner)
       AND NOT EXISTS (
         SELECT 1
           FROM public.user_blocks block
          WHERE (block.blocker_id = p_caller_id AND block.blocked_id = _owner)
             OR (block.blocker_id = _owner AND block.blocked_id = p_caller_id)
       )
       AND EXISTS (
         SELECT 1
           FROM public.user_follows follow
          WHERE follow.follower_id = _owner
            AND follow.following_id = p_caller_id
            AND follow.status IN ('pending', 'accepted')
       ) THEN
      RETURN true;
    END IF;
  END IF;

  -- Post and Passport photos written as public URLs before the
  -- private-post-passport-media bucket existed.
  RETURN EXISTS (
    SELECT 1
      FROM public.user_posts post
     WHERE post.user_id = _owner
       AND post.deleted = false
       AND (
         public._post_images_ref_matches(post.image_url, _name)
         OR EXISTS (
           SELECT 1
             FROM unnest(COALESCE(post.image_urls, '{}'::TEXT[])) AS ref
            WHERE public._post_images_ref_matches(ref, _name)
         )
         OR public._post_images_ref_matches(
           post.passport_payload ->> 'passport_image_url',
           _name
         )
         OR public._post_images_ref_matches(
           post.passport_payload -> 'passport_media' ->> 'legacy_public_url',
           _name
         )
       )
       AND public._can_view_post(p_caller_id, post.id)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public._can_read_private_post_passport_media_path(p_caller_id uuid, p_storage_path text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _trimmed_path TEXT := NULLIF(pg_catalog.btrim(p_storage_path), '');
BEGIN
  IF p_caller_id IS NULL OR p_caller_id IS DISTINCT FROM auth.uid()
     OR _trimmed_path IS NULL OR p_storage_path IS DISTINCT FROM _trimmed_path THEN
    RETURN false;
  END IF;

  -- A post photo's thumbnail is stored at '<original>.thumb.jpg' and is never
  -- referenced by a row: it is readable exactly when its original is.
  IF pg_catalog.right(_trimmed_path, 10) = '.thumb.jpg'
     AND pg_catalog.length(_trimmed_path) > 10 THEN
    _trimmed_path := pg_catalog.left(_trimmed_path, -10);
  END IF;

  IF pg_catalog.split_part(_trimmed_path, '/', 1) = p_caller_id::TEXT THEN
    RETURN true;
  END IF;

  -- Round 6 (OPE-02): a heart-rate zone chart follows share_heart_rate and activity_visibility.
  IF NOT private.saker_hr_chart_readable(p_caller_id, _trimmed_path) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.user_posts up
     WHERE up.deleted = false
       AND pg_catalog.split_part(_trimmed_path, '/', 1) = up.user_id::text
       AND public._can_view_post(p_caller_id, up.id)
       AND (
         _trimmed_path = ANY(COALESCE(up.media_storage_paths, '{}'::TEXT[]))
         OR _trimmed_path = ANY(COALESCE(up.image_urls, '{}'::TEXT[]))
         OR _trimmed_path = NULLIF(pg_catalog.btrim(up.image_url), '')
         OR COALESCE(
           up.passport_payload -> 'passport_media' ->> 'storage_path',
           ''
         ) = _trimmed_path
         OR COALESCE(
           NULLIF(up.passport_payload ->> 'passport_image_url', ''),
           ''
         ) = _trimmed_path
       )
  ) THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM public.user_event_participations uep
     WHERE uep.deleted_at IS NULL
       AND pg_catalog.split_part(_trimmed_path, '/', 1) = uep.user_id::text
       AND NULLIF(pg_catalog.btrim(uep.passport_image_storage_path), '') = _trimmed_path
       AND public._can_see_user(p_caller_id, uep.user_id)
       AND public._can_see_section(p_caller_id, uep.user_id, 'show_hardware')
  );
END;
$function$;

-- OPF-02 ----------------------------------------------------------------------------------------

ALTER TABLE public.admin_audit_logs ADD COLUMN IF NOT EXISTS admin_label text;
ALTER TABLE public.admin_audit_logs ADD CONSTRAINT admin_audit_logs_admin_label_len
  CHECK (admin_label IS NULL OR char_length(admin_label) <= 320);
UPDATE public.admin_audit_logs AS l
   SET admin_label = left(coalesce(u.email, 'admin:' || l.admin_user_id::text), 320)
  FROM auth.users AS u
 WHERE u.id = l.admin_user_id AND l.admin_label IS NULL;
ALTER TABLE public.admin_audit_logs ALTER COLUMN admin_user_id DROP NOT NULL;
ALTER TABLE public.admin_audit_logs DROP CONSTRAINT admin_audit_logs_admin_user_id_fkey;
ALTER TABLE public.admin_audit_logs ADD CONSTRAINT admin_audit_logs_admin_user_id_fkey
  FOREIGN KEY (admin_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE FUNCTION private.saker_admin_audit_logs_label()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.admin_label IS NULL AND NEW.admin_user_id IS NOT NULL THEN
    SELECT left(coalesce(u.email, 'admin:' || u.id::text), 320) INTO NEW.admin_label
      FROM auth.users AS u WHERE u.id = NEW.admin_user_id;
  END IF;
  RETURN NEW;
END;
$function$;

-- R6V-01: the one UPDATE allowed is the website's journal completion (saker_website
-- lib/admin/mutate.ts runAdminMutation.finishAudit): an intent written with payload status
-- 'pending' and operation_id = id becomes 'succeeded' or 'failed' exactly once. Only target_id
-- and the payload change; audit_version, operation_id, started_at and intended stay as written,
-- and the payload holds only the keys the website writes.
-- R6V-02: the exceptions that remove or relabel rows (the ON DELETE SET NULL of admin_user_id,
-- and the read-log retention) need the table owner as current_user, which the foreign-key
-- action and the SECURITY DEFINER retention function run as, and which service_role cannot
-- become over a direct connection. TRUNCATE is refused by a statement trigger and revoked.
CREATE FUNCTION private.saker_admin_audit_logs_append_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_owner boolean;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'admin_audit_logs is append-only' USING ERRCODE = '42501';
  END IF;
  SELECT c.relowner = (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user)
    INTO v_owner FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID;
  IF TG_OP = 'DELETE' THEN
    IF v_owner IS TRUE
       AND current_setting('saker.admin_audit_retention', true) = 'on'
       AND OLD.created_at < now() - interval '1 year'
       AND OLD.payload->>'kind' = 'read'
       AND OLD.action IN ('search_accounts', 'view_account') THEN
      RETURN OLD;
    END IF;
  ELSIF v_owner IS TRUE
        AND NEW.admin_user_id IS NULL
        AND (NEW.id, NEW.action, NEW.target_table, NEW.target_id, NEW.payload, NEW.created_at,
             NEW.admin_label)
            IS NOT DISTINCT FROM
            (OLD.id, OLD.action, OLD.target_table, OLD.target_id, OLD.payload, OLD.created_at,
             OLD.admin_label) THEN
    -- The ON DELETE SET NULL of admin_user_id; admin_label keeps the attribution.
    RETURN NEW;
  ELSIF jsonb_typeof(OLD.payload) = 'object'
        AND jsonb_typeof(NEW.payload) = 'object'
        AND OLD.payload->>'status' = 'pending'
        AND OLD.payload->>'operation_id' = OLD.id::text
        AND NEW.payload->>'status' IN ('succeeded', 'failed')
        AND (NEW.id, NEW.admin_user_id, NEW.action, NEW.target_table, NEW.created_at, NEW.admin_label)
            IS NOT DISTINCT FROM
            (OLD.id, OLD.admin_user_id, OLD.action, OLD.target_table, OLD.created_at, OLD.admin_label)
        AND NEW.target_id IS NOT NULL
        AND (NEW.payload->'audit_version', NEW.payload->'operation_id', NEW.payload->'started_at',
             NEW.payload->'intended')
            IS NOT DISTINCT FROM
            (OLD.payload->'audit_version', OLD.payload->'operation_id', OLD.payload->'started_at',
             OLD.payload->'intended')
        AND jsonb_typeof(NEW.payload->'finished_at') = 'string'
        AND NEW.payload->'needs_reconciliation' = to_jsonb(NEW.payload->>'status' = 'failed')
        AND NEW.payload - ARRAY['audit_version', 'operation_id', 'status', 'started_at', 'finished_at',
                                'needs_reconciliation', 'mutation', 'intended'] = '{}'::jsonb THEN
    -- The journal completion of an admin mutation (pending -> succeeded | failed, once).
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin_audit_logs is append-only' USING ERRCODE = '42501';
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_admin_audit_logs_label(), private.saker_admin_audit_logs_append_only()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER saker_admin_audit_logs_label
  BEFORE INSERT ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION private.saker_admin_audit_logs_label();
CREATE TRIGGER saker_admin_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION private.saker_admin_audit_logs_append_only();
CREATE TRIGGER saker_admin_audit_logs_no_truncate
  BEFORE TRUNCATE ON public.admin_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION private.saker_admin_audit_logs_append_only();
-- FX-04: an API role (service_role and every role other than the table owner) cannot backdate
-- or postdate an entry: created_at must be within 5 minutes of now(). SECURITY INVOKER, so
-- current_user is the inserting role.
CREATE FUNCTION private.saker_admin_audit_logs_insert_time()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF NEW.created_at IS NULL
     OR (NEW.created_at BETWEEN now() - interval '5 minutes' AND now() + interval '5 minutes') THEN
    RETURN NEW;
  END IF;
  IF (SELECT c.relowner = (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user)
        FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID) IS TRUE THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'admin_audit_logs.created_at must be the current time' USING ERRCODE = '42501';
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_admin_audit_logs_insert_time() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER saker_admin_audit_logs_insert_time
  BEFORE INSERT ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION private.saker_admin_audit_logs_insert_time();
-- R6V-02: the API roles keep INSERT, SELECT and the narrow UPDATE above; nothing else.
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.admin_audit_logs FROM PUBLIC, anon, authenticated, service_role;

-- The read-log retention job (one year of 'read' entries), now the only deleter. It runs as
-- the table owner (SECURITY DEFINER) and sets the transaction-local flag itself; the trigger
-- repeats the row conditions.
CREATE FUNCTION private.saker_purge_admin_audit_reads()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_deleted integer;
BEGIN
  PERFORM set_config('saker.admin_audit_retention', 'on', true);
  DELETE FROM public.admin_audit_logs
   WHERE created_at < now() - interval '1 year'
     AND payload->>'kind' = 'read'
     AND action IN ('search_accounts', 'view_account');
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  PERFORM set_config('saker.admin_audit_retention', 'off', true);
  RETURN v_deleted;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_purge_admin_audit_reads() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.saker_refuse_admin_account_deletion(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = p_user_id AND r.role = 'admin') THEN
    RAISE EXCEPTION 'admin_account_cannot_be_deleted' USING ERRCODE = 'P0001',
      HINT = 'Remove the admin role (public.user_roles) before deleting this account.';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_refuse_admin_account_deletion(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- OPF-01 ----------------------------------------------------------------------------------------

ALTER TABLE public.content_reports ALTER COLUMN reporter_user_id DROP NOT NULL;
ALTER TABLE public.content_reports ADD COLUMN IF NOT EXISTS purge_after timestamptz;
ALTER TABLE public.moderation_action_log ADD COLUMN IF NOT EXISTS purge_after timestamptz;
COMMENT ON COLUMN public.content_reports.purge_after IS
  'OPF-01: set when the target account was deleted; the row is kept (pseudonymous ids) until then. FX-03: unless that account was suspended or actioned, the snapshot holds only ids and timestamps and the notes are cleared.';
COMMENT ON COLUMN public.moderation_action_log.purge_after IS
  'OPF-01: set when the target or acting account was deleted; the row is kept until then.';
COMMENT ON COLUMN public.content_reports.reporter_user_id IS
  'NULL when the reporter deleted their account (OPF-01); the report stays for the target''s moderation.';

-- The log stays append-only. Account deletion may clear a reporter's id and mark rows for
-- retention; the retention job may delete rows past purge_after. R6V-02: both exceptions need
-- the table owner as current_user (the SECURITY DEFINER deletion and retention functions run as
-- it; service_role cannot become it), on top of the transaction-local flag those functions set.
-- Account deletion no longer deletes log rows at all. TRUNCATE is refused and revoked.
CREATE OR REPLACE FUNCTION public.moderation_action_log_append_only_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_owner boolean;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'moderation_action_log is append-only';
  END IF;
  SELECT c.relowner = (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user)
    INTO v_owner FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID;

  IF TG_OP = 'DELETE'
     AND v_owner IS TRUE
     AND current_setting('saker.moderation_retention', true) = 'on'
     AND OLD.purge_after IS NOT NULL AND OLD.purge_after < now() THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND v_owner IS TRUE
     AND current_setting('app.account_deletion', true) = 'on'
     AND (NEW.id, NEW.report_id, NEW.actor_kind, NEW.event_type, NEW.target_type, NEW.target_id,
          NEW.target_owner_user_id, NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.report_id, OLD.actor_kind, OLD.event_type, OLD.target_type, OLD.target_id,
          OLD.target_owner_user_id, OLD.created_at)
     -- FX-03: the only metadata change allowed is dropping the free-text reviewer_note.
     AND (NEW.metadata = OLD.metadata OR NEW.metadata = OLD.metadata - 'reviewer_note')
     AND (NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id OR NEW.actor_user_id IS NULL) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'moderation_action_log is append-only';
END;
$function$;
CREATE TRIGGER trg_moderation_action_log_no_truncate
  BEFORE TRUNCATE ON public.moderation_action_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.moderation_action_log_append_only_guard();
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.moderation_action_log FROM PUBLIC, anon, authenticated, service_role;

-- FX-03: the full content of reports about a deleted account (snapshot, excerpts, notes) is kept
-- only when the account was socially suspended (now or earlier) or had a moderation action taken
-- against it: a hidden post or comment, a suspension, a report resolved with an action, or a
-- hidden federation publication. Owner decision: ban records are kept 365 days.
CREATE FUNCTION private.saker_deletion_keeps_moderation_content(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.social_account_moderation AS sam
                  WHERE sam.user_id = p_user_id AND (sam.is_suspended OR sam.suspended_at IS NOT NULL))
      OR EXISTS (SELECT 1 FROM public.moderation_action_log AS mal
                  WHERE mal.actor_kind IN ('moderator', 'system')
                    AND mal.event_type IN ('post_hidden', 'comment_hidden', 'social_account_suspended')
                    AND (mal.target_owner_user_id = p_user_id
                         OR (mal.target_type = 'user_profile' AND mal.target_id = p_user_id)))
      OR EXISTS (SELECT 1 FROM public.content_reports AS cr
                  WHERE (cr.target_owner_user_id = p_user_id
                         OR (cr.target_type = 'user_profile' AND cr.target_id = p_user_id))
                    AND cr.resolution_code IN ('action_hide_post', 'action_hide_comment',
                                               'action_suspend_social_account'))
      OR EXISTS (SELECT 1 FROM private.saker_publication_moderation_requests AS m
                   JOIN private.saker_publication_report_cases AS c ON c.report_id = m.report_id
                  WHERE m.action = 'hide' AND c.target_owner_id = p_user_id);
$function$;

-- FX-03: a JSON object reduced to the listed keys (ids and timestamps), marked as scrubbed.
CREATE FUNCTION private.saker_scrub_jsonb_keep(p_value jsonb, p_keep text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT coalesce(pg_catalog.jsonb_object_agg(e.key, e.value) FILTER (WHERE e.key = ANY (p_keep)),
                  '{}'::jsonb) || '{"scrubbed": true}'::jsonb
    FROM pg_catalog.jsonb_each(CASE WHEN pg_catalog.jsonb_typeof(p_value) = 'object'
                                    THEN p_value ELSE '{}'::jsonb END) AS e;
$function$;
REVOKE ALL ON FUNCTION private.saker_deletion_keeps_moderation_content(uuid),
  private.saker_scrub_jsonb_keep(jsonb, text[])
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.saker_deletion_retain_moderation(p_user_id uuid)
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
   WHERE cr.target_owner_user_id = p_user_id
      OR (cr.target_type = 'user_profile' AND cr.target_id = p_user_id);
  UPDATE public.content_reports AS cr
     SET purge_after = least(coalesce(cr.purge_after, v_purge), v_purge),
         target_preview_snapshot = CASE WHEN v_keep THEN cr.target_preview_snapshot
           ELSE private.saker_scrub_jsonb_keep(cr.target_preview_snapshot,
                  ARRAY['post_id', 'comment_id', 'parent_comment_id', 'author_id', 'user_id',
                        'post_date', 'created_at'])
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
            OR mal.target_owner_user_id = p_user_id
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
        OR mal.target_owner_user_id = p_user_id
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

-- Keyed hash of deleted suspended identities. The key never leaves the database.
CREATE TABLE private.saker_identity_hash_key (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  key bytea NOT NULL CHECK (octet_length(key) >= 32),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.saker_identity_hash_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_identity_hash_key FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.saker_identity_hash_key (key) VALUES (extensions.gen_random_bytes(32))
  ON CONFLICT (id) DO NOTHING;
COMMENT ON TABLE private.saker_identity_hash_key IS
  'OPF-01: HMAC key for private.deleted_suspended_identities. Generated by the migration; rotating it forgets every recorded identity.';

CREATE TABLE private.deleted_suspended_identities (
  email_hash bytea PRIMARY KEY CHECK (octet_length(email_hash) = 32),
  suspension_reason text CHECK (suspension_reason IS NULL OR char_length(suspension_reason) <= 120),
  suspended_until timestamptz NOT NULL,
  purge_after timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.deleted_suspended_identities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.deleted_suspended_identities FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.deleted_suspended_identities IS
  'OPF-01: HMAC-SHA256 of the normalised email of a socially suspended account that was deleted; no other identity data. Purged after purge_after (365 days).';

CREATE TABLE private.deleted_suspended_identity_matches (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  suspended_until timestamptz NOT NULL,
  matched_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.deleted_suspended_identity_matches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.deleted_suspended_identity_matches FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.deleted_suspended_identity_matches IS
  'OPF-01: accounts suspended because their email matched a deleted suspended account; the suspension is lifted after suspended_until.';

ALTER TABLE public.social_account_moderation DROP CONSTRAINT chk_social_account_moderation_source;
ALTER TABLE public.social_account_moderation ADD CONSTRAINT chk_social_account_moderation_source
  CHECK (suspension_source IS NULL OR suspension_source = ANY (ARRAY['admin'::text, 'moderator'::text, 'system'::text]));

-- Lower case, trimmed, '+tag' removed from the local part.
CREATE FUNCTION private.saker_identity_email_hash(p_email text)
RETURNS bytea
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE WHEN nullif(pg_catalog.btrim(coalesce(p_email, '')), '') IS NULL THEN NULL
    ELSE extensions.hmac(
      convert_to(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.btrim(p_email)),
                                           '\+[^@]*@', '@'), 'UTF8'),
      (SELECT k.key FROM private.saker_identity_hash_key AS k WHERE k.id),
      'sha256')
  END;
$function$;

CREATE FUNCTION private.saker_record_deleted_suspended_identity(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_hash bytea;
  v_reason text;
  v_until timestamptz := now() + interval '365 days';
BEGIN
  SELECT sam.suspension_reason INTO v_reason
    FROM public.social_account_moderation AS sam
   WHERE sam.user_id = p_user_id AND sam.is_suspended;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  SELECT private.saker_identity_email_hash(u.email) INTO v_hash FROM auth.users AS u WHERE u.id = p_user_id;
  IF v_hash IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO private.deleted_suspended_identities AS d (email_hash, suspension_reason, suspended_until, purge_after)
  VALUES (v_hash, left(v_reason, 120), v_until, v_until)
  ON CONFLICT (email_hash) DO UPDATE
    SET suspension_reason = excluded.suspension_reason,
        suspended_until = greatest(d.suspended_until, excluded.suspended_until),
        purge_after = greatest(d.purge_after, excluded.purge_after),
        recorded_at = now();
  RETURN true;
END;
$function$;

CREATE FUNCTION private.saker_flag_returning_suspended_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_until timestamptz;
BEGIN
  SELECT d.suspended_until INTO v_until
    FROM private.deleted_suspended_identities AS d
   WHERE d.email_hash = private.saker_identity_email_hash(NEW.email)
     AND d.suspended_until > now();
  IF v_until IS NULL THEN
    RETURN NEW;
  END IF;
  -- Flag, not block: social suspension (hidden from others, no posting or social actions);
  -- the person can still sign in, export and delete. Support can lift it as usual.
  INSERT INTO public.social_account_moderation AS sam
    (user_id, is_suspended, suspension_reason, suspension_source, suspended_at)
  VALUES (NEW.id, true, 'Matches a deleted suspended account', 'system', now())
  ON CONFLICT (user_id) DO UPDATE
    SET is_suspended = true,
        suspension_reason = excluded.suspension_reason,
        suspension_source = excluded.suspension_source,
        suspended_at = excluded.suspended_at,
        lifted_at = NULL,
        lifted_by_user_id = NULL
    WHERE NOT sam.is_suspended;
  INSERT INTO private.deleted_suspended_identity_matches AS m (user_id, suspended_until)
  VALUES (NEW.id, v_until)
  ON CONFLICT (user_id) DO UPDATE SET suspended_until = greatest(m.suspended_until, excluded.suspended_until);
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_identity_email_hash(text),
  private.saker_record_deleted_suspended_identity(uuid),
  private.saker_flag_returning_suspended_identity()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER saker_flag_returning_suspended_identity
  AFTER INSERT OR UPDATE OF email ON auth.users
  FOR EACH ROW
  WHEN (NEW.email IS NOT NULL)
  EXECUTE FUNCTION private.saker_flag_returning_suspended_identity();

-- R6V-03 (OPF-01 on the federation path) ------------------------------------------------------
-- Publication report cases about a deleted account's publications or comments are kept with
-- its id as a pseudonym and purged after 365 days, like content_reports; cases it filed are
-- kept without the reporter id or note. The owner columns lose their ON DELETE CASCADE (the
-- ids stay as pseudonyms) and the reporter becomes ON DELETE SET NULL. A deleted operator's own
-- triage and moderation receipts are still removed (unchanged).
ALTER TABLE private.saker_publication_report_cases
  DROP CONSTRAINT saker_publication_report_cases_target_owner_id_fkey,
  DROP CONSTRAINT saker_publication_report_cases_publication_owner_id_fkey,
  DROP CONSTRAINT saker_publication_report_cases_reporter_id_fkey,
  ALTER COLUMN reporter_id DROP NOT NULL,
  ADD COLUMN purge_after timestamptz;
ALTER TABLE private.saker_publication_report_cases
  ADD CONSTRAINT saker_publication_report_cases_reporter_id_fkey
  FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL;
COMMENT ON COLUMN private.saker_publication_report_cases.purge_after IS
  'R6V-03: set when the target author or publication owner was deleted; the case is kept (pseudonymous ids) until then. FX-03: unless the target author was suspended or actioned, evidence keeps only ids and revisions and the notes are removed.';
COMMENT ON TABLE private.saker_publication_report_cases IS 'Private operator evidence for explicit visible publication reports. No legacy target IDs/profile hydration or federation broadcast. R6V-03: when the target author or publication owner deletes the account the case is kept (ids as pseudonyms) until purge_after (365 days); when the reporter deletes the account the case stays without reporter_id or reporter_note. Withdrawal alone does not erase operator evidence. Intake does not establish operator triage or takedown acceptance.';

-- FX-03: reduce publication report cases to ids, reason, status and timestamps (evidence keeps
-- its ids and revisions only; reporter note and operator/moderation review notes removed).
CREATE FUNCTION private.saker_publication_scrub_cases(p_report_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  IF coalesce(cardinality(p_report_ids), 0) = 0 THEN
    RETURN 0;
  END IF;
  UPDATE private.saker_publication_report_cases AS c
     SET evidence = private.saker_scrub_jsonb_keep(c.evidence,
           ARRAY['evidence_version', 'kind', 'post_id', 'comment_id', 'parent_comment_id',
                 'publication_revision', 'comment_read_version']),
         reporter_note = NULL
   WHERE c.report_id = ANY (p_report_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  DELETE FROM private.saker_publication_operator_notes WHERE report_id = ANY (p_report_ids);
  DELETE FROM private.saker_publication_moderation_notes WHERE report_id = ANY (p_report_ids);
  RETURN v_count;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_publication_scrub_cases(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, saker_publication_executor;

CREATE OR REPLACE FUNCTION private.saker_publication_purge_reports(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
 v_purge timestamptz := now() + interval '365 days';
BEGIN
 -- Auth lock first prevents an admitted operator/report command racing cleanup.
 PERFORM 1 FROM auth.users WHERE id=p_user FOR UPDATE;
 DELETE FROM private.saker_publication_operator_grants WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_moderation_notes WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_moderation_requests WHERE operator_id=p_user;
 UPDATE private.saker_publication_report_cases SET last_reviewer_id=NULL,last_review_request_id=NULL WHERE last_reviewer_id=p_user;
 DELETE FROM private.saker_publication_operator_notes WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_operator_requests WHERE operator_id=p_user;
 -- R6V-03: cases about this account's content are kept for ban-evasion review, 365 days.
 UPDATE private.saker_publication_report_cases
    SET purge_after=least(coalesce(purge_after,v_purge),v_purge)
  WHERE target_owner_id=p_user OR publication_owner_id=p_user;
 -- FX-03: unless the account was suspended or actioned, cases about its own posts and comments
 -- keep only ids, reason, status and timestamps: the excerpts, media, notes and review notes go.
 IF NOT private.saker_deletion_keeps_moderation_content(p_user) THEN
  PERFORM private.saker_publication_scrub_cases(array_agg(report_id))
     FROM private.saker_publication_report_cases WHERE target_owner_id=p_user;
 END IF;
 -- Cases this account filed stay (they concern someone else) without its id or note.
 UPDATE private.saker_publication_report_cases
    SET reporter_id=NULL,reporter_note=NULL
  WHERE reporter_id=p_user;
 DELETE FROM private.saker_publication_report_requests WHERE owner_id=p_user;
END $$;
REVOKE ALL ON FUNCTION private.saker_publication_purge_reports(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;

CREATE FUNCTION private.saker_purge_deleted_account_moderation()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_reports integer;
  v_log integer;
  v_identities integer;
  v_lifted integer;
  v_publication integer;
  v_scrubbed integer;
  v_orphan uuid;
  v_orphans integer := 0;
BEGIN
  PERFORM set_config('saker.moderation_retention', 'on', true);
  DELETE FROM public.moderation_action_log WHERE purge_after < now();
  GET DIAGNOSTICS v_log = ROW_COUNT;
  DELETE FROM public.content_reports WHERE purge_after < now();
  GET DIAGNOSTICS v_reports = ROW_COUNT;
  PERFORM set_config('saker.moderation_retention', 'off', true);
  -- N4: an account removed without delete_account_owned_data (a dashboard or other direct
  -- Auth deletion) left its reports and log rows in clear with no purge_after. Each such
  -- target account gets the same treatment as a deletion through the RPC: the 365 days
  -- start now, and unless the account was actioned (the keep-if-actioned rule of
  -- private.saker_deletion_keeps_moderation_content; its suspension record went with the
  -- Auth row, but hidden content, actioned reports and the log stay) the snapshot and notes
  -- are scrubbed. Reports and log rows it filed lose its id and note.
  FOR v_orphan IN
    SELECT DISTINCT o.user_id
      FROM (SELECT cr.target_owner_user_id AS user_id FROM public.content_reports AS cr
             WHERE cr.purge_after IS NULL
            UNION ALL
            SELECT cr.target_id FROM public.content_reports AS cr
             WHERE cr.purge_after IS NULL AND cr.target_type = 'user_profile'
            UNION ALL
            SELECT mal.target_owner_user_id FROM public.moderation_action_log AS mal
             WHERE mal.purge_after IS NULL
            UNION ALL
            SELECT mal.target_id FROM public.moderation_action_log AS mal
             WHERE mal.purge_after IS NULL AND mal.target_type = 'user_profile') AS o
     WHERE o.user_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = o.user_id)
  LOOP
    PERFORM private.saker_deletion_retain_moderation(v_orphan);
    v_orphans := v_orphans + 1;
  END LOOP;
  PERFORM set_config('app.account_deletion', 'off', true);
  -- R6V-03: publication report cases. An account removed without delete_account_owned_data
  -- (no purge_after yet) starts its 365 days here; a reporter removed that way loses the note.
  -- FX-03: the suspension record of such an account is already gone, so its cases are scrubbed
  -- unless an operator hid the reported content.
  WITH started AS (
    UPDATE private.saker_publication_report_cases AS c
       SET purge_after = now() + interval '365 days'
     WHERE c.purge_after IS NULL
       AND (NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = c.target_owner_id)
            OR NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = c.publication_owner_id))
    RETURNING c.report_id, c.target_owner_id
  )
  SELECT private.saker_publication_scrub_cases(array_agg(s.report_id))
    INTO v_scrubbed
    FROM started AS s
   WHERE NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = s.target_owner_id)
     AND NOT EXISTS (SELECT 1 FROM private.saker_publication_moderation_requests AS m
                      WHERE m.report_id = s.report_id AND m.action = 'hide');
  UPDATE private.saker_publication_report_cases AS c
     SET reporter_note = NULL
   WHERE c.reporter_id IS NULL AND c.reporter_note IS NOT NULL;
  DELETE FROM private.saker_publication_report_cases WHERE purge_after < now();
  GET DIAGNOSTICS v_publication = ROW_COUNT;
  DELETE FROM private.deleted_suspended_identities WHERE purge_after < now();
  GET DIAGNOSTICS v_identities = ROW_COUNT;
  -- Lift the automatic suspensions whose period ended (only ones this job's trigger set).
  WITH ended AS (
    DELETE FROM private.deleted_suspended_identity_matches AS m
     WHERE m.suspended_until <= now()
    RETURNING m.user_id
  )
  UPDATE public.social_account_moderation AS sam
     SET is_suspended = false, lifted_at = now()
    FROM ended
   WHERE sam.user_id = ended.user_id AND sam.is_suspended AND sam.suspension_source = 'system';
  GET DIAGNOSTICS v_lifted = ROW_COUNT;
  RETURN jsonb_build_object('content_reports', v_reports, 'moderation_action_log', v_log,
                            'publication_report_cases', v_publication,
                            'orphaned_accounts', v_orphans,
                            'identities', v_identities, 'lifted_suspensions', v_lifted);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_purge_deleted_account_moderation() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.saker_sync_delete_account_owned_data_core(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _reassigned_event_instances INT := 0;
  _deleted_moderation_action_log INT := 0;
  _deleted_content_reports INT := 0;
  _deleted_fasting_sessions INT := 0;
  _deleted_recovery_sessions INT := 0;
  _deleted_planned_workouts INT := 0;
  _deleted_planned_recovery_sessions INT := 0;
  _deleted_training_programs INT := 0;
  _deleted_routines INT := 0;
  _deleted_workouts INT := 0;
  _deleted_food_logs INT := 0;
  _deleted_custom_foods INT := 0;
  _deleted_weight_logs INT := 0;
  _deleted_health_activities INT := 0;
  _deleted_user_exercises INT := 0;
  _deleted_user_settings INT := 0;
  _deleted_comment_likes INT := 0;
  _deleted_post_likes INT := 0;
  _deleted_post_comments INT := 0;
  _deleted_passport_linked_posts INT := 0;
  _deleted_user_posts INT := 0;
  _deleted_user_event_participations INT := 0;
  _deleted_event_instances INT := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  PERFORM set_config('app.account_deletion', 'on', true);

  WITH shared_instances AS (
    SELECT
      ei.id,
      MIN(uep.user_id::TEXT)::UUID AS replacement_user_id
    FROM public.event_instances ei
    JOIN public.user_event_participations uep
      ON uep.event_instance_id = ei.id
    WHERE ei.created_by_user_id = p_user_id
      AND uep.user_id <> p_user_id
    GROUP BY ei.id
  )
  UPDATE public.event_instances ei
     SET created_by_user_id = shared_instances.replacement_user_id,
         updated_at = now()
    FROM shared_instances
   WHERE ei.id = shared_instances.id
     AND shared_instances.replacement_user_id IS NOT NULL;

  GET DIAGNOSTICS _reassigned_event_instances = ROW_COUNT;

  -- Round 6 (OPF-01): reports and moderation log rows about this account (as the target or
  -- a moderator) are kept, pseudonymised and purged after 365 days; reports it filed about
  -- other accounts are kept without the reporter. See private.saker_deletion_retain_moderation.
  SELECT r.deleted_reports, r.deleted_log_rows
    INTO _deleted_content_reports, _deleted_moderation_action_log
    FROM private.saker_deletion_retain_moderation(p_user_id) AS r;

  SELECT COUNT(*)
    INTO _deleted_passport_linked_posts
    FROM public.user_posts up
   WHERE up.user_id = p_user_id
     AND (
       up.post_type = 'passport'
       OR up.passport_entry_id IS NOT NULL
       OR COALESCE(up.passport_payload ->> 'participation_id', '') <> ''
     );

  DELETE FROM public.comment_likes cl
   WHERE cl.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.post_comments pc
         WHERE pc.id = cl.comment_id
           AND (
             pc.user_id = p_user_id
             OR EXISTS (
               SELECT 1
                 FROM public.user_posts up
                WHERE up.id = pc.post_id
                  AND up.user_id = p_user_id
             )
           )
      );

  GET DIAGNOSTICS _deleted_comment_likes = ROW_COUNT;

  DELETE FROM public.post_likes pl
   WHERE pl.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = pl.post_id
           AND up.user_id = p_user_id
      );

  GET DIAGNOSTICS _deleted_post_likes = ROW_COUNT;

  DELETE FROM public.post_comments pc
   WHERE pc.user_id = p_user_id
      OR EXISTS (
        SELECT 1
          FROM public.user_posts up
         WHERE up.id = pc.post_id
           AND up.user_id = p_user_id
      );

  GET DIAGNOSTICS _deleted_post_comments = ROW_COUNT;

  DELETE FROM public.user_posts up
   WHERE up.user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_posts = ROW_COUNT;

  DELETE FROM public.fasting_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_fasting_sessions = ROW_COUNT;

  DELETE FROM public.recovery_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_recovery_sessions = ROW_COUNT;

  DELETE FROM public.planned_workouts
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_planned_workouts = ROW_COUNT;

  DELETE FROM public.planned_recovery_sessions
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_planned_recovery_sessions = ROW_COUNT;

  DELETE FROM public.training_programs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_training_programs = ROW_COUNT;

  DELETE FROM public.routines
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_routines = ROW_COUNT;

  DELETE FROM public.workouts
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_workouts = ROW_COUNT;

  DELETE FROM public.food_logs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_food_logs = ROW_COUNT;

  DELETE FROM public.custom_foods
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_custom_foods = ROW_COUNT;

  DELETE FROM public.weight_logs
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_weight_logs = ROW_COUNT;

  DELETE FROM public.health_activities
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_health_activities = ROW_COUNT;

  DELETE FROM public.user_exercises
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_exercises = ROW_COUNT;

  DELETE FROM public.user_settings
   WHERE id = p_user_id;

  GET DIAGNOSTICS _deleted_user_settings = ROW_COUNT;

  DELETE FROM public.user_event_participations
   WHERE user_id = p_user_id;

  GET DIAGNOSTICS _deleted_user_event_participations = ROW_COUNT;

  DELETE FROM public.event_instances
   WHERE created_by_user_id = p_user_id;

  GET DIAGNOSTICS _deleted_event_instances = ROW_COUNT;

  RETURN jsonb_build_object(
    'shared_event_instances_reassigned', _reassigned_event_instances,
    'explicitly_deleted', jsonb_build_object(
      'moderation_action_log', _deleted_moderation_action_log,
      'content_reports', _deleted_content_reports,
      'comment_likes', _deleted_comment_likes,
      'post_likes', _deleted_post_likes,
      'post_comments', _deleted_post_comments,
      'passport_linked_posts', _deleted_passport_linked_posts,
      'user_posts', _deleted_user_posts,
      'fasting_sessions', _deleted_fasting_sessions,
      'recovery_sessions', _deleted_recovery_sessions,
      'planned_workouts', _deleted_planned_workouts,
      'planned_recovery_sessions', _deleted_planned_recovery_sessions,
      'training_programs', _deleted_training_programs,
      'routines', _deleted_routines,
      'workouts', _deleted_workouts,
      'food_logs', _deleted_food_logs,
      'custom_foods', _deleted_custom_foods,
      'weight_logs', _deleted_weight_logs,
      'health_activities', _deleted_health_activities,
      'user_exercises', _deleted_user_exercises,
      'user_settings', _deleted_user_settings,
      'user_event_participations', _deleted_user_event_participations,
      'event_instances', _deleted_event_instances
    ),
    'auth_cascade_expected', jsonb_build_array(
      'equipment_brands',
      'garmin_credentials',
      'health_daily_summaries',
      'notifications',
      'nutrition_checkins',
      'nutrition_goal_plans',
      'nutrition_goal_preferences',
      'nutrition_goal_targets',
      'recipes',
      'social_account_moderation',
      'tdee_excluded_days',
      'tdee_history',
      'user_blocks',
      'user_follows',
      'user_profiles',
      'water_logs'
    )
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '30s'
AS $function$
DECLARE
 v_progression jsonb;
 v_food jsonb;
 v_result jsonb;
 v_food_requests integer;
 v_food_rate_events integer;
 v_arena jsonb;
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 -- Round 6 (OPF-02): an account holding the admin role is never deleted (its audit trail and
 -- the only admin must not disappear); remove the role first. Raised before anything else.
 PERFORM private.saker_refuse_admin_account_deletion(p_user_id);
 -- Round 6 (OPF-01): a socially suspended account leaves a keyed hash of its email, so a new
 -- account with the same address is flagged (suspended) for the rest of the period.
 PERFORM private.saker_record_deleted_suspended_identity(p_user_id);
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 -- Round 5 (DBF5-02 / D5-01): the canonical barrier order (private.saker_table_barrier_order(),
 -- the push order): nutrition, weight, water, then the training tables as in
 -- private.saker_planner_lock_tables().
 LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,
  public.library_favorites,public.nutrition_goal_plans,public.nutrition_checkins,
  public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,
  public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
 LOCK TABLE public.planned_workout_exercises,public.planned_workout_sets,public.planned_workout_steps,
   public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.health_activities IN EXCLUSIVE MODE;
 LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 v_progression := private.progression_purge_user(p_user_id);
 v_food := private.saker_unlink_account_food_data(p_user_id);
 v_result := private.saker_sync_delete_account_owned_data_core(p_user_id);
 -- Food-log idempotency copies and rate-limit timestamps have no foreign key
 -- to the account, so remove them explicitly (security review SE-02).
 DELETE FROM public.food_log_client_requests WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_requests = ROW_COUNT;
 DELETE FROM public.food_log_rate_limit_events WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_rate_events = ROW_COUNT;
 -- Arena rows reference the account with ON DELETE SET NULL, so they would outlive
 -- it (round 2, BE2-03).
 v_arena := private.saker_delete_account_arena_data(p_user_id);
 IF jsonb_typeof(v_result -> 'explicitly_deleted') = 'object' THEN
  v_result := jsonb_set(v_result, '{explicitly_deleted}', (v_result -> 'explicitly_deleted')
    || jsonb_build_object('food_log_client_requests', v_food_requests,
                          'food_log_rate_limit_events', v_food_rate_events)
    || v_arena);
 END IF;
 -- Source deletes above may have re-enqueued (or recorded a failed
 -- enqueue); drop those rows again.
 DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
 DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
 IF jsonb_typeof(v_result) = 'object' THEN
  RETURN v_result || jsonb_build_object('progression', v_progression, 'shared_food', v_food);
 END IF;
 RETURN v_result;
END $function$;

DO $r6cron$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'pg_cron is not installed; round-6 retention jobs not scheduled';
    RETURN;
  END IF;
  -- OPF-02: the read-log retention goes through the one function the append-only trigger allows.
  PERFORM cron.schedule('saker-admin-audit-read-retention', '53 4 * * *',
    $job$SELECT private.saker_purge_admin_audit_reads()$job$);
  -- OPF-01
  PERFORM cron.schedule('saker-deleted-account-moderation-retention', '13 5 * * *',
    $job$SELECT private.saker_purge_deleted_account_moderation()$job$);
END
$r6cron$;

-- OP-AU-02 --------------------------------------------------------------------------------------

CREATE FUNCTION saker_semantic.billing_carry_ai_usage(p_from uuid, p_to uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_month date := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_day date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_rows integer;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'Invalid AI usage carry.' USING ERRCODE = '22023';
  END IF;
  IF p_from = p_to THEN
    RETURN pg_catalog.jsonb_build_object('status', 'same_account');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_to) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user');
  END IF;
  -- The hosted-AI lock order: account locks first (ascending id, so two carries cannot
  -- deadlock), as ai_reserve takes the account's lock.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('saker-hosted-ai:' || x.id::text, 0))
     FROM (SELECT unnest(ARRAY[p_from, p_to]) AS id ORDER BY 1) AS x;
  -- The larger figure wins: idempotent for retried webhooks and for transfers back and forth.
  INSERT INTO private.ai_usage_ledger AS l
    (user_id, month, model, request_count, input_tokens, output_tokens, cache_read_tokens,
     cache_write_tokens, cost_micro_usd, updated_at)
  SELECT p_to, s.month, s.model, s.request_count, s.input_tokens, s.output_tokens,
         s.cache_read_tokens, s.cache_write_tokens, s.cost_micro_usd, pg_catalog.now()
    FROM private.ai_usage_ledger AS s
   WHERE s.user_id = p_from AND s.month = v_month
  ON CONFLICT (user_id, month, model) DO UPDATE
    SET request_count = greatest(l.request_count, excluded.request_count),
        input_tokens = greatest(l.input_tokens, excluded.input_tokens),
        output_tokens = greatest(l.output_tokens, excluded.output_tokens),
        cache_read_tokens = greatest(l.cache_read_tokens, excluded.cache_read_tokens),
        cache_write_tokens = greatest(l.cache_write_tokens, excluded.cache_write_tokens),
        cost_micro_usd = greatest(l.cost_micro_usd, excluded.cost_micro_usd),
        updated_at = pg_catalog.now();
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  INSERT INTO private.ai_user_daily_spend AS d (user_id, day, cost_micro_usd)
  SELECT p_to, s.day, s.cost_micro_usd
    FROM private.ai_user_daily_spend AS s
   WHERE s.user_id = p_from AND s.day = v_day
  ON CONFLICT (user_id, day) DO UPDATE
    SET cost_micro_usd = greatest(d.cost_micro_usd, excluded.cost_micro_usd);
  RETURN pg_catalog.jsonb_build_object('status', 'carried', 'ledger_rows', v_rows);
END;
$function$;
REVOKE ALL ON FUNCTION saker_semantic.billing_carry_ai_usage(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_carry_ai_usage(uuid, uuid) TO saker_semantic;
COMMENT ON FUNCTION saker_semantic.billing_carry_ai_usage(uuid, uuid) IS
  'OP-AU-02: on a RevenueCat TRANSFER the target account takes the larger of its own and the source''s AI usage for the current UTC month and day. Saker API role only.';

-- OP-DB-02 / OPA-01 / OPA-02 --------------------------------------------------------------------

-- Event results: own rows (and a verified admin) only. Other people's results come from
-- get_arena_event, filtered below.
DROP POLICY IF EXISTS arena_event_results_select_visible_event ON public.arena_event_results;
DROP POLICY IF EXISTS "arena event results readable by event access" ON public.arena_event_results;

-- Waves carry no personal data, but the official-event branch skipped the block check.
DROP POLICY IF EXISTS arena_event_waves_select_visible_event ON public.arena_event_waves;
CREATE POLICY arena_event_waves_select_admin ON public.arena_event_waves
  FOR SELECT TO authenticated USING ((SELECT public.is_verified_admin()));

-- arena_can_read_event already lets an active participant read the event, with the block
-- and hidden-owner checks.
DROP POLICY IF EXISTS arena_events_select_participant ON public.arena_events;

-- An event host no longer sees entries of people who blocked them (or whom they blocked),
-- nor of suspended or deleting accounts; fellow room participants likewise. The helpers take
-- a row id, so they answer only about rows the caller could already reach (no block oracle).
CREATE FUNCTION public.arena_can_see_event_entry(p_entry_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.arena_event_entries AS entry
      JOIN public.arena_events AS event ON event.id = entry.event_id
     WHERE entry.id = p_entry_id
       AND (entry.user_id = (SELECT auth.uid())
            OR (event.owner_user_id = (SELECT auth.uid())
                AND NOT private.saker_arena_owner_blocked((SELECT auth.uid()), entry.user_id))));
$function$;

CREATE FUNCTION public.arena_can_see_room_participant(p_participant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.arena_room_participants AS participant
     WHERE participant.id = p_participant_id
       AND (participant.user_id = (SELECT auth.uid())
            OR (public.arena_is_room_participant(participant.room_id)
                AND NOT private.saker_arena_owner_blocked((SELECT auth.uid()), participant.user_id))));
$function$;
REVOKE ALL ON FUNCTION public.arena_can_see_event_entry(uuid), public.arena_can_see_room_participant(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.arena_can_see_event_entry(uuid), public.arena_can_see_room_participant(uuid)
  TO authenticated, service_role;

DROP POLICY IF EXISTS "arena event entries readable by owner or self" ON public.arena_event_entries;
CREATE POLICY "arena event entries readable by owner or self" ON public.arena_event_entries
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.arena_can_see_event_entry(id));

DROP POLICY IF EXISTS "arena participants read room participants" ON public.arena_room_participants;
CREATE POLICY "arena participants read room participants" ON public.arena_room_participants
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.arena_can_see_room_participant(id));

-- Result metadata for other viewers (R6V-04): an allow-list, not a deny pattern. Only top-level
-- scalar values under the keys below are returned; nested objects and arrays, unknown keys and
-- the server's own ids (participantId, entryId, sessionSummaryId) never are. Writers: the Arena
-- realtime service through record_arena_event_result (source, worldId and the ids above plus
-- its own keys); readers: the owner (whole row) and the website's own results (device_role).
-- Heart-rate, power, cadence and energy figures are added only with share_heart_rate.
CREATE FUNCTION private.saker_arena_result_metadata_for_viewer(p_metadata jsonb, p_show_sensors boolean)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_metadata IS NULL OR jsonb_typeof(p_metadata) <> 'object' THEN p_metadata
    ELSE coalesce((
      SELECT jsonb_object_agg(e.key, e.value)
        FROM jsonb_each(public.saker_strip_private_activity_json(p_metadata)) AS e
       WHERE jsonb_typeof(e.value) IN ('string', 'number', 'boolean')
         AND (e.key = ANY (ARRAY['source', 'worldId', 'world_id', 'device_role', 'deviceRole',
                                 'laps', 'lap_count', 'lapCount', 'finish_reason', 'finishReason',
                                 'dnf_reason', 'dnfReason'])
              OR (p_show_sensors IS TRUE
                  AND e.key = ANY (ARRAY['avg_hr', 'max_hr', 'avg_hr_bpm', 'max_hr_bpm',
                                         'avgHr', 'maxHr', 'avgHeartRate', 'maxHeartRate',
                                         'heartRateAvg', 'heartRateMax',
                                         'avg_power_w', 'max_power_w', 'avgPowerWatts', 'maxPowerWatts',
                                         'normalized_power_w', 'normalizedPowerWatts',
                                         'avg_cadence', 'max_cadence', 'avgCadence', 'maxCadence',
                                         'calories', 'kcal', 'kilojoules'])))
    ), '{}'::jsonb)
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_arena_result_metadata_for_viewer(jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_arena_event(p_event_id uuid, p_invite_code text DEFAULT NULL::text)
 RETURNS TABLE(id uuid, owner_user_id uuid, title text, description text, world_id text, route_projection jsonb, scheduled_start_at timestamp with time zone, registration_open_at timestamp with time zone, lobby_open_at timestamp with time zone, visibility text, supported_device_roles text[], max_participants integer, max_spectators integer, status text, metadata jsonb, created_at timestamp with time zone, updated_at timestamp with time zone, waves jsonb, participant_count integer, spectator_count integer, results jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_caller uuid := (select auth.uid());
begin
  if not public.arena_can_read_event(p_event_id, p_invite_code) then
    return;
  end if;

  return query
    select
      event.id,
      event.owner_user_id,
      event.title,
      event.description,
      event.world_id,
      event.route_projection,
      event.scheduled_start_at,
      event.registration_open_at,
      event.lobby_open_at,
      event.visibility,
      event.supported_device_roles,
      event.max_participants,
      event.max_spectators,
      event.status,
      event.metadata,
      event.created_at,
      event.updated_at,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', wave.id,
              'event_id', wave.event_id,
              'label', wave.label,
              'scheduled_start_at', wave.scheduled_start_at,
              'target_distance_meters', wave.target_distance_meters,
              'participant_capacity', wave.participant_capacity,
              'spectator_capacity', wave.spectator_capacity,
              'sort_order', wave.sort_order,
              'metadata', wave.metadata,
              'created_at', wave.created_at,
              'updated_at', wave.updated_at
            )
            order by wave.sort_order, wave.scheduled_start_at, wave.id
          )
          from public.arena_event_waves wave
          where wave.event_id = event.id
        ),
        '[]'::jsonb
      ) as waves,
      (
        select count(*)::integer
        from public.arena_event_entries entry
        where entry.event_id = event.id
          and entry.entry_role = 'participant'
          and entry.status not in ('left', 'cancelled')
      ) as participant_count,
      (
        select count(*)::integer
        from public.arena_event_entries entry
        where entry.event_id = event.id
          and entry.entry_role = 'spectator'
          and entry.status not in ('left', 'cancelled')
      ) as spectator_count,
      -- Round 6 (OP-DB-02): rows of participants blocked either way, suspended or being
      -- deleted are left out; a participant whose profile the viewer cannot see is listed
      -- without identifiers; sensor metadata follows share_heart_rate.
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'id', result.id,
              'event_id', result.event_id,
              'wave_id', result.wave_id,
              'participant_id', case when r.known then result.participant_id end,
              'entry_id', case when r.known then result.entry_id end,
              'user_id', case when r.known then result.user_id end,
              'world_id', result.world_id,
              'finish_time_ms', result.finish_time_ms,
              'rank', result.rank,
              'distance_meters', result.distance_meters,
              'status', result.status,
              'activity_summary_id', case when r.self then result.activity_summary_id end,
              'session_summary_id', case when r.self then result.session_summary_id end,
              'metadata', case when r.self then result.metadata
                               else private.saker_arena_result_metadata_for_viewer(result.metadata, r.known and r.heart_rate) end,
              'recorded_at', result.recorded_at
            )
            order by result.wave_id, result.rank nulls last, result.recorded_at
          )
          from public.arena_event_results result
          cross join lateral (
            select result.user_id is not null and result.user_id = v_caller as self,
                   result.user_id is not null and (
                     result.user_id = v_caller
                     or (v_caller is not null and public._can_see_user(v_caller, result.user_id))) as known,
                   coalesce((select vis.heart_rate
                               from private.saker_post_viewer_visibility(v_caller, result.user_id) as vis), false) as heart_rate
          ) as r
          where result.event_id = event.id
            and (result.user_id is null
                 or result.user_id = v_caller
                 or not (private.saker_arena_owner_blocked(v_caller, result.user_id)
                         or private.saker_account_hidden_from_others(result.user_id)))
        ),
        '[]'::jsonb
      ) as results
    from public.arena_events event
    where event.id = p_event_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_joinable_arena_rooms()
 RETURNS TABLE(id uuid, owner_user_id uuid, room_code text, name text, visibility text, status text, world_id text, room_mode text, host_participant_id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, metadata jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.cleanup_expired_arena_resumes();

  return query
    select
      room.id,
      room.owner_user_id,
      room.room_code,
      room.name,
      room.visibility,
      room.status,
      room.world_id,
      room.room_mode,
      room.host_participant_id,
      room.created_at,
      room.ended_at,
      room.metadata
    from public.arena_rooms room
    where room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
      and not private.saker_arena_owner_blocked((select auth.uid()), room.owner_user_id)
      and exists (
        select 1
        from public.arena_room_participants participant
        where participant.room_id = room.id
          and participant.connection_status = 'active'
      )
      and (
        (
          room.visibility = 'public'
          and room.room_mode = 'public_room'
        )
        or (
          coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) is false
          and room.visibility = 'private'
          and room.room_mode = 'private_room'
          and public.saker_are_friends((select auth.uid()), room.owner_user_id)
          -- Round 6 (OPA-01): a friend's room is their Arena presence; shown only when they
          -- turned on arena_presence_visible (default off), as in list_saker_arena_friends.
          and coalesce((
            select privacy.arena_presence_visible
              from public.user_privacy_settings privacy
             where privacy.user_id = room.owner_user_id
          ), false)
        )
      )
    order by room.created_at desc
    limit 50;
end;
$function$;

-- OPB-03 ----------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_verified_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- aal2 is not enough on its own: a session refreshed for weeks keeps it. The second factor
  -- itself must have been entered within 12 hours (website ADMIN_MFA_MAX_AGE_SECONDS); a
  -- timestamp more than a minute in the future is not trusted.
  SELECT COALESCE(auth.jwt() ->> 'aal', '') = 'aal2'
     AND EXISTS (
       SELECT 1
         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(auth.jwt() -> 'amr') = 'array'
                                        THEN auth.jwt() -> 'amr' ELSE '[]'::jsonb END) AS m(entry)
        WHERE jsonb_typeof(m.entry) = 'object'
          AND m.entry ->> 'method' IN ('totp', 'mfa/totp', 'mfa/phone', 'mfa/webauthn')
          AND jsonb_typeof(m.entry -> 'timestamp') = 'number'
          AND (m.entry ->> 'timestamp')::numeric
              BETWEEN extract(epoch FROM now()) - 43200 AND extract(epoch FROM now()) + 60)
     AND public.is_admin((SELECT auth.uid()));
$function$;

-- OP-DB-01 --------------------------------------------------------------------------------------

CREATE FUNCTION private.saker_planned_workout_owner_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.planned_workout_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.planned_workout_id IS NOT DISTINCT FROM OLD.planned_workout_id
     AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.planned_workouts AS pw
                  WHERE pw.id = NEW.planned_workout_id AND pw.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'Planner parent is not owned.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_planned_workout_owner_guard() FROM PUBLIC, anon, authenticated, service_role;

-- Named to run after trg_set_uid_workouts and zz_saker_workout_prepare (which settle user_id).
CREATE TRIGGER zzz_saker_planned_workout_owner
  BEFORE INSERT OR UPDATE OF planned_workout_id, user_id ON public.workouts
  FOR EACH ROW EXECUTE FUNCTION private.saker_planned_workout_owner_guard();
CREATE TRIGGER zzz_saker_planned_workout_owner
  BEFORE INSERT OR UPDATE OF planned_workout_id, user_id ON public.workout_sessions
  FOR EACH ROW EXECUTE FUNCTION private.saker_planned_workout_owner_guard();

-- FX-01 -----------------------------------------------------------------------------------------
-- Shared food cache rows are read by every user and reach their connected AI assistants (food
-- log names, brands, serving descriptions). Every write is normalised, whoever makes it:
-- control characters become spaces, text is trimmed and cut to its bound. The CHECKs back the
-- trigger up; they are added NOT VALID, existing rows are normalised once, then validated.
-- Two passes: line breaks, controls, separators and bidi controls become a space (so words
-- stay apart); invisible format characters that only hide text (zero-width, word joiner and
-- invisible operators, BOM, Arabic letter mark, Mongolian vowel separator, Unicode tag
-- characters used for "ASCII smuggling") are removed.
CREATE FUNCTION private.saker_food_cache_clean_text(p_value text, p_max integer)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT nullif(pg_catalog.left(pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
           p_value,
           '[[:cntrl:]\u0085 - ⁦-⁩]+', ' ', 'g'),
           '[​-‏⁠-⁥⁪-⁯﻿؜᠎\U000E0000-\U000E007F]+', '', 'g')),
           p_max), '');
$function$;

CREATE FUNCTION private.saker_food_cache_clean_categories(p_value text[])
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE WHEN p_value IS NULL THEN NULL ELSE (
    SELECT pg_catalog.array_agg(c.v ORDER BY c.n)
      FROM (SELECT private.saker_food_cache_clean_text(e.v, 80) AS v, e.n
              FROM pg_catalog.unnest(p_value) WITH ORDINALITY AS e(v, n)
             WHERE e.n <= 40) AS c
     WHERE c.v IS NOT NULL) END;
$function$;

-- N1: SECURITY DEFINER (owner postgres, search_path ''), so every writer (authenticated
-- through the RPCs, service_role from the website's /ops console, the table owner) can run
-- the helpers, which stay revoked from the API roles. A name that cleans to nothing stays ''
-- (chk_fc_name_len refuses it; upsert_food_cache skips such an item) except during this
-- migration's one-time normalisation, which sets saker.food_cache_cleanup and gets a
-- placeholder instead.
CREATE FUNCTION private.saker_food_cache_bound_text()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  NEW.name := coalesce(private.saker_food_cache_clean_text(NEW.name, 100),
                       CASE WHEN pg_catalog.current_setting('saker.food_cache_cleanup', true) = 'on'
                            THEN 'Unnamed food' ELSE '' END);
  NEW.brand := private.saker_food_cache_clean_text(NEW.brand, 50);
  NEW.serving_description := private.saker_food_cache_clean_text(NEW.serving_description, 120);
  IF NEW.image_url IS NOT NULL AND (pg_catalog.char_length(NEW.image_url) > 512
                                    OR NEW.image_url ~ '[[:cntrl:][:space:]​-‏⁠-⁯﻿]') THEN
    NEW.image_url := NULL;
  END IF;
  NEW.off_categories := private.saker_food_cache_clean_categories(NEW.off_categories);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_food_cache_clean_text(text, integer),
  private.saker_food_cache_clean_categories(text[]), private.saker_food_cache_bound_text()
  FROM PUBLIC, anon, authenticated, service_role;

-- Named to run after a_saker_account_write_barrier and before trg_vulgarity_food_cache (which
-- then checks the normalised name and brand).
CREATE TRIGGER saker_food_cache_bound_text
  BEFORE INSERT OR UPDATE ON public.food_cache
  FOR EACH ROW EXECUTE FUNCTION private.saker_food_cache_bound_text();

ALTER TABLE public.food_cache
  ADD CONSTRAINT food_cache_serving_description_len
    CHECK (serving_description IS NULL OR char_length(serving_description) <= 120) NOT VALID,
  ADD CONSTRAINT food_cache_image_url_len
    CHECK (image_url IS NULL OR char_length(image_url) <= 512) NOT VALID,
  ADD CONSTRAINT food_cache_text_no_control
    CHECK (name !~ '[[:cntrl:]\u0085 - ​-‏⁠-⁯﻿؜᠎\U000E0000-\U000E007F]'
           AND coalesce(brand, '') !~ '[[:cntrl:]\u0085 - ​-‏⁠-⁯﻿؜᠎\U000E0000-\U000E007F]'
           AND coalesce(serving_description, '') !~ '[[:cntrl:]\u0085 - ​-‏⁠-⁯﻿؜᠎\U000E0000-\U000E007F]') NOT VALID,
  ADD CONSTRAINT food_cache_off_categories_len
    CHECK (off_categories IS NULL OR cardinality(off_categories) <= 40) NOT VALID;

-- Existing rows: the trigger rewrites the text columns of any row outside the bounds. Only
-- serving_description is named, so the vulgarity trigger (UPDATE OF name, brand) stays quiet
-- (an existing name it would refuse cannot abort the migration). Deploy safety: this block
-- never aborts the migration. A name that cleans to nothing becomes 'Unnamed food'
-- (saker.food_cache_cleanup); if the set-based UPDATE fails for any other reason (for
-- example an older NOT VALID constraint an existing row already breaks), each row is retried
-- on its own and a row that still fails is left as it is with a WARNING; a constraint that some
-- row still violates then stays NOT VALID (still enforced on every new write) with a WARNING.
-- Kept as a function (no API role may run it) so the deploy-safety behaviour is tested
-- (supabase/tests/security_hardening_round6_test.sql) and can be re-run by the owner.
CREATE FUNCTION private.saker_food_cache_normalise_existing()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_barcode text;
  v_constraint text;
  v_normalised bigint := 0;
  v_rows bigint;
  v_failed text[] := '{}';
  v_not_valid text[] := '{}';
BEGIN
  PERFORM pg_catalog.set_config('saker.food_cache_cleanup', 'on', true);
  BEGIN
    UPDATE public.food_cache AS fc
       SET serving_description = fc.serving_description
     WHERE (fc.name, fc.brand, fc.serving_description, fc.off_categories)
           IS DISTINCT FROM
           (coalesce(private.saker_food_cache_clean_text(fc.name, 100), 'Unnamed food'),
            private.saker_food_cache_clean_text(fc.brand, 50),
            private.saker_food_cache_clean_text(fc.serving_description, 120),
            private.saker_food_cache_clean_categories(fc.off_categories))
        OR pg_catalog.char_length(coalesce(fc.image_url, '')) > 512
        OR coalesce(fc.image_url, '') ~ '[[:cntrl:][:space:]​-‏⁠-⁯﻿]';
    GET DIAGNOSTICS v_normalised = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'FX-01: set-based food_cache normalisation failed (% %); retrying row by row',
      SQLSTATE, SQLERRM;
    FOR v_barcode IN
      SELECT fc.barcode FROM public.food_cache AS fc
       WHERE (fc.name, fc.brand, fc.serving_description, fc.off_categories)
             IS DISTINCT FROM
             (coalesce(private.saker_food_cache_clean_text(fc.name, 100), 'Unnamed food'),
              private.saker_food_cache_clean_text(fc.brand, 50),
              private.saker_food_cache_clean_text(fc.serving_description, 120),
              private.saker_food_cache_clean_categories(fc.off_categories))
          OR pg_catalog.char_length(coalesce(fc.image_url, '')) > 512
          OR coalesce(fc.image_url, '') ~ '[[:cntrl:][:space:]​-‏⁠-⁯﻿]'
    LOOP
      BEGIN
        UPDATE public.food_cache AS fc
           SET serving_description = fc.serving_description
         WHERE fc.barcode = v_barcode;
        GET DIAGNOSTICS v_rows = ROW_COUNT;
        v_normalised := v_normalised + v_rows;
      EXCEPTION WHEN OTHERS THEN
        v_failed := v_failed || v_barcode;
        RAISE WARNING 'FX-01: food_cache row % not normalised (% %)', v_barcode, SQLSTATE, SQLERRM;
      END;
    END LOOP;
  END;
  PERFORM pg_catalog.set_config('saker.food_cache_cleanup', 'off', true);

  FOREACH v_constraint IN ARRAY ARRAY['food_cache_serving_description_len', 'food_cache_image_url_len',
                                      'food_cache_text_no_control', 'food_cache_off_categories_len'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint AS c
                               WHERE c.conrelid = 'public.food_cache'::regclass
                                 AND c.conname = v_constraint AND NOT c.convalidated);
    BEGIN
      EXECUTE pg_catalog.format('ALTER TABLE public.food_cache VALIDATE CONSTRAINT %I', v_constraint);
    EXCEPTION WHEN check_violation THEN
      v_not_valid := v_not_valid || v_constraint;
      RAISE WARNING 'FX-01: % left NOT VALID (an existing row still violates it; new writes are checked)', v_constraint;
    END;
  END LOOP;
  RETURN pg_catalog.jsonb_build_object('normalised', v_normalised, 'failed', pg_catalog.to_jsonb(v_failed),
                                       'not_valid', pg_catalog.to_jsonb(v_not_valid));
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_food_cache_normalise_existing() FROM PUBLIC, anon, authenticated, service_role;

SELECT private.saker_food_cache_normalise_existing();

-- Post-checks -----------------------------------------------------------------------------------

DO $r6check$
DECLARE
  v_bad text;
BEGIN
  IF has_function_privilege('anon', 'public.revoke_my_ai_connections()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.revoke_my_ai_connections()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.admin_revoke_account_sessions(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.delete_account_owned_data(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'saker_semantic.billing_carry_ai_usage(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('saker_semantic', 'saker_semantic.billing_carry_ai_usage(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'round 6: function grants are wrong';
  END IF;
  SELECT string_agg(c.relname || '.' || p.polname, ', ') INTO v_bad
    FROM pg_policy AS p JOIN pg_class AS c ON c.oid = p.polrelid
   WHERE c.relname = 'arena_event_results' AND p.polcmd IN ('r', '*')
     AND p.polname NOT IN ('arena_event_results_select_own', 'saker_live_account');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'OP-DB-02: unexpected read policies: %', v_bad;
  END IF;
  IF (SELECT confdeltype FROM pg_constraint WHERE conname = 'admin_audit_logs_admin_user_id_fkey') <> 'n' THEN
    RAISE EXCEPTION 'OPF-02: admin_audit_logs foreign key is not ON DELETE SET NULL';
  END IF;
  IF has_table_privilege('service_role', 'public.admin_audit_logs', 'TRUNCATE')
     OR has_table_privilege('service_role', 'public.admin_audit_logs', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.admin_audit_logs', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.admin_audit_logs', 'UPDATE')
     OR has_table_privilege('service_role', 'public.moderation_action_log', 'TRUNCATE') THEN
    RAISE EXCEPTION 'R6V-02: audit log table privileges are wrong';
  END IF;
  -- N1: every writer role runs the food_cache trigger's helpers through the definer.
  IF NOT (SELECT p.prosecdef FROM pg_proc AS p WHERE p.oid = 'private.saker_food_cache_bound_text'::regproc) THEN
    RAISE EXCEPTION 'N1: private.saker_food_cache_bound_text must be SECURITY DEFINER';
  END IF;
  IF (SELECT count(*) FROM private.saker_identity_hash_key) <> 1 THEN
    RAISE EXCEPTION 'OPF-01: identity hash key missing';
  END IF;
END
$r6check$;

NOTIFY pgrst, 'reload schema';

COMMIT;
