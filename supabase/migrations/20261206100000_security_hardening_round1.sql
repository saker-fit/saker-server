-- Forward only: security hardening, round 1 (database findings of the 2026-12-05 review).
--
-- Written against the LIVE definitions of project yhjrpgjglzzwgzvffjmv (ledger head
-- 20261205120000); every function replaced below was compared with the live catalog first.
-- Each change names its finding id.
--
-- Visibility
--   F1      private._can_see_section also requires private._can_see_user (private accounts,
--           blocks, social suspension). The owner still sees everything. This also narrows the
--           two RLS policies that use it (routines_shared_select, uep_select).
--   F5      get_follow_counts returns NULL across a block, like get_user_profile.
--   F6      post detail returns external_id, fit_file_hash and workout/exercise notes to the
--           post owner only (keys kept, value NULL for others; the app does not read them).
--   F7      find_or_create_event_instance never returns another user's created_by_user_id.
--   F3-02   search_users and search_saker_players: private accounts that have not opted in to
--           handle search are listed only to people they are connected with; % and _ are
--           literal; at most 25 rows; a 'user_search' rate limit; anonymous callers get nothing.
--   DB1-01  user_event_participations: direct SELECT is owner-only. Other users' entries are
--           served by get_safe_passport_entries (already used by the app for non-owners).
--   DB1-02  arena_session_summaries: direct SELECT is owner-only. Hosts read room results
--           through get_arena_room_summaries (ranking fields; heart rate only with
--           share_heart_rate; hidden and deleted rows excluded).
-- Integrity and abuse
--   F3-04   FIT imports charge the 'post' rate limit before creating the optional post.
--   F3-05   a session summary may only name an arena room the caller owns or joined.
--   F3-07   preview_arena_room_by_code charges a new 'arena_code' rate limit.
--   F3-09   update_post_caption / update_post_visibility skip deleted and hidden posts.
--   F3-10   at most 20 unrevoked AI connections per account.
--   DB1-03  event_instances_delete compares with the instance id (was a self-comparison) through
--           a definer helper that sees every participation; users cannot attach their own
--           instance to an official event.
-- Grants
--   F3/F3-06, F4, F8  saker_are_friends, arena_can_create_event and import_hevy_workout are
--           internal only (their callers are SECURITY DEFINER functions owned by postgres).
--   F9      pure helper functions are no longer executable by PUBLIC/anon (authenticated and
--           service_role keep them; CHECK constraints need them).
--   DB1-05  write grants that no policy allows are revoked; policies declared TO public are
--           moved to authenticated (only anon/authenticated/service_role hold grants, so
--           equivalent).
--   DB1-06  RLS on private.performance_recompute_queue and private.performance_scoring_versions;
--           the saker_live_account restrictive policy on user_mutes and the race catalog tables.
--   DB1-07  banned_words is no longer readable by clients (_check_vulgarity is SECURITY DEFINER).
-- Account lifecycle
--   SE-02   account deletion removes food_log_client_requests and food_log_rate_limit_events;
--           a daily job keeps 30 days of both.
--   SE-03   a deletion that failed before any data was removed no longer locks the account.
-- Platform-owned objects (applied only when the migration role may change them; on hosted
-- Supabase the role is not the owner, so these steps report a NOTICE and change nothing)
--   B7-01   pg_net schema, functions and queue tables closed to PUBLIC, anon, authenticated.
--   DB1-08  supabase_admin default privileges in public no longer grant to anon/authenticated.
--
-- Not changed here (see the review notes): F3-01, F3-03, the profiles merge and the
-- federation/publication tables (pending owner decisions); DB1-04 (the app reads food_cache
-- with select *); F3-08 beyond the functions rewritten here; private.run_sync_retention
-- (a procedure that commits cannot carry SET search_path; it sets it itself).
-- (public.user_progression_states is dropped in round 4, D4-05.)
--
-- Round 2 (owner-approved items of the second review, added before this migration was applied)
--   D2-01   preview_arena_room_by_code and search_saker_players are VOLATILE, so PostgREST runs
--           them read-write and the rate tokens are always charged.
--   D2-02   user search: an exact handle (whole username, any case, optional @) finds any live,
--           unblocked account; partial matches list only public accounts or accounts with
--           allow_friend_search_by_handle. Deleted/deleting accounts are never listed.
--   DBF-03  friends = mutual accepted follows without a block (saker_are_friends, list_friends,
--           list_saker_arena_friends, get_event_friends_count, website friend RPCs).
--   DBF-04  the website privacy switches (activity_visibility, share_heart_rate,
--           share_lift_numbers, share_bodyweight with athlete_stats_visibility) apply to posts,
--           feeds, post detail, profile stats, compare_users, personal records, the exercise
--           leaderboard, shared routines and arena summaries. Hidden values become NULL (keys
--           kept); the owner sees everything.
--   DBF-05  race verification checks plausibility (start 2000..now, positive duration and
--   F3-01   distance, human pace/speed) and a 15% distance tolerance; implausible device
--           activities earn XP as manual ones; the owner cannot undo a rejection.
--   A2-01   set_planned_workout_skipped and delete_planned_workout (owner-checked RPCs).
--   BE2-04  opaque RevenueCat customer ids (private.billing_customers,
--           get_my_billing_customer_id, saker_semantic billing functions take either id,
--           account_deletion_billing_manifest). Contract in the review notes.
--   W2-02   admin branches of RLS policies use is_verified_admin() (admin and aal2).
--   BE2-03  account deletion removes the account's arena summaries, event entries and
--           results, and anonymizes its room rows.
--   BE2-06  an in_progress deletion older than an hour that never reached data removal no
--           longer locks the account.
--   D2-06   "data removal may have started" is sticky across retries; the email-ownership
--           functions use the same deletion rule as sign-in.
--   D2-04   only an admin (aal2) may change an instance linked to an official event.
--   DBF lows room-code lookups in join_arena_room are rate limited; arena metadata capped;
--           ensure_post is rate limited and date-bounded; like notifications deduplicated;
--           post text/image functions skip hidden posts; post image URLs must be Saker storage.
--   Not changed: D2-05 (created_by_user_id stays readable: the app selects event_instances
--           with *), DBF-01 table locks (see the review notes).
--
-- Round 3 (third review, added before this migration was applied)
--   D3-08   SET LOCAL lock_timeout '10s' and statement_timeout '120s' for this transaction.
--   D3-01 / DBF3-01  accept_friend_request: the accepter's follow back is accepted only when
--           the requester's profile is public, otherwise it is a pending request; suspension
--           checks as in respond_follow_request.
--   DBF3-02 get_discover_feed blanks pr_badges like the other feeds.
--   DBF3-03 per-user rate tokens and a 3 s lock_timeout on every client-callable function
--           that takes a table lock; saker_sync_pull no longer takes the nutrition barrier.
--   D3-02   arena rows of deleted accounts are anonymized (backfill and a trigger on the
--           SET NULL of the user/owner column).
--   D3-05   race rejections are remembered (private.passport_rejections); a re-created
--           entry stays rejected.
--   DBF3-05 join_arena_room: with a room code, refusals return no row (charged, uniform).
--   DBF3-06 passport image URLs must be the owner's object in Saker storage.
--   A3-01   user_profiles.avatar_url must be the owner's object in Saker storage (CHECK).
--   DBF3-07 blocks apply to arena rooms (list, preview, join) and events (arena_can_read_event).
--   DBF3-08 create_activity_post / create_workout_post leave hidden posts unchanged and answer
--           "not found" for another user's item; save_saker_connect_activity caps the summary
--           at 8 KB and is rate limited; activity posts hide name, times and source unless
--           activity_visibility allows. Shared routines keep exercise notes (the owner shared
--           the routine; unshared routines are never returned).
--   D3-04   post_likes/comment_likes grants, REFERENCES/TRIGGER/TRUNCATE/MAINTAIN on public
--           tables, sequence privileges beyond serial USAGE for insertable tables, writes on
--           user_progression_states, and PUBLIC execute on three private functions revoked.
--
-- Round 4 (fourth review, added before this migration was applied)
--   DBF4-01 share_run_performances (run/cardio bests, running best efforts, activity PR
--           badges) and share_training_history (counts, totals, volume) apply to other
--           viewers through saker_post_viewer_visibility, with athlete_stats_visibility as
--           the audience; arena_presence_visible gates a friend's active room in
--           list_saker_arena_friends. Defaults (no row) are off, as on the website.
--           share_attribute_ratings and allow_friends_arena_invites have no cross-user
--           database output or invite path today; nothing to enforce.
--   DBF4-02 import_macrofactor_logs and saker_sync_push_impl validate the request before the
--           rate token and the first table lock.
--   D4-01 / DBF4-03  the lock rate token takes no lock (small over-count races accepted);
--           pulls have no lock_timeout (they take no table lock); after the table barriers,
--           push and import wait on their own rows without the 3 s lock_timeout.
--   D4-02   sync_pull 240 and sync_push 120 per minute (the saker-api route limits).
--   D4-03   delete_account_owned_data waits up to 30 s for its table barriers.
--   DBF4-04 send_friend_request refuses a suspended caller (other social writes already do).
--   DBF4-05 private.saker_account_hidden_from_others: suspended or deleting accounts are
--           hidden wherever suspended ones were (feeds, profiles, records, search, friends,
--           arena).
--   D4-04 / DBF4-06  race rejections also match a user-created race on the same date and
--           distance (within 5 %); the record trigger fires on every update of a rejected entry.
--   D4-05   public.user_progression_states is dropped (owner-approved).
--
-- Round 5 (fifth review, added before this migration was applied)
--   DBF5-01 the nutrition pull creates the caller's preferences row (only when missing)
--           before it locks the device row, so it cannot deadlock with the same device's push.
--   DBF5-02 / D5-01  one table-barrier order for every function that takes LOCK TABLE: the
--           push order, kept in private.saker_table_barrier_order() and checked at the end.
--           Planner, change, reconcile, import, builder publish and account deletion follow it.
--   DBF5-03 Passport finish times and results (get_safe_passport_entries, passport_payload
--           in posts and feeds) follow share_run_performances (share_lift_numbers for
--           powerlifting) with athlete_stats_visibility; keys kept, values NULL.
--   DBF5-04 workout posts: per-set reps, RPE, time, distance and calories, and
--           best_volume_reps in records and comparisons, follow share_lift_numbers.
--   DBF5-05 arena_events_select_public is dropped: arena_can_read_event already serves
--           public events, with the block and hidden-owner checks.
--   DBF5-06 show_sleep and show_nutrition are private when the key is absent.
--   W5-02   public.export_my_social_data(): the caller's own posts, comments, likes,
--           reports and moderation status for the website data export.

BEGIN;

-- Round 3 (D3-08): fail fast instead of queueing behind a long transaction while holding the
-- locks taken so far; the whole migration rolls back and can be retried at a quiet time.
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '120s';

-- Rate-limit actions ---------------------------------------------------------------------------
-- Round 3 (DBF3-03) adds per-user tokens for the client-callable functions that take
-- table-wide locks: sync_push, sync_pull, sync_reconcile, planner_write, recovery_write,
-- nutrition_import; and connect_activity for save_saker_connect_activity (DBF3-08).
ALTER TABLE private.social_rate_limits DROP CONSTRAINT IF EXISTS social_rate_limits_action_check;
ALTER TABLE private.social_rate_limits ADD CONSTRAINT social_rate_limits_action_check
  CHECK (action = ANY (ARRAY['comment','follow','like','post','race_add','medal_request',
                             'user_search','arena_code',
                             'sync_push','sync_pull','sync_reconcile','planner_write',
                             'recovery_write','nutrition_import','connect_activity']));
ALTER TABLE private.social_rate_events DROP CONSTRAINT IF EXISTS social_rate_events_action_check;
ALTER TABLE private.social_rate_events ADD CONSTRAINT social_rate_events_action_check
  CHECK (action = ANY (ARRAY['comment','follow','like','post','follow_notification',
                             'food_cache_update','race_add','medal_request',
                             'user_search','arena_code',
                             'sync_push','sync_pull','sync_reconcile','planner_write',
                             'recovery_write','nutrition_import','connect_activity']));
-- Sync limits are sized for the app: a foreground poll every 30 s pulls each of about ten
-- domains (about 20 pulls a minute per device), bootstrap pages add bursts, and an account
-- may have several devices. MacroFactor imports send 500-row batches.
-- Round 4 (D4-02): the per-minute sync limits equal the saker-api route limits
-- (pull 240, push 120 per minute), so the database is never the tighter limit.
INSERT INTO private.social_rate_limits (action, window_length, max_events) VALUES
  ('user_search', interval '5 minutes', 120),
  ('user_search', interval '1 day', 1000),
  ('arena_code', interval '10 minutes', 20),
  ('arena_code', interval '1 day', 100),
  ('sync_pull', interval '1 minute', 240),
  ('sync_pull', interval '1 day', 20000),
  ('sync_push', interval '1 minute', 120),
  ('sync_push', interval '1 day', 10000),
  ('sync_reconcile', interval '1 minute', 60),
  ('sync_reconcile', interval '1 day', 3000),
  ('planner_write', interval '10 minutes', 120),
  ('planner_write', interval '1 day', 1000),
  ('recovery_write', interval '10 minutes', 60),
  ('recovery_write', interval '1 day', 500),
  ('nutrition_import', interval '10 minutes', 120),
  ('nutrition_import', interval '1 day', 1000),
  ('connect_activity', interval '1 hour', 20),
  ('connect_activity', interval '1 day', 100)
ON CONFLICT (action, window_length) DO UPDATE SET max_events = EXCLUDED.max_events;

-- New helpers ----------------------------------------------------------------------------------

-- Round 2 helpers (defined first: later SQL-language bodies and policies use them) ---------

-- W2-02: admin powers in RLS need the second factor. is_admin itself stays aal-agnostic,
-- because the website calls it on an aal1 session to send an admin to /ops/mfa.
CREATE OR REPLACE FUNCTION public.is_verified_admin()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(auth.jwt() ->> 'aal', '') = 'aal2'
     AND public.is_admin((SELECT auth.uid()));
$function$;
REVOKE ALL ON FUNCTION public.is_verified_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_verified_admin() TO authenticated, service_role;
COMMENT ON FUNCTION public.is_verified_admin() IS
  'RLS admin check: an admin whose session passed the second factor (aal2).';

-- D2-06: may this deletion attempt (or an earlier one) have removed data? Sticky keys
-- written by the trigger below count as well as the stage keys of the summary.
CREATE OR REPLACE FUNCTION private.saker_deletion_removal_started(p_status text, p_summary jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(p_summary ->> 'data_removal_ever_started', '') = 'true'
      OR COALESCE(p_summary ->> 'data_removal_started', '') = 'true'
      OR COALESCE(p_summary ?| ARRAY['storage', 'database', 'auth', 'data_deletion_verified'], false)
      OR (p_status = 'failed'
          AND COALESCE(p_summary ->> 'failed_stage', '') NOT IN
                ('begin_request', 'delete_billing_customer', 'retire_ai_connections', 'record_removal_start', 'restart_request'));
$function$;
REVOKE ALL ON FUNCTION private.saker_deletion_removal_started(text, jsonb) FROM PUBLIC, anon, authenticated;

-- DBF-03: friends are two accounts that follow each other (both rows accepted) and have
-- no block either way. A one-sided follow of a public account is not friendship.
CREATE OR REPLACE FUNCTION public.saker_are_friends(user_a uuid, user_b uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(user_a <> user_b, false)
    and exists (
      select 1
      from public.user_follows follows
      where follows.status = 'accepted'
        and follows.follower_id = user_a and follows.following_id = user_b
    )
    and exists (
      select 1
      from public.user_follows follows
      where follows.status = 'accepted'
        and follows.follower_id = user_b and follows.following_id = user_a
    )
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_id = user_a and blocks.blocked_id = user_b)
         or (blocks.blocker_id = user_b and blocks.blocked_id = user_a)
    );
$function$;

-- DBF-04: what of the owner's data may this viewer see? Mirrors the website Privacy
-- settings (user_privacy_settings; a missing row means the defaults, all hidden):
--   activity    activity_visibility           private | friends | public
--   heart_rate  share_heart_rate   AND audience athlete_stats_visibility
--   lifts       share_lift_numbers AND audience athlete_stats_visibility
--   bodyweight  share_bodyweight   AND audience athlete_stats_visibility
--   run_performances  share_run_performances AND audience athlete_stats_visibility (round 4)
--   training_history  share_training_history AND audience athlete_stats_visibility (round 4)
-- "public" adds nothing beyond the surface's own visibility check; "friends" means
-- mutual friends (saker_are_friends). The owner always sees everything.
-- Round 4 (DBF4-01) adds two result columns; the function is new in this migration, so a
-- re-run drops the earlier shape first (no view or policy depends on it).
DROP FUNCTION IF EXISTS private.saker_post_viewer_visibility(uuid, uuid);
CREATE OR REPLACE FUNCTION private.saker_post_viewer_visibility(p_viewer uuid, p_owner uuid)
RETURNS TABLE(activity boolean, heart_rate boolean, lifts boolean, bodyweight boolean,
              run_performances boolean, training_history boolean)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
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
                ELSE public.saker_are_friends(p_viewer, p_owner) END AS is_friend
      FROM settings AS st
  )
  SELECT a.is_owner OR (a.activity_visibility = 'public' AND p_viewer IS NOT NULL)
                    OR (a.activity_visibility = 'friends' AND a.is_friend),
         a.is_owner OR (a.share_heart_rate AND ((a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
                                              OR (a.stats_visibility = 'friends' AND a.is_friend))),
         a.is_owner OR (a.share_lift_numbers AND ((a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
                                                OR (a.stats_visibility = 'friends' AND a.is_friend))),
         a.is_owner OR (a.share_bodyweight AND ((a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
                                              OR (a.stats_visibility = 'friends' AND a.is_friend))),
         a.is_owner OR (a.share_run_performances AND ((a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
                                                    OR (a.stats_visibility = 'friends' AND a.is_friend))),
         a.is_owner OR (a.share_training_history AND ((a.stats_visibility = 'public' AND p_viewer IS NOT NULL)
                                                    OR (a.stats_visibility = 'friends' AND a.is_friend)))
    FROM audience AS a;
$function$;
REVOKE ALL ON FUNCTION private.saker_post_viewer_visibility(uuid, uuid) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.saker_post_viewer_visibility(uuid, uuid) IS
  'Website privacy switches as booleans for one viewer and one owner (activity, heart rate, lifts, bodyweight, run performances, training history).';

-- Round 5 (DBF5-03): Passport results for other viewers. A race time is a run performance
-- (share_run_performances with athlete_stats_visibility, like the running bests); a
-- powerlifting total is a lift number (share_lift_numbers). Hidden values keep their keys
-- with NULL values, so the app's parsers see the same shape (metrics_payload stays an object).
CREATE OR REPLACE FUNCTION private.saker_jsonb_null_values(p_value jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_value IS NULL OR pg_catalog.jsonb_typeof(p_value) <> 'object' THEN p_value
    ELSE COALESCE((SELECT pg_catalog.jsonb_object_agg(e.key, 'null'::jsonb)
                     FROM pg_catalog.jsonb_each(p_value) AS e), '{}'::jsonb)
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_jsonb_null_values(jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.saker_passport_results_visible(
  p_metrics_type text, p_run_performances boolean, p_lifts boolean)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(CASE WHEN p_metrics_type = 'powerlifting' THEN p_lifts
                       ELSE p_run_performances END, false);
$function$;
REVOKE ALL ON FUNCTION private.saker_passport_results_visible(text, boolean, boolean) FROM PUBLIC, anon, authenticated;

-- A post's stored passport_payload (public.build_passport_post_payload) for one viewer.
CREATE OR REPLACE FUNCTION private.saker_passport_payload_for_viewer(
  p_payload jsonb, p_run_performances boolean, p_lifts boolean)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object'
      OR private.saker_passport_results_visible(p_payload ->> 'metrics_type',
                                                p_run_performances, p_lifts)
    THEN p_payload
    ELSE p_payload
      || COALESCE((SELECT pg_catalog.jsonb_object_agg(k, 'null'::jsonb)
                     FROM pg_catalog.unnest(ARRAY['result_time', 'result_label', 'result_time_label',
                                                  'primary_metric', 'official_time_seconds',
                                                  'finish_time_seconds']) AS k
                    WHERE p_payload ? k), '{}'::jsonb)
      || CASE WHEN p_payload ? 'metrics_payload'
              THEN pg_catalog.jsonb_build_object('metrics_payload',
                     private.saker_jsonb_null_values(p_payload -> 'metrics_payload'))
              ELSE '{}'::jsonb END
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_passport_payload_for_viewer(jsonb, boolean, boolean) FROM PUBLIC, anon, authenticated;

-- DBF-05 / F3-01: is a client-supplied activity physically plausible? Used before an
-- activity verifies a race and before it earns device-grade XP.
--   start: not before 2000-01-01, not in the future (5 minutes of clock skew allowed)
--   duration > 0, distance not negative; when a run, ride or swim has a distance:
--   run   pace 2:30 to 30:00 min/km      ride  speed at most 80 km/h
--   swim  pace no faster than 0:55 / 100 m
-- A distance-less session (treadmill, pool without laps) is not judged on pace, so
-- it keeps its device XP; race verification separately requires the race distance.
-- Sport from the activity type, using the same words as the XP rules.
CREATE OR REPLACE FUNCTION private.saker_activity_is_plausible(
  p_activity_type text, p_start_time timestamptz, p_duration_seconds numeric, p_distance_m numeric)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH a AS (
    SELECT pg_catalog.lower(COALESCE(p_activity_type, '')) AS kind,
           COALESCE(p_duration_seconds, 0)::numeric AS dur,
           COALESCE(p_distance_m, 0)::numeric AS dist
  )
  SELECT p_start_time IS NOT NULL
     AND p_start_time >= timestamptz '2000-01-01 00:00:00+00'
     AND p_start_time <= pg_catalog.now() + interval '5 minutes'
     AND a.dur > 0
     AND a.dist >= 0
     AND CASE
           WHEN a.kind LIKE '%run%' OR a.kind LIKE '%jog%' THEN
             a.dist = 0 OR a.dur / (a.dist / 1000) BETWEEN 150 AND 1800
           WHEN a.kind ~ '(bik|cycl|ride|spin)' THEN
             a.dist = 0 OR a.dist / a.dur * 3.6 <= 80
           WHEN a.kind LIKE '%swim%' THEN
             a.dist = 0 OR a.dur / (a.dist / 100) >= 55
           ELSE a.dist >= 0
         END
    FROM a;
$function$;
REVOKE ALL ON FUNCTION private.saker_activity_is_plausible(text, timestamptz, numeric, numeric) FROM PUBLIC, anon, authenticated;

-- BE2-03: arena rows of a deleted account. Summaries, event results and entries are
-- deleted; room participant rows keep the room roster intact but lose the name and
-- metadata; rooms the account owned are deleted when nobody else took part, otherwise
-- kept without owner, name or metadata.
CREATE OR REPLACE FUNCTION private.saker_delete_account_arena_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_summaries integer;
  v_results integer;
  v_entries integer;
  v_participants integer;
  v_rooms_deleted integer;
  v_rooms_kept integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;
  DELETE FROM public.arena_session_summaries WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_summaries = ROW_COUNT;
  DELETE FROM public.arena_event_results WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_results = ROW_COUNT;
  DELETE FROM public.arena_event_entries WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_entries = ROW_COUNT;
  DELETE FROM public.arena_rooms AS room
   WHERE room.owner_user_id = p_user_id
     AND NOT EXISTS (SELECT 1 FROM public.arena_room_participants AS p
                      WHERE p.room_id = room.id
                        AND p.user_id IS DISTINCT FROM p_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.arena_session_summaries AS s
                      WHERE s.room_id = room.id)
     AND NOT EXISTS (SELECT 1 FROM public.arena_event_entries AS e
                      WHERE e.room_id = room.id);
  GET DIAGNOSTICS v_rooms_deleted = ROW_COUNT;
  UPDATE public.arena_rooms
     SET owner_user_id = NULL, name = 'Saker room', metadata = '{}'::jsonb
   WHERE owner_user_id = p_user_id;
  GET DIAGNOSTICS v_rooms_kept = ROW_COUNT;
  UPDATE public.arena_room_participants
     SET user_id = NULL, local_guest_id = NULL, display_name = 'Former athlete',
         metadata = '{}'::jsonb, connection_status = 'left',
         left_at = COALESCE(left_at, pg_catalog.now()), resume_expires_at = NULL
   WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_participants = ROW_COUNT;
  RETURN jsonb_build_object(
    'arena_session_summaries', v_summaries,
    'arena_event_results', v_results,
    'arena_event_entries', v_entries,
    'arena_room_participants_anonymized', v_participants,
    'arena_rooms_deleted', v_rooms_deleted,
    'arena_rooms_anonymized', v_rooms_kept);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_delete_account_arena_data(uuid) FROM PUBLIC, anon, authenticated;


-- F3-02: may a search list this account to this caller?
CREATE OR REPLACE FUNCTION private.saker_search_may_list_user(
  p_caller uuid, p_target uuid, p_target_is_public boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  -- Partial (substring/prefix) search lists public accounts and accounts that opted
  -- in to handle search only (round 2, D2-02). An exact handle match is decided by
  -- the search functions themselves. p_caller is kept for the signature.
  SELECT COALESCE(p_target_is_public, false)
      OR EXISTS (
           SELECT 1 FROM public.user_privacy_settings s
            WHERE s.user_id = p_target AND s.allow_friend_search_by_handle);
$function$;
REVOKE ALL ON FUNCTION private.saker_search_may_list_user(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.saker_search_may_list_user(uuid, uuid, boolean) IS
  'Partial user search: public accounts and accounts that opted in to handle search.';

-- SE-03: does the account's deletion state block access? A failed attempt blocks only when
-- a data-removal step may have run.
CREATE OR REPLACE FUNCTION private.saker_account_deletion_blocks_access(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  -- completed: always blocks. in_progress: blocks while recent (under an hour) or once
  -- data removal may have started (round 2, BE2-06: a run that died before removing
  -- anything stops locking the account after an hour). failed: blocks once data
  -- removal may have started. "May have started" is sticky across retries (D2-06).
  -- Any unknown status blocks.
  SELECT EXISTS (
    SELECT 1
      FROM public.account_deletion_requests d
     WHERE d.user_id = p_user_id
       AND CASE d.status
             WHEN 'completed' THEN true
             WHEN 'in_progress' THEN d.updated_at > pg_catalog.now() - interval '1 hour'
                                  OR private.saker_deletion_removal_started(d.status, d.result_summary)
             WHEN 'failed' THEN private.saker_deletion_removal_started(d.status, d.result_summary)
             ELSE true
           END
  );
$function$;
REVOKE ALL ON FUNCTION private.saker_account_deletion_blocks_access(uuid) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.saker_account_deletion_blocks_access(uuid) IS
  'True while a deletion is running (under an hour, or after data removal may have started), done, or failed after data removal may have started.';

-- Round 4 (DBF4-05): one rule for "other users must not see this account": a social
-- suspension, or a deletion that blocks the owner's own access (running, done, or failed
-- after data removal may have started). public._is_user_socially_suspended (live; used by
-- _can_see_user, feeds, post/comment access, profiles, records, compare, leaderboards,
-- search, follow and arena friend lists) now answers with this helper, so deleting
-- accounts are hidden wherever suspended ones are.
CREATE OR REPLACE FUNCTION private.saker_account_hidden_from_others(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_user_id IS NOT NULL
     AND (COALESCE((SELECT sam.is_suspended
                      FROM public.social_account_moderation AS sam
                     WHERE sam.user_id = p_user_id
                     LIMIT 1), false)
          OR private.saker_account_deletion_blocks_access(p_user_id));
$function$;
REVOKE ALL ON FUNCTION private.saker_account_hidden_from_others(uuid) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.saker_account_hidden_from_others(uuid) IS
  'Socially suspended, or deletion running/done/failed after removal started: hidden from other users.';

CREATE OR REPLACE FUNCTION public._is_user_socially_suspended(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT private.saker_account_hidden_from_others(p_user_id);
$function$;

-- Round 3 (DBF3-07): a block in either direction between a viewer and an arena room or
-- event owner. The owner is never blocked from their own room; NULL never blocks.
-- Round 4 (DBF4-05): also true when the owner is hidden from others (suspended/deleting).
CREATE OR REPLACE FUNCTION private.saker_arena_owner_blocked(p_viewer uuid, p_owner uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p_viewer IS NOT NULL AND p_owner IS NOT NULL AND p_viewer <> p_owner
     AND (EXISTS (
            SELECT 1 FROM public.user_blocks AS b
             WHERE (b.blocker_id = p_viewer AND b.blocked_id = p_owner)
                OR (b.blocker_id = p_owner AND b.blocked_id = p_viewer))
          -- Round 4 (DBF4-05): a suspended or deleting owner's rooms and events are hidden.
          OR private.saker_account_hidden_from_others(p_owner));
$function$;
REVOKE ALL ON FUNCTION private.saker_arena_owner_blocked(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- DB1-03: other users' participations on an instance, seen past the caller's RLS. Answers
-- only for an instance the caller created; for any other instance it returns true.
CREATE OR REPLACE FUNCTION public._event_instance_has_other_participants(p_event_instance_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT NOT EXISTS (
           SELECT 1 FROM public.event_instances ei
            WHERE ei.id = p_event_instance_id
              AND ei.created_by_user_id = (SELECT auth.uid()))
      OR EXISTS (
           SELECT 1 FROM public.user_event_participations uep
            WHERE uep.event_instance_id = p_event_instance_id
              AND uep.user_id IS DISTINCT FROM (SELECT auth.uid()));
$function$;
REVOKE ALL ON FUNCTION public._event_instance_has_other_participants(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._event_instance_has_other_participants(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public._event_instance_has_other_participants(uuid) IS
  'event_instances_delete guard: true unless the caller created the instance and nobody else logged it.';

-- DB1-02: room results for the room host, without private fields.
CREATE OR REPLACE FUNCTION public.get_arena_room_summaries(p_room_id uuid)
RETURNS TABLE(id uuid, user_id uuid, display_name text, started_at timestamptz,
              ended_at timestamptz, duration_seconds integer, distance_meters double precision,
              avg_speed_mps double precision, avg_hr_bpm double precision)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '28000';
  END IF;
  IF p_room_id IS NULL OR NOT public.arena_is_room_host(p_room_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT s.id,
         s.user_id,
         (SELECT p.display_name
            FROM public.arena_room_participants p
           WHERE p.room_id = s.room_id AND p.user_id = s.user_id
           ORDER BY p.joined_at DESC
           LIMIT 1),
         s.started_at,
         s.ended_at,
         s.duration_seconds,
         s.distance_meters,
         s.avg_speed_mps,
         CASE
           WHEN (SELECT v.heart_rate
                   FROM private.saker_post_viewer_visibility(_caller, s.user_id) AS v)
           THEN s.avg_hr_bpm
         END
    FROM public.arena_session_summaries s
   WHERE s.room_id = p_room_id
     AND s.deleted_at IS NULL
     AND s.hidden_at IS NULL
   ORDER BY s.started_at, s.id
   LIMIT 500;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_arena_room_summaries(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_arena_room_summaries(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.get_arena_room_summaries(uuid) IS
  'Arena room results for the host: ranking fields; heart rate only where the athlete shares it.';

-- Replaced functions (bodies are the live definitions with the marked changes) ----------------

CREATE OR REPLACE FUNCTION private._can_see_section(_caller uuid, _target uuid, _section text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _setting TEXT;
BEGIN
  IF _caller = _target THEN
    RETURN true;
  END IF;

  -- A section is never more visible than the profile itself: private
  -- accounts, blocks either way and socially suspended accounts hide every
  -- section from non-followers (security review F1 / DB1-01).
  IF NOT private._can_see_user(_caller, _target) THEN
    RETURN false;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = _caller AND blocked_id = _target)
       OR (blocker_id = _target AND blocked_id = _caller)
  ) THEN
    RETURN false;
  END IF;

  -- Round 5 (DBF5-06): sleep (with steps and calories burned) and nutrition are private
  -- until the owner chooses an audience; the other sections keep 'followers'.
  SELECT COALESCE(
    CASE
      WHEN _section = 'show_hardware' THEN show_hardware
      ELSE privacy_settings ->> _section
    END,
    CASE WHEN _section IN ('show_sleep', 'show_nutrition') THEN 'private' ELSE 'followers' END
  )
    INTO _setting
    FROM public.user_profiles
   WHERE id = _target;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  CASE _setting
    WHEN 'public' THEN
      RETURN true;
    WHEN 'nobody' THEN
      RETURN false;
    WHEN 'private' THEN
      RETURN false;
    ELSE
      RETURN EXISTS (
        SELECT 1 FROM public.user_follows
         WHERE follower_id = _caller
           AND following_id = _target
           AND status = 'accepted'
      );
  END CASE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_follow_counts(target_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _target UUID;
  _follower_count INT;
  _following_count INT;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  _target := COALESCE(target_id, _caller);

  IF _caller <> _target AND public._is_user_socially_suspended(_target) THEN
    RETURN NULL;
  END IF;

  -- Same block rule as get_user_profile (security review F5).
  IF _caller <> _target AND EXISTS (
    SELECT 1
      FROM public.user_blocks b
     WHERE (b.blocker_id = _caller AND b.blocked_id = _target)
        OR (b.blocker_id = _target AND b.blocked_id = _caller)
  ) THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::int INTO _follower_count
    FROM public.user_follows uf
   WHERE uf.following_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.follower_id)
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.follower_id)
           OR (b.blocker_id = uf.follower_id AND b.blocked_id = _caller)
     );

  SELECT count(*)::int INTO _following_count
    FROM public.user_follows uf
   WHERE uf.follower_id = _target
     AND uf.status = 'accepted'
     AND NOT public._is_user_socially_suspended(uf.following_id)
     AND NOT EXISTS (
       SELECT 1
         FROM public.user_blocks b
        WHERE (b.blocker_id = _caller AND b.blocked_id = uf.following_id)
           OR (b.blocker_id = uf.following_id AND b.blocked_id = _caller)
     );

  RETURN jsonb_build_object(
    'follower_count', _follower_count,
    'following_count', _following_count
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public._get_post_detail_v122(target_post_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _post RECORD;
  _workouts JSONB := '[]'::jsonb;
  _activities JSONB := '[]'::jsonb;
  _nutrition JSONB := public._empty_post_nutrition();
  _health JSONB := public._empty_post_health();
  _like_count INT := 0;
  _liked_by_me BOOLEAN := false;
  _comment_count INT := 0;
  _author_username TEXT;
  _author_display_name TEXT;
  _author_avatar_url TEXT;
  _author_timezone TEXT := 'UTC';
  _can_nutrition BOOLEAN := false;
  _can_sleep BOOLEAN := false;
  _vis RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT
    up.id,
    up.user_id,
    up.post_date,
    up.post_type,
    up.workout_id,
    up.activity_id,
    up.caption,
    up.image_url,
    up.image_urls,
    up.muscle_volumes,
    up.hr_zone_data,
    up.passport_payload
    INTO _post
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT public._can_view_post(_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT
    prof.username,
    prof.display_name,
    prof.avatar_url,
    COALESCE(NULLIF(prof.timezone, ''), 'UTC')
    INTO _author_username, _author_display_name, _author_avatar_url, _author_timezone
    FROM public.user_profiles prof
   WHERE prof.id = _post.user_id;

  _can_nutrition := public._can_see_section(_caller, _post.user_id, 'show_nutrition');
  _can_sleep := public._can_see_section(_caller, _post.user_id, 'show_sleep');
  -- Website privacy switches (round 2, DBF-04): activity details, heart rate and
  -- lift numbers are shown to others only where the author shares them.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(_caller, _post.user_id);

  SELECT count(*)::INT
    INTO _like_count
    FROM public.post_likes pl
   WHERE pl.post_id = target_post_id;

  SELECT EXISTS(
    SELECT 1
      FROM public.post_likes pl
     WHERE pl.post_id = target_post_id
       AND pl.user_id = _caller
  )
    INTO _liked_by_me;

  SELECT count(*)::INT
    INTO _comment_count
    FROM public.post_comments pc
   WHERE pc.post_id = target_post_id
     AND COALESCE(pc.moderation_hidden, false) = false
     AND NOT public._is_user_socially_suspended(pc.user_id)
     AND (
       pc.parent_comment_id IS NULL
       OR EXISTS (
         SELECT 1
           FROM public.post_comments parent
          WHERE parent.id = pc.parent_comment_id
            AND COALESCE(parent.moderation_hidden, false) = false
            AND NOT public._is_user_socially_suspended(parent.user_id)
       )
     );

  IF _post.post_type = 'workout' THEN
    SELECT COALESCE(
      jsonb_agg(w_row ORDER BY w_row->>'logged_at' DESC),
      '[]'::jsonb
    )
      INTO _workouts
      FROM (
        SELECT jsonb_build_object(
          'id', w.id,
          'name', w.name,
          'workout_date', w.workout_date,
          'duration_seconds', w.duration_seconds,
          'average_hr', CASE WHEN _vis.heart_rate THEN w.average_hr END,
          'max_hr', CASE WHEN _vis.heart_rate THEN w.max_hr END,
          'notes', CASE WHEN _caller = _post.user_id THEN w.notes END,
          'logged_at', w.logged_at,
          'exercises', COALESCE((
            SELECT jsonb_agg(
              jsonb_build_object(
                'exercise_key', COALESCE(
                  'exercise:' || we.exercise_id::text,
                  'user_exercise:' || we.user_exercise_id::text,
                  'label:' || public.resolve_exercise_display_name(
                    COALESCE(e.canonical_name, ue.canonical_name),
                    COALESCE(e.variation, ue.variation)
                  ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
                ),
                'display_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_name', public.resolve_exercise_display_name(
                  COALESCE(e.canonical_name, ue.canonical_name),
                  COALESCE(e.variation, ue.variation)
                ),
                'exercise_id', we.exercise_id,
                'user_exercise_id', we.user_exercise_id,
                'equipment', COALESCE(e.equipment, ue.equipment, ''),
                'notes', CASE WHEN _caller = _post.user_id THEN we.notes END,
                'sets', COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      -- Round 5 (DBF5-04): every per-set number follows share_lift_numbers.
                      'set_number', es.set_number,
                      'reps', CASE WHEN _vis.lifts THEN es.reps END,
                      'weight_kg', CASE WHEN _vis.lifts THEN es.weight_kg END,
                      'entered_weight', CASE WHEN _vis.lifts THEN es.entered_weight END,
                      'entered_unit', es.entered_unit,
                      'rpe', CASE WHEN _vis.lifts THEN es.rpe END,
                      'set_type', es.set_type,
                      'time_seconds', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'time_seconds')::INT END,
                      'distance_meters', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'distance_meters')::double precision END,
                      'calories', CASE WHEN _vis.lifts THEN (to_jsonb(es)->>'calories')::double precision END
                    )
                    ORDER BY es.set_number
                  )
                    FROM public.exercise_sets es
                   WHERE es.workout_exercise_id = we.id
                ), '[]'::jsonb)
              )
              ORDER BY we.order_index
            )
              FROM public.workout_exercises we
              LEFT JOIN public.exercises e ON e.id = we.exercise_id
              LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
             WHERE we.workout_id = w.id
          ), '[]'::jsonb)
        ) AS w_row
          FROM public.workouts w
         WHERE w.id = _post.workout_id
      ) sub;
  ELSIF _post.post_type = 'activity' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', ha.id,
          'external_id', CASE WHEN _caller = _post.user_id THEN ha.external_id END,
          'activity_type', ha.activity_type,
          -- Round 3 (DBF3-08): name, times and source follow activity_visibility too.
          'name', CASE WHEN _vis.activity THEN ha.name END,
          'start_time', CASE WHEN _vis.activity THEN ha.start_time END,
          'duration_seconds', CASE WHEN _vis.activity THEN ha.duration_seconds END,
          'distance_m', CASE WHEN _vis.activity THEN ha.distance_m END,
          'calories', CASE WHEN _vis.activity THEN ha.calories END,
          'avg_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.avg_hr END,
          'max_hr', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.max_hr END,
          'hr_zone_data', CASE WHEN _vis.activity AND _vis.heart_rate THEN ha.hr_zone_data END,
          'logged_at', CASE WHEN _vis.activity THEN ha.logged_at END,
          'source', CASE WHEN _vis.activity THEN ha.source END,
          'fit_file_hash', CASE WHEN _caller = _post.user_id THEN ha.fit_file_hash END
        )
      ),
      '[]'::jsonb
    )
      INTO _activities
      FROM public.health_activities ha
     WHERE ha.id = _post.activity_id;
  ELSIF _post.post_type = 'daily' THEN
    IF _post.post_date < ((now() AT TIME ZONE _author_timezone)::date)
       AND _can_nutrition THEN
      SELECT jsonb_build_object(
        'total_calories', COALESCE(sum(COALESCE(fl.calories, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_protein', COALESCE(sum(COALESCE(fl.protein_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_carbs', COALESCE(sum(COALESCE(fl.carbs_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fat', COALESCE(sum(COALESCE(fl.fat_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'total_fiber', COALESCE(sum(COALESCE(fl.fiber_g, 0) * COALESCE(fl.quantity, 1)), 0)::INT,
        'meal_count', count(*)::INT
      )
        INTO _nutrition
        FROM public.food_logs fl
       WHERE fl.user_id = _post.user_id
         AND (fl.logged_at AT TIME ZONE _author_timezone)::date = _post.post_date;
    END IF;

    IF _can_sleep THEN
      SELECT COALESCE(
        jsonb_build_object(
          'steps', COALESCE(hs.steps, 0),
          'resting_hr', CASE WHEN _vis.heart_rate THEN COALESCE(hs.resting_hr, 0) ELSE 0 END,
          'sleep_seconds', COALESCE(hs.sleep_seconds, 0),
          'hrv_rmssd', CASE WHEN _vis.heart_rate THEN COALESCE(hs.hrv_rmssd, 0) ELSE 0 END,
          'active_calories', COALESCE(hs.active_calories, 0),
          'total_calories', COALESCE(hs.total_calories, 0)
        ),
        public._empty_post_health()
      )
        INTO _health
        FROM public.health_daily_summaries hs
       WHERE hs.user_id = _post.user_id
         AND hs.summary_date = _post.post_date
       LIMIT 1;
    END IF;
  END IF;

  _result := jsonb_build_object(
    'post_id', _post.id,
    'post_date', _post.post_date,
    'post_type', _post.post_type,
    'caption', _post.caption,
    'image_url', _post.image_url,
    'image_urls', COALESCE(to_jsonb(_post.image_urls), '[]'::jsonb),
    'author_id', _post.user_id,
    'author_username', _author_username,
    'author_display_name', _author_display_name,
    'author_avatar_url', _author_avatar_url,
    'workouts', COALESCE(_workouts, '[]'::jsonb),
    'activities', COALESCE(_activities, '[]'::jsonb),
    'nutrition', COALESCE(_nutrition, public._empty_post_nutrition()),
    'health', COALESCE(_health, public._empty_post_health()),
    'like_count', _like_count,
    'liked_by_me', _liked_by_me,
    'comment_count', _comment_count,
    'muscle_volumes', CASE WHEN _vis.lifts THEN _post.muscle_volumes END,
    'hr_zone_data', CASE
      WHEN _vis.heart_rate AND (_post.post_type <> 'activity' OR _vis.activity)
      THEN COALESCE(_post.hr_zone_data, (
        SELECT ha.hr_zone_data
          FROM public.health_activities ha
         WHERE ha.id = _post.activity_id
      ))
    END,
    -- Round 5 (DBF5-03): Passport results follow the run performances / lift numbers switches.
    'passport_payload', private.saker_passport_payload_for_viewer(
      NULLIF(_post.passport_payload, '{}'::jsonb), _vis.run_performances, _vis.lifts)
  );

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.find_or_create_event_instance(p_official_event_id uuid DEFAULT NULL::uuid, p_name text DEFAULT NULL::text, p_date date DEFAULT NULL::date, p_sport_key text DEFAULT NULL::text, p_location text DEFAULT NULL::text, p_canonical_distance numeric DEFAULT NULL::numeric, p_start_at_utc timestamp with time zone DEFAULT NULL::timestamp with time zone, p_timezone_name text DEFAULT NULL::text, p_latitude double precision DEFAULT NULL::double precision, p_longitude double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _existing RECORD;
  _new_row RECORD;
  _oe RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_official_event_id IS NOT NULL THEN
    SELECT *
      INTO _oe
      FROM public.official_events
     WHERE id = p_official_event_id
       AND COALESCE(is_published, false);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Official event not found';
    END IF;

    SELECT *
      INTO _existing
      FROM public.event_instances
     WHERE official_event_id = p_official_event_id
       AND date = _oe.date;

    IF FOUND THEN
      -- A shared instance may have been created by another user; keep the
      -- key for the app contract but never return their id (F7).
      RETURN to_jsonb(_existing) || jsonb_build_object(
        'created_by_user_id',
        CASE WHEN _existing.created_by_user_id = _caller THEN _caller END
      );
    END IF;

    INSERT INTO public.event_instances (
      official_event_id,
      name,
      date,
      sport_key,
      location_string,
      created_by_user_id,
      canonical_distance_meters,
      start_at_utc,
      timezone_name,
      latitude,
      longitude
    ) VALUES (
      p_official_event_id,
      _oe.name,
      _oe.date,
      _oe.sport_key,
      _oe.location,
      _caller,
      _oe.canonical_distance_meters,
      _oe.start_at_utc,
      _oe.timezone_name,
      _oe.latitude,
      _oe.longitude
    )
    RETURNING * INTO _new_row;

    RETURN to_jsonb(_new_row);
  END IF;

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RAISE EXCEPTION 'event name is required for custom events';
  END IF;
  IF p_date IS NULL THEN
    RAISE EXCEPTION 'event date is required for custom events';
  END IF;
  IF p_sport_key IS NULL OR btrim(p_sport_key) = '' THEN
    RAISE EXCEPTION 'sport_key is required for custom events';
  END IF;

  SELECT *
    INTO _existing
    FROM public.event_instances
   WHERE created_by_user_id = _caller
     AND date = p_date
     AND sport_key = p_sport_key
     AND official_event_id IS NULL
     AND similarity(name, btrim(p_name)) > 0.8
   ORDER BY created_at DESC
   LIMIT 1;

  IF FOUND THEN
    RETURN to_jsonb(_existing);
  END IF;

  INSERT INTO public.event_instances (
    official_event_id,
    name,
    date,
    sport_key,
    location_string,
    created_by_user_id,
    is_unlisted,
    canonical_distance_meters,
    start_at_utc,
    timezone_name,
    latitude,
    longitude
  ) VALUES (
    NULL,
    btrim(p_name),
    p_date,
    p_sport_key,
    NULLIF(btrim(p_location), ''),
    _caller,
    true,
    p_canonical_distance,
    p_start_at_utc,
    NULLIF(btrim(p_timezone_name), ''),
    p_latitude,
    p_longitude
  )
  RETURNING * INTO _new_row;

  RETURN to_jsonb(_new_row);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_post_caption(target_post_id uuid, new_caption text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  UPDATE public.user_posts
     SET caption = new_caption,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = auth.uid()
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_post_visibility(target_post_id uuid, new_visibility text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF new_visibility IS NOT NULL
     AND new_visibility NOT IN ('public', 'followers', 'nobody') THEN
    RAISE EXCEPTION 'Invalid visibility value: %', new_visibility;
  END IF;

  UPDATE public.user_posts
     SET visibility = new_visibility,
         updated_at = now()
   WHERE id = target_post_id
     AND user_id = auth.uid()
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.saker_ai_connections(p_action text, p_body jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); c private.ai_connections%ROWTYPE; perms text[]; result jsonb;
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  IF p_action='create' THEN
    -- A credential update owns a NO KEY UPDATE lock on this Auth row. SHARE
    -- orders new grants before its revocation or waits for it and rechecks SID.
    PERFORM 1 FROM auth.users WHERE id=caller FOR SHARE;
    IF NOT FOUND OR NOT public.saker_account_access_allowed() THEN
      RAISE EXCEPTION 'The authenticated session is unavailable.' USING ERRCODE='42501'; END IF;
    IF NOT private.saker_ai_primary_assurance(caller) THEN
      RAISE EXCEPTION 'Sign in again before reconnecting AI.' USING ERRCODE='42501'; END IF;
    IF NOT public.saker_email_ownership_check(caller) THEN RAISE EXCEPTION 'Email ownership verification required.' USING ERRCODE='42501'; END IF;
    PERFORM private.saker_nutrition_fields(p_body,'{"issuer":"string","audience":"string","permissions":"array"}',ARRAY['issuer','audience','permissions']);
    IF jsonb_array_length(p_body->'permissions') NOT BETWEEN 1 AND 12 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_body->'permissions') x WHERE jsonb_typeof(x)<>'string') THEN
      RAISE EXCEPTION 'Invalid permissions.' USING ERRCODE='22023'; END IF;
    SELECT array_agg(value ORDER BY value) INTO perms FROM jsonb_array_elements_text(p_body->'permissions');
    IF cardinality(perms)<>(SELECT count(DISTINCT v) FROM unnest(perms) v)
      OR NOT perms <@ ARRAY['profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','health:read',
        'weight:write','nutrition:write','workouts:write','planner:write','recovery:write']
      OR p_body->>'issuer' !~ '^https://' OR p_body->>'audience' !~ '^https://' THEN
      RAISE EXCEPTION 'Invalid connection.' USING ERRCODE='22023'; END IF;
    IF (SELECT count(*) FROM private.ai_connections WHERE user_id=caller AND revoked_at IS NULL)>=20 THEN
      RAISE EXCEPTION 'Too many active AI connections. Revoke one first.' USING ERRCODE='PT429'; END IF;
    INSERT INTO private.ai_connections(user_id,issuer,audience,permissions)
      VALUES(caller,p_body->>'issuer',p_body->>'audience',perms) RETURNING * INTO c;
    RETURN jsonb_build_object('id',c.id,'permissions',c.permissions,'created_at',c.created_at);
  ELSIF p_action='revoke' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"id":"uuid"}',ARRAY['id']);
    UPDATE private.ai_connections SET revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE user_id=caller AND id=(p_body->>'id')::uuid;
    RETURN '{"revoked":true}'::jsonb;
  ELSIF p_action='list' AND p_body='{}'::jsonb THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'permissions',permissions,'created_at',created_at,'revoked_at',revoked_at) ORDER BY created_at DESC),'[]') INTO result
      FROM (SELECT * FROM private.ai_connections WHERE user_id=caller ORDER BY created_at DESC LIMIT 100) c;
    RETURN jsonb_build_object('items',result);
  END IF;
  RAISE EXCEPTION 'Invalid connection request.' USING ERRCODE='22023';
END; $function$;

CREATE OR REPLACE FUNCTION public.match_or_insert_fit_activity(p_fit_file_hash text, p_activity_type text, p_name text, p_start_time timestamp with time zone, p_duration_seconds integer DEFAULT 0, p_distance_m double precision DEFAULT 0, p_calories integer DEFAULT 0, p_avg_hr integer DEFAULT 0, p_max_hr integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id         UUID := auth.uid();
  v_row             RECORD;
  v_activity_status TEXT;
  v_post_id         UUID;
  v_post_deleted    BOOLEAN := false;
  v_post_status     TEXT := 'not_attempted';
  v_visibility      TEXT := 'followers';
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO v_row
    FROM public.health_activities
   WHERE user_id = v_user_id
     AND fit_file_hash = p_fit_file_hash;

  IF FOUND THEN
    v_activity_status := 'duplicate';
  ELSE
    SELECT *
      INTO v_row
      FROM public.health_activities
     WHERE user_id = v_user_id
       AND activity_type = p_activity_type
       AND start_time BETWEEN p_start_time - interval '5 minutes'
                          AND p_start_time + interval '5 minutes'
     ORDER BY abs(extract(epoch FROM (start_time - p_start_time)))
     LIMIT 1;

    IF FOUND THEN
      UPDATE public.health_activities
         SET fit_file_hash = p_fit_file_hash,
             avg_hr = GREATEST(avg_hr, p_avg_hr),
             max_hr = GREATEST(COALESCE(max_hr, 0), p_max_hr),
             distance_m = GREATEST(distance_m, p_distance_m),
             calories = GREATEST(calories, p_calories),
             duration_seconds = GREATEST(
               duration_seconds,
               p_duration_seconds
             )
       WHERE id = v_row.id
       RETURNING * INTO v_row;
      v_activity_status := 'matched';
    ELSE
      INSERT INTO public.health_activities (
        user_id,
        external_id,
        activity_type,
        name,
        start_time,
        duration_seconds,
        distance_m,
        calories,
        avg_hr,
        max_hr,
        source,
        fit_file_hash,
        logged_at
      ) VALUES (
        v_user_id,
        'fit_file_' || p_fit_file_hash,
        p_activity_type,
        p_name,
        p_start_time,
        p_duration_seconds,
        p_distance_m,
        p_calories,
        p_avg_hr,
        p_max_hr,
        'fit_file',
        p_fit_file_hash,
        now()
      )
      RETURNING * INTO v_row;
      v_activity_status := 'inserted';
    END IF;
  END IF;

  SELECT up.id, up.deleted
    INTO v_post_id, v_post_deleted
    FROM public.user_posts up
   WHERE up.user_id = v_user_id
     AND up.activity_id = v_row.id
   ORDER BY up.deleted ASC, up.updated_at DESC
   LIMIT 1;

  IF v_post_id IS NOT NULL AND NOT COALESCE(v_post_deleted, false) THEN
    v_post_status := 'existing';
  ELSIF v_post_id IS NOT NULL AND COALESCE(v_post_deleted, false) THEN
    -- A deliberate delete is a stronger signal than a repeated file upload.
    v_post_id := NULL;
    v_post_status := 'deleted';
  ELSIF public._is_user_socially_suspended(v_user_id) THEN
    v_post_status := 'suspended';
  ELSE
    SELECT CASE COALESCE(
             profile.privacy_settings ->> 'show_workouts',
             'followers'
           )
             WHEN 'public' THEN 'public'
             WHEN 'followers' THEN 'followers'
             ELSE 'nobody'
           END
      INTO v_visibility
      FROM public.user_profiles profile
     WHERE profile.id = v_user_id;
    v_visibility := COALESCE(v_visibility, 'followers');

    -- The post trigger only charges interactive inserts, so charge the
    -- FIT path here (F3-04). At the limit the activity is kept and the
    -- optional post is skipped.
    BEGIN
      PERFORM private.saker_take_social_rate_token(v_user_id, 'post');
    EXCEPTION WHEN SQLSTATE 'PT429' THEN
      v_post_status := 'rate_limited';
    END;
  END IF;

  IF v_post_status = 'not_attempted' AND v_post_id IS NULL
     AND NOT COALESCE(v_post_deleted, false) THEN
    BEGIN
      v_post_id := public.create_activity_post(
        v_row.id,
        NULL,
        v_visibility,
        NULL
      );
      v_post_status := 'created';
    EXCEPTION WHEN OTHERS THEN
      -- Activity history is the primary write. Keep it available in Log if
      -- the optional social integration is temporarily unable to create a post.
      v_post_id := NULL;
      v_post_status := 'error';
      RAISE WARNING
        'FIT activity % saved but its social post could not be created (SQLSTATE %)',
        v_row.id,
        SQLSTATE;
    END;
  END IF;

  RETURN jsonb_build_object(
    'status', v_activity_status,
    'id', v_row.id,
    'name', v_row.name,
    'post_id', v_post_id,
    'post_status', v_post_status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_saker_connect_activity(p_summary jsonb, p_planned_workout_id bigint DEFAULT NULL::bigint, p_mark_complete boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_summary jsonb := case
    when jsonb_typeof(coalesce(p_summary, '{}'::jsonb)) = 'object' then coalesce(p_summary, '{}'::jsonb)
    else '{}'::jsonb
  end;
  planned public.planned_workouts%rowtype;
  planned_kind text;
  summary_role text := coalesce(nullif(safe_summary->>'deviceRole', ''), 'none');
  activity_type text;
  activity_name text;
  summary_room_id uuid;
  duration_seconds integer := greatest(0, coalesce((safe_summary->>'durationSeconds')::integer, round(coalesce((safe_summary->>'durationMs')::numeric, 0) / 1000)::integer, 0));
  distance_meters double precision := greatest(0, coalesce((safe_summary->>'distanceMeters')::double precision, 0));
  avg_hr integer := nullif(round(coalesce((safe_summary->>'avgHeartRateBpm')::numeric, 0)), 0)::integer;
  max_hr integer := nullif(round(coalesce((safe_summary->>'maxHeartRateBpm')::numeric, 0)), 0)::integer;
  started_at timestamptz := to_timestamp(coalesce((safe_summary->>'startedAtMs')::double precision, extract(epoch from now()) * 1000) / 1000.0);
  ended_at timestamptz := to_timestamp(coalesce((safe_summary->>'endedAtMs')::double precision, extract(epoch from now()) * 1000) / 1000.0);
  next_summary_id uuid;
  next_health_activity_id bigint;
  planned_completed boolean := false;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'Saker account required' using errcode = '42501';
  end if;

  -- Round 3 (DBF3-08): the summary is stored in arena_session_summaries.metadata; cap its
  -- size like the room metadata (8 KB) and the number of saves per account.
  if octet_length(coalesce(p_summary, '{}'::jsonb)::text) > 8192 then
    raise exception 'summary too large' using errcode = '22023';
  end if;
  perform private.saker_take_social_rate_token(current_user_id, 'connect_activity');

  if safe_summary ? 'roomId' and nullif(safe_summary->>'roomId', '') is not null then
    summary_room_id := (safe_summary->>'roomId')::uuid;
    -- Only a room the caller owns or took part in (F3-05); otherwise the
    -- activity is still saved, without the room link.
    if not exists (
      select 1 from public.arena_room_participants participant
       where participant.room_id = summary_room_id
         and participant.user_id = current_user_id
    ) and not exists (
      select 1 from public.arena_rooms room
       where room.id = summary_room_id
         and room.owner_user_id = current_user_id
    ) then
      summary_room_id := null;
    end if;
  end if;

  if p_planned_workout_id is not null then
    select *
    into planned
    from public.planned_workouts workout
    where workout.id = p_planned_workout_id
      and workout.user_id = current_user_id
    for update;

    if planned.id is null then
      raise exception 'Planned workout not found' using errcode = 'P0002';
    end if;

    planned_kind := lower(planned.workout_type);

    if planned_kind not in ('run', 'bike') then
      raise exception 'Only run and bike planner activities can be started in Saker Connect' using errcode = '22023';
    end if;

    if (planned_kind = 'run' and summary_role <> 'treadmill')
      or (planned_kind = 'bike' and summary_role <> 'bike') then
      raise exception 'Activity role does not match planned workout type' using errcode = '22023';
    end if;
  end if;

  insert into public.arena_session_summaries (
    room_id,
    user_id,
    local_guest_id,
    started_at,
    ended_at,
    duration_seconds,
    distance_meters,
    avg_power_watts,
    avg_hr_bpm,
    avg_speed_mps,
    metadata
  )
  values (
    summary_room_id,
    current_user_id,
    nullif(safe_summary->>'localGuestId', ''),
    started_at,
    ended_at,
    duration_seconds,
    distance_meters,
    nullif(safe_summary->>'avgPowerWatts', '')::double precision,
    nullif(safe_summary->>'avgHeartRateBpm', '')::double precision,
    nullif(safe_summary->>'avgSpeedMps', '')::double precision,
    safe_summary
      || jsonb_build_object(
        'phase', 'saker-connect-activity-sync-v1',
        'source', 'saker-connect',
        'plannedWorkoutId', p_planned_workout_id
      )
  )
  returning id into next_summary_id;

  if summary_role in ('bike', 'treadmill') then
    activity_type := case summary_role
      when 'bike' then 'cycling'
      else 'running'
    end;
    activity_name := left(
      coalesce(
        nullif(planned.name, ''),
        nullif(safe_summary->>'worldName', ''),
        case summary_role when 'bike' then 'Saker Ride' else 'Saker Run' end
      ),
      160
    );

    insert into public.health_activities (
      user_id,
      external_id,
      activity_type,
      name,
      start_time,
      duration_seconds,
      distance_m,
      calories,
      avg_hr,
      max_hr,
      source,
      logged_at
    )
    values (
      current_user_id,
      'saker-connect:' || next_summary_id::text,
      activity_type,
      activity_name,
      started_at,
      duration_seconds,
      distance_meters,
      0,
      avg_hr,
      max_hr,
      'saker_connect',
      ended_at
    )
    returning id into next_health_activity_id;
  end if;

  if p_planned_workout_id is not null
    and next_health_activity_id is not null
    and (
      p_mark_complete
      or coalesce((safe_summary->>'completed')::boolean, false)
    ) then
    perform public.complete_planned_workout(
      p_planned_workout_id,
      null,
      next_health_activity_id
    );
    planned_completed := true;
  end if;

  return jsonb_build_object(
    'arena_summary_id', next_summary_id,
    'health_activity_id', next_health_activity_id,
    'planned_workout_id', p_planned_workout_id,
    'planned_completed', planned_completed
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.preview_arena_room_by_code(p_room_code text)
 RETURNS TABLE(id uuid, owner_user_id uuid, room_code text, name text, visibility text, status text, world_id text, room_mode text, host_participant_id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, metadata jsonb)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  target_room public.arena_rooms%rowtype;
  target_access text;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if safe_room_code = '' then
    return;
  end if;

  -- Room codes cannot be guessed at speed (F3-07). The function is VOLATILE so
  -- PostgREST runs it read-write and every attempt is charged (round 2, D2-01).
  perform private.saker_take_social_rate_token(current_user_id, 'arena_code');

  select *
  into target_room
  from public.arena_rooms room
  where room.room_code = safe_room_code
    and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
  limit 1;

  if target_room.id is null
     -- Round 3 (DBF3-07): blocks hide the room.
     or private.saker_arena_owner_blocked(current_user_id, target_room.owner_user_id) then
    return;
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    when target_room.visibility = 'unlisted' and target_room.room_mode = 'private_room' then 'code'
    else 'unknown'
  end;

  if target_access = 'unknown' then
    return;
  end if;

  if target_access = 'friends'
    and (
      is_anonymous
      or not public.saker_are_friends(current_user_id, target_room.owner_user_id)
    ) then
    return;
  end if;

  return query
    select
      target_room.id,
      target_room.owner_user_id,
      target_room.room_code,
      target_room.name,
      target_room.visibility,
      target_room.status,
      target_room.world_id,
      target_room.room_mode,
      target_room.host_participant_id,
      target_room.created_at,
      target_room.ended_at,
      target_room.metadata;
end;
$function$;

CREATE OR REPLACE FUNCTION public.search_users(query text, lim integer DEFAULT 20)
 RETURNS TABLE(id uuid, username text, display_name text, avatar_url text, bio text, is_public boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _safe_lim INT := LEAST(GREATEST(COALESCE(lim, 20), 1), 25);
  _q TEXT := trim(query);
  -- % and _ in the query are literal characters (wave 2, P2-S5).
  _pattern TEXT := replace(replace(replace(trim(query), '\', '\\'), '%', '\%'), '_', '\_');
  _handle TEXT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF _q IS NULL OR char_length(_q) < 2 THEN
    RETURN;
  END IF;

  IF COALESCE(NULLIF(auth.jwt() ->> 'is_anonymous', '')::boolean, false) THEN
    RETURN;
  END IF;

  _handle := lower(regexp_replace(_q, '^@', ''));

  PERFORM private.saker_take_social_rate_token(_caller, 'user_search');

  RETURN QUERY
  SELECT
    p.id,
    p.username,
    p.display_name,
    p.avatar_url,
    CASE
      WHEN public._can_see_user(_caller, p.id) THEN p.bio
      ELSE NULL
    END AS bio,
    p.is_public
  FROM public.user_profiles p
  WHERE p.id != _caller
    AND p.username IS NOT NULL
    AND NOT public._is_user_socially_suspended(p.id)
    AND NOT private.saker_account_deletion_blocks_access(p.id)
    AND (
      -- Exact handle (case-insensitive, whole username): any account (D2-02).
      lower(p.username) = _handle
      OR (
        (p.username ILIKE '%' || _pattern || '%'
         OR p.display_name ILIKE '%' || _pattern || '%')
        AND private.saker_search_may_list_user(_caller, p.id, p.is_public)
      )
    )
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_blocks b
       WHERE (b.blocker_id = _caller AND b.blocked_id = p.id)
          OR (b.blocker_id = p.id AND b.blocked_id = _caller)
    )
  ORDER BY
    CASE
      WHEN lower(p.username) = lower(_q) THEN 0
      WHEN lower(p.username) LIKE lower(_pattern) || '%' THEN 1
      ELSE 2
    END,
    p.username
  LIMIT _safe_lim;
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_saker_players(p_query text, p_limit integer DEFAULT 20)
 RETURNS TABLE(user_id uuid, username text, display_name text, avatar_url text, is_public boolean, follow_status text, can_view_profile boolean)
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  _query text := left(btrim(coalesce(p_query, '')), 80);
  -- % and _ in the query are literal characters (security review F3-02).
  _pattern text := replace(replace(replace(left(btrim(coalesce(p_query, '')), 80), '\', '\\'), '%', '\%'), '_', '\_');
  _limit integer := least(greatest(coalesce(p_limit, 20), 1), 25);
  _handle text := lower(regexp_replace(left(btrim(coalesce(p_query, '')), 80), '^@', ''));
BEGIN
  IF _caller IS NULL OR _is_anonymous OR char_length(_query) < 2 THEN
    RETURN;
  END IF;

  -- One search costs one token. VOLATILE, so the token is always recorded
  -- (round 2, D2-01).
  PERFORM private.saker_take_social_rate_token(_caller, 'user_search');

  RETURN QUERY
  SELECT
    profile.id,
    profile.username,
    profile.display_name,
    profile.avatar_url,
    profile.is_public,
    CASE
      WHEN following.status = 'accepted' AND follower.status = 'accepted' THEN 'mutual'
      WHEN following.status = 'accepted' THEN 'following'
      WHEN following.status = 'pending' THEN 'pending'
      WHEN follower.status = 'accepted' THEN 'follower'
      ELSE 'none'
    END,
    public._can_see_user(_caller, profile.id)
  FROM public.user_profiles profile
  LEFT JOIN public.user_follows following
    ON following.follower_id = _caller
   AND following.following_id = profile.id
  LEFT JOIN public.user_follows follower
    ON follower.follower_id = profile.id
   AND follower.following_id = _caller
  WHERE profile.id <> _caller
    AND (
      -- Exact handle (case-insensitive, whole username): any account (D2-02).
      lower(profile.username) = _handle
      OR (
        (profile.username ILIKE '%' || _pattern || '%'
         OR profile.display_name ILIKE '%' || _pattern || '%')
        AND private.saker_search_may_list_user(_caller, profile.id, profile.is_public)
      )
    )
    AND NOT public._is_user_socially_suspended(profile.id)
    AND NOT private.saker_account_deletion_blocks_access(profile.id)
    AND NOT EXISTS (
      SELECT 1
        FROM public.user_blocks blocks
       WHERE (blocks.blocker_id = _caller AND blocks.blocked_id = profile.id)
          OR (blocks.blocker_id = profile.id AND blocks.blocked_id = _caller)
    )
  ORDER BY
    CASE
      WHEN lower(profile.username) = lower(_query) THEN 0
      WHEN lower(profile.username) LIKE lower(_pattern) || '%' THEN 1
      WHEN lower(profile.display_name) = lower(_query) THEN 2
      ELSE 3
    END,
    coalesce(nullif(profile.username, ''), profile.display_name, profile.id::text)
  LIMIT _limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.saker_account_access_allowed()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE caller uuid:=auth.uid(); sid text:=auth.jwt()->>'session_id';
BEGIN
  IF caller IS NULL OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes'
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=caller)
    OR private.saker_account_deletion_blocks_access(caller) THEN RETURN false; END IF;
  -- Authenticated gateway requests include Data API and Storage. SQL admin and the
  -- restricted semantic login retain their independent authorization contracts.
  IF current_setting('role',true)='authenticated'
    AND session_user NOT IN ('postgres','supabase_admin') THEN
    IF sid IS NULL OR sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RETURN false; END IF;
    RETURN EXISTS(SELECT 1 FROM auth.sessions WHERE id=sid::uuid AND user_id=caller
      AND (not_after IS NULL OR not_after>clock_timestamp()));
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_lock_account(p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1 FROM auth.users WHERE id=p_user_id FOR KEY SHARE;
  IF NOT FOUND OR private.saker_account_deletion_blocks_access(p_user_id) THEN
    RAISE EXCEPTION 'The account is unavailable.' USING ERRCODE='42501';
  END IF;
END; $function$;

-- Round 4 (D4-03): account deletion waits up to 30 s for the table barriers (function-level
-- lock_timeout) instead of inheriting the 3 s of the client sync paths. The planner barrier
-- is taken here directly, in the order of private.saker_planner_lock_tables(), because that
-- helper's own 3 s setting would apply while it runs.
-- Round 5 (DBF5-02 / D5-01): the barriers follow the canonical order (nutrition first).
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

-- Function grants ------------------------------------------------------------------------------

-- F3 / F3-06: relationship oracle. Callers (arena_can_read_event, join_arena_room,
-- list_joinable_arena_rooms, list_saker_arena_friends, preview_arena_room_by_code) are
-- SECURITY DEFINER functions owned by postgres; no policy calls it.
REVOKE EXECUTE ON FUNCTION public.saker_are_friends(uuid, uuid) FROM PUBLIC, anon, authenticated;
-- F4: only create_arena_event (SECURITY DEFINER) calls it; no policy does.
REVOKE EXECUTE ON FUNCTION public.arena_can_create_event(uuid) FROM PUBLIC, anon, authenticated;
-- F8: clients go through import_history_workout (SECURITY DEFINER), which keeps the lock.
REVOKE EXECUTE ON FUNCTION public.import_hevy_workout(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saker_are_friends(uuid, uuid),
                          public.arena_can_create_event(uuid),
                          public.import_hevy_workout(jsonb) TO service_role;

-- F9: pure helpers. authenticated keeps EXECUTE (table CHECK constraints and indexes it writes
-- through use some of them). get_min_supported_build (pre-login), saker_sync_contract_version
-- and saker_primary_request_guard (pre-request hook for every API role) are unchanged.
DO $f9$
DECLARE
  v_fn regprocedure;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public._food_log_counts_toward_daily_limit(text)',
    'public.build_exercise_display_name(text,text)',
    'public.compact_exercise_search_text(text)',
    'public.hevy_normalize_title(text)',
    'public.normalize_exercise_search_text(text)',
    'public.passport_badge_result_label(text,jsonb,integer)',
    'public.passport_badge_result_time(text,jsonb,integer)',
    'public.passport_badge_result_type_label(text,text,text)',
    'public.passport_distance_label(numeric)',
    'public.passport_duration_label(integer)',
    'public.passport_metric_summary(text,jsonb)',
    'public.passport_normalize_badge_result_type_label(text)',
    'public.passport_prepend_image(text[],text)',
    'public.passport_reconcile_post_images(text[],text,text,boolean)',
    'public.passport_remove_image(text[],text)',
    'public.resolve_exercise_display_name(text,text)',
    'public.session_snapshot_is_valid(jsonb)',
    'public.template_content_is_valid(text,jsonb)'
  ]::regprocedure[]
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', v_fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', v_fn);
  END LOOP;
END
$f9$;

-- Policies -------------------------------------------------------------------------------------

-- DB1-01: passport entries are read directly by their owner only.
ALTER POLICY uep_select ON public.user_event_participations
  USING (((SELECT auth.uid()) = user_id) AND (deleted_at IS NULL));

-- DB1-02: session summaries are read directly by their owner only.
DROP POLICY IF EXISTS "arena summaries read own or hosted" ON public.arena_session_summaries;
DROP POLICY IF EXISTS "arena summaries read own" ON public.arena_session_summaries;
CREATE POLICY "arena summaries read own" ON public.arena_session_summaries
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- F3-05: a summary inserted through the Data API may only name a room the caller owns or
-- joined (room_id is not in the column UPDATE grant).
ALTER POLICY "arena summaries insert own" ON public.arena_session_summaries
  WITH CHECK (
    (user_id = (SELECT auth.uid()))
    AND (COALESCE((NULLIF(((SELECT auth.jwt()) ->> 'is_anonymous'), ''))::boolean, false) IS FALSE)
    AND (
      room_id IS NULL
      OR EXISTS (SELECT 1 FROM public.arena_room_participants p
                  WHERE p.room_id = arena_session_summaries.room_id
                    AND p.user_id = (SELECT auth.uid()))
      OR EXISTS (SELECT 1 FROM public.arena_rooms r
                  WHERE r.id = arena_session_summaries.room_id
                    AND r.owner_user_id = (SELECT auth.uid()))
    )
  );

-- DB1-03: the "no other participants" guard compares with the instance id, sees every
-- participation, and users cannot point their own instance at an official event.
ALTER POLICY event_instances_delete ON public.event_instances
  USING (((SELECT auth.uid()) = created_by_user_id)
         AND NOT public._event_instance_has_other_participants(id));
ALTER POLICY event_instances_insert ON public.event_instances
  WITH CHECK (((SELECT auth.uid()) = created_by_user_id)
              AND (official_event_id IS NULL OR public.is_verified_admin()));
-- Round 2 (D2-04): the creator may edit only an instance that is not an official one,
-- before and after the change; an aal2 admin may edit any.
ALTER POLICY event_instances_update ON public.event_instances
  USING ((((SELECT auth.uid()) = created_by_user_id) AND official_event_id IS NULL)
         OR public.is_verified_admin())
  WITH CHECK ((((SELECT auth.uid()) = created_by_user_id) AND official_event_id IS NULL)
              OR public.is_verified_admin());

-- DB1-05: policies declared TO public apply to authenticated only. Equivalent: anon holds no
-- table grant and service_role and postgres bypass RLS.
DO $db105$
DECLARE
  v_pair text[];
BEGIN
  FOREACH v_pair SLICE 1 IN ARRAY ARRAY[
    ['comment_likes', 'No direct access to comment_likes'],
    ['post_likes', 'No direct access to post_likes'],
    ['equipment_brands', 'eb_delete'], ['equipment_brands', 'eb_insert'], ['equipment_brands', 'eb_select'],
    ['health_activities', 'health_activities_delete'], ['health_activities', 'health_activities_insert'],
    ['health_activities', 'health_activities_select'], ['health_activities', 'health_activities_update'],
    ['health_daily_summaries', 'health_daily_summaries_delete'], ['health_daily_summaries', 'health_daily_summaries_insert'],
    ['health_daily_summaries', 'health_daily_summaries_select'], ['health_daily_summaries', 'health_daily_summaries_update'],
    ['notifications', 'notifications_select'],
    ['nutrition_checkins', 'nutrition_checkins_delete'], ['nutrition_checkins', 'nutrition_checkins_insert'],
    ['nutrition_checkins', 'nutrition_checkins_select'], ['nutrition_checkins', 'nutrition_checkins_update'],
    ['nutrition_goal_plans', 'nutrition_goal_plans_delete'], ['nutrition_goal_plans', 'nutrition_goal_plans_insert'],
    ['nutrition_goal_plans', 'nutrition_goal_plans_select'], ['nutrition_goal_plans', 'nutrition_goal_plans_update'],
    ['nutrition_goal_preferences', 'nutrition_goal_preferences_delete'], ['nutrition_goal_preferences', 'nutrition_goal_preferences_insert'],
    ['nutrition_goal_preferences', 'nutrition_goal_preferences_select'], ['nutrition_goal_preferences', 'nutrition_goal_preferences_update'],
    ['nutrition_goal_targets', 'nutrition_goal_targets_delete'], ['nutrition_goal_targets', 'nutrition_goal_targets_insert'],
    ['nutrition_goal_targets', 'nutrition_goal_targets_select'], ['nutrition_goal_targets', 'nutrition_goal_targets_update'],
    ['planned_recovery_sessions', 'Users manage own planned_recovery_sessions'],
    ['planned_workout_sets', 'Users access own planned_workout_sets'],
    ['planned_workout_steps', 'Users manage own workout steps'],
    ['post_comments', 'post_comments_delete'], ['post_comments', 'post_comments_insert'], ['post_comments', 'post_comments_select'],
    ['profiles', 'profiles_delete_own'], ['profiles', 'profiles_insert_own'],
    ['profiles', 'profiles_select_own'], ['profiles', 'profiles_update_own'],
    ['routines', 'routines_shared_select'],
    ['tdee_excluded_days', 'tdee_excluded_days_delete'], ['tdee_excluded_days', 'tdee_excluded_days_insert'],
    ['tdee_excluded_days', 'tdee_excluded_days_select'], ['tdee_excluded_days', 'tdee_excluded_days_update'],
    ['tdee_history', 'tdee_history_delete'], ['tdee_history', 'tdee_history_insert'], ['tdee_history', 'tdee_history_select'],
    ['user_posts', 'user_posts_insert'], ['user_posts', 'user_posts_select'], ['user_posts', 'user_posts_update'],
    ['user_profiles', 'Users can insert own profile'], ['user_profiles', 'Users can update own profile'],
    ['user_profiles', 'Users can view own profile'], ['user_profiles', 'user_profiles_delete_own'],
    ['weight_goals', 'weight_goals_delete'], ['weight_goals', 'weight_goals_insert'],
    ['weight_goals', 'weight_goals_select'], ['weight_goals', 'weight_goals_update']
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                WHERE schemaname = 'public' AND tablename = v_pair[1] AND policyname = v_pair[2]) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated', v_pair[2], v_pair[1]);
    END IF;
  END LOOP;
END
$db105$;

-- DB1-05: write grants that no policy allows (RLS already denies these writes).
REVOKE INSERT, UPDATE, DELETE ON public.banned_words, public.equipment_models, public.exercises,
  public.notifications, public.planned_workouts, public.user_follows FROM authenticated;
REVOKE UPDATE, DELETE ON public.food_cache_flags, public.food_flags, public.template_versions
  FROM authenticated;
REVOKE DELETE ON public.templates, public.user_privacy_settings
  FROM authenticated;
REVOKE UPDATE ON public.user_blocks FROM authenticated;

-- DB1-06: RLS on the two private tables that lacked it (owner and service_role bypass it).
ALTER TABLE private.performance_recompute_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.performance_scoring_versions ENABLE ROW LEVEL SECURITY;

-- DB1-06: the account-liveness restrictive policy every other public table carries.
DO $db106$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['user_mutes', 'race_catalog', 'race_catalog_distances', 'race_places']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies
                    WHERE schemaname = 'public' AND tablename = v_table
                      AND policyname = 'saker_live_account') THEN
      EXECUTE format(
        'CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
        'USING ((SELECT public.saker_account_access_allowed())) '
        'WITH CHECK ((SELECT public.saker_account_access_allowed()))', v_table);
    END IF;
  END LOOP;
END
$db106$;

-- DB1-07: the filter list is read only by _check_vulgarity (SECURITY DEFINER).
DROP POLICY IF EXISTS bw_select ON public.banned_words;
REVOKE ALL ON public.banned_words FROM anon, authenticated;

-- SE-02: keep 30 days of food-log idempotency and rate-limit rows (the daily limit looks back
-- one day; client retries happen within minutes).
DO $se02$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE NOTICE 'pg_cron is not installed; saker-food-log-request-retention not scheduled';
    RETURN;
  END IF;
  PERFORM cron.schedule(
    'saker-food-log-request-retention',
    '17 5 * * *',
    $job$DELETE FROM public.food_log_client_requests WHERE created_at < now() - interval '30 days'; DELETE FROM public.food_log_rate_limit_events WHERE created_at < now() - interval '30 days'$job$
  );
END
$se02$;

-- Platform-owned objects --------------------------------------------------------------------

-- B7-01: pg_net. Its objects belong to supabase_admin; only a role that owns them (or a
-- superuser) can revoke the PUBLIC grants. Elsewhere this step changes nothing and says so.
DO $b701$
DECLARE
  v_owner oid := (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'net');
BEGIN
  IF v_owner IS NULL THEN
    RETURN;
  END IF;
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
     AND NOT pg_catalog.pg_has_role(current_user, v_owner, 'MEMBER') THEN
    RAISE NOTICE 'B7-01 not applied: % does not own schema net. Ask Supabase support to revoke PUBLIC, anon and authenticated access to pg_net.', current_user;
    RETURN;
  END IF;
  REVOKE ALL ON SCHEMA net FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON ALL TABLES IN SCHEMA net FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA net FROM PUBLIC, anon, authenticated;
  REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA net FROM PUBLIC, anon, authenticated;
  -- private.notify_content_report (SECURITY DEFINER, owner postgres) keeps working.
  GRANT USAGE ON SCHEMA net TO postgres, service_role;
  GRANT ALL ON ALL TABLES IN SCHEMA net TO postgres, service_role;
  GRANT ALL ON ALL SEQUENCES IN SCHEMA net TO postgres, service_role;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA net TO postgres, service_role;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'supabase_functions_admin') THEN
    GRANT USAGE ON SCHEMA net TO supabase_functions_admin;
    GRANT ALL ON ALL TABLES IN SCHEMA net TO supabase_functions_admin;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA net TO supabase_functions_admin;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA net TO supabase_functions_admin;
  END IF;
END
$b701$;

-- DB1-08: objects created by supabase_admin in public must not be born open to the API roles.
DO $db108$
DECLARE
  v_admin oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'supabase_admin');
BEGIN
  IF v_admin IS NULL THEN
    RETURN;
  END IF;
  IF NOT (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
     AND NOT pg_catalog.pg_has_role(current_user, v_admin, 'MEMBER') THEN
    RAISE NOTICE 'DB1-08 not applied: % cannot alter supabase_admin default privileges. Ask Supabase support.', current_user;
    RETURN;
  END IF;
  ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
  ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
END
$db108$;


-- Round 2 ------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_friends(lim integer DEFAULT 50, cursor_ts timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(follow_id uuid, user_id uuid, username text, display_name text, avatar_url text, is_public boolean, friended_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 50), 1), 100);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    with friend_edges as (
      select
        follows.id as follow_id,
        case
          when follows.follower_id = current_user_id then follows.following_id
          else follows.follower_id
        end as friend_user_id,
        follows.created_at as friended_at
      from public.user_follows follows
      where follows.status = 'accepted'
        and (
          follows.follower_id = current_user_id
          or follows.following_id = current_user_id
        )
        and (cursor_ts is null or follows.created_at < cursor_ts)
        -- Friends follow each other (round 2, DBF-03).
        and exists (
          select 1
          from public.user_follows reverse_follow
          where reverse_follow.status = 'accepted'
            and reverse_follow.follower_id = follows.following_id
            and reverse_follow.following_id = follows.follower_id
        )
    ),
    distinct_friends as (
      select distinct on (friend_edges.friend_user_id)
        friend_edges.follow_id,
        friend_edges.friend_user_id,
        friend_edges.friended_at
      from friend_edges
      order by friend_edges.friend_user_id, friend_edges.friended_at desc
    )
    select
      friends.follow_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      profile.is_public,
      friends.friended_at
    from distinct_friends friends
    join public.user_profiles profile
      on profile.id = friends.friend_user_id
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = friends.friend_user_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
      -- Round 4 (DBF4-05): also hides accounts whose deletion is under way.
      and not private.saker_account_hidden_from_others(friends.friend_user_id)
    order by friends.friended_at desc
    limit safe_lim;
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_saker_arena_friends()
 RETURNS TABLE(friend_user_id uuid, username text, display_name text, avatar_url text, bio text, is_public boolean, room_id uuid, room_code text, room_name text, world_id text, room_mode text, room_access text, room_created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform public.cleanup_expired_arena_resumes();

  return query
    with current_account as (
      select
        (select auth.uid()) as user_id,
        coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous
    ),
    accepted_friends as (
      select distinct
        case
          when follows.follower_id = current_account.user_id then follows.following_id
          else follows.follower_id
        end as friend_user_id
      from public.user_follows follows
      cross join current_account
      where current_account.user_id is not null
        and current_account.is_anonymous is false
        and follows.status = 'accepted'
        and (
          follows.follower_id = current_account.user_id
          or follows.following_id = current_account.user_id
        )
        -- Friends follow each other (round 2, DBF-03).
        and exists (
          select 1
          from public.user_follows reverse_follow
          where reverse_follow.status = 'accepted'
            and reverse_follow.follower_id = follows.following_id
            and reverse_follow.following_id = follows.follower_id
        )
    )
    select
      friends.friend_user_id,
      profile.username,
      profile.display_name,
      profile.avatar_url,
      case
        when public._can_see_user(current_account.user_id, profile.id) then profile.bio
        else null
      end as bio,
      profile.is_public,
      active_room.room_id,
      active_room.room_code,
      active_room.room_name,
      active_room.world_id,
      active_room.room_mode,
      active_room.room_access,
      active_room.room_created_at
    from accepted_friends friends
    cross join current_account
    join public.user_profiles profile on profile.id = friends.friend_user_id
    left join lateral (
      select
        room.id as room_id,
        room.room_code,
        room.name as room_name,
        room.world_id,
        room.room_mode,
        case
          when room.visibility = 'public' and room.room_mode = 'public_room' then 'public'
          when room.visibility = 'private' and room.room_mode = 'private_room' then 'friends'
          else 'code'
        end as room_access,
        room.created_at as room_created_at
      from public.arena_rooms room
      where room.owner_user_id = friends.friend_user_id
        and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
        -- Round 4 (DBF4-01): a friend's active room (their Arena presence) is shown only
        -- when they turned on arena_presence_visible (default off, as on the website).
        and coalesce((
          select privacy.arena_presence_visible
          from public.user_privacy_settings privacy
          where privacy.user_id = friends.friend_user_id
        ), false)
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
            room.visibility = 'private'
            and room.room_mode = 'private_room'
            and public.saker_are_friends(current_account.user_id, room.owner_user_id)
          )
        )
      order by room.created_at desc
      limit 1
    ) active_room on true
    where not public._is_user_socially_suspended(profile.id)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_account.user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_account.user_id)
      )
    order by
      active_room.room_created_at desc nulls last,
      coalesce(nullif(profile.display_name, ''), profile.username, friends.friend_user_id::text);
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_event_friends_count(p_instance_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller  UUID := auth.uid();
  _count   INT := 0;
  _avatars JSONB := '[]'::jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  WITH visible_participants AS (
    SELECT uep.user_id
      FROM public.user_event_participations uep
     WHERE uep.event_instance_id = p_instance_id
       AND uep.user_id <> _caller
       AND uep.deleted_at IS NULL
       -- Mutual friends only (round 2, DBF-03 / DBF-09).
       AND public.saker_are_friends(_caller, uep.user_id)
       AND public._can_see_section(_caller, uep.user_id, 'show_hardware')
  )
  SELECT count(*), COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'user_id', vp.user_id,
        'avatar_url', up.avatar_url,
        'display_name', up.display_name
      )
    ) FILTER (WHERE rn <= 3),
    '[]'::jsonb
  )
    INTO _count, _avatars
    FROM (
      SELECT vp.user_id, row_number() OVER () AS rn
        FROM visible_participants vp
    ) vp
    LEFT JOIN public.user_profiles up ON up.id = vp.user_id;

  RETURN jsonb_build_object(
    'count', _count,
    'friend_avatars', _avatars
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_friend_candidates(query text)
 RETURNS TABLE(user_id uuid, display_name text, handle text, avatar_url text, relationship_state text, request_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  raw_query text := btrim(coalesce(query, ''));
  normalized_query text := lower(regexp_replace(btrim(coalesce(query, '')), '^@', ''));
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if is_anonymous then
    raise exception 'saker account required' using errcode = '28000';
  end if;

  if raw_query = '' then
    return;
  end if;

  if normalized_query !~ '^[a-z0-9_]{3,24}$' then
    return;
  end if;

  return query
    with candidate as (
      select
        profile.id,
        profile.display_name,
        profile.username,
        profile.avatar_url
      from public.user_profiles profile
      join public.user_privacy_settings privacy
        on privacy.user_id = profile.id
        and privacy.allow_friend_search_by_handle is true
      where profile.id <> current_user_id
        and lower(profile.username) = normalized_query
      limit 1
    )
    select
      candidate.id as user_id,
      coalesce(nullif(candidate.display_name, ''), candidate.username, 'Saker athlete') as display_name,
      candidate.username as handle,
      candidate.avatar_url,
      -- Round 2 (DBF-03): friends follow each other. A single follow, pending or
      -- accepted, is a request in its direction until the other side follows back.
      case
        when public.saker_are_friends(current_user_id, candidate.id) then 'friend'
        when relation.id is null then 'none'
        when relation.follower_id = current_user_id then 'outgoing_request'
        else 'incoming_request'
      end as relationship_state,
      case
        when public.saker_are_friends(current_user_id, candidate.id) then null
        else relation.id
      end as request_id
    from candidate
    left join lateral (
      select
        follows.id,
        follows.status,
        follows.follower_id,
        follows.following_id,
        follows.created_at
      from public.user_follows follows
      where (
          follows.follower_id = current_user_id
          and follows.following_id = candidate.id
        )
        or (
          follows.follower_id = candidate.id
          and follows.following_id = current_user_id
        )
      order by
        case when follows.status = 'pending' then 0 else 1 end,
        follows.created_at desc
      limit 1
    ) relation on true
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = candidate.id)
           or (blocks.blocker_id = candidate.id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = candidate.id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
      -- Round 4 (DBF4-05): also hides accounts whose deletion is under way.
      and not private.saker_account_hidden_from_others(candidate.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.send_friend_request(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  relationship public.user_follows%rowtype;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_user_id is null or current_user_id = target_user_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  -- Round 4 (DBF4-04): a suspended account cannot send requests (as in follow_user).
  perform public._assert_social_account_not_suspended(current_user_id);

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, target_user_id::text) || ':' || greatest(current_user_id::text, target_user_id::text))
  );

  if not exists (select 1 from public.user_profiles profile where profile.id = target_user_id) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.user_blocks blocks
    where (blocks.blocker_id = current_user_id and blocks.blocked_id = target_user_id)
       or (blocks.blocker_id = target_user_id and blocks.blocked_id = current_user_id)
  ) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.social_account_moderation moderation
    where moderation.user_id = target_user_id
      and moderation.is_suspended is true
      and moderation.lifted_at is null
  ) or private.saker_account_hidden_from_others(target_user_id) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  select *
  into relationship
  from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    )
    or (
      follows.follower_id = target_user_id
      and follows.following_id = current_user_id
    )
  -- Round 2 (DBF-03): an existing row in either direction is the request; a pending
  -- row wins over an accepted one-way follow.
  order by
    case when follows.status = 'pending' then 0 else 1 end,
    follows.created_at desc
  limit 1;

  if relationship.id is null then
    insert into public.user_follows (follower_id, following_id, status)
    values (current_user_id, target_user_id, 'pending')
    on conflict on constraint uf_unique do nothing
    returning *
    into relationship;
  end if;

  if relationship.id is null then
    select *
    into relationship
    from public.user_follows follows
    where follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    limit 1;
  end if;

  return jsonb_build_object(
    'request_id', relationship.id,
    'relationship_state',
      case
        when public.saker_are_friends(current_user_id, target_user_id) then 'friend'
        when relationship.follower_id = current_user_id then 'outgoing_request'
        else 'incoming_request'
      end
  );
end;
$function$;

-- DBF-03: accepting a friend request accepts the request row and makes the caller follow
-- the requester back.
-- Round 3 (D3-01 / DBF3-01): the follow back is accepted at once only when the requester's
-- profile is public. For a private requester it is a pending request that the requester
-- approves (the RPC then answers outgoing_request). A pending row cannot tell an app follow
-- request from a website friend request, so accepting it never approves anything on the
-- requester's behalf, and the caller's own pending request to a private requester stays
-- pending. Suspended accounts cannot accept, and a suspended requester's row is withdrawn
-- (as respond_follow_request does).
CREATE OR REPLACE FUNCTION public.accept_friend_request(request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  accepted public.user_follows%rowtype;
  requester_public boolean;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  select *
  into accepted
  from public.user_follows follows
  where follows.id = request_id
    and follows.following_id = current_user_id
    and follows.status in ('pending', 'accepted')
  for update;

  if accepted.id is null then
    raise exception 'friend request not found' using errcode = '42501';
  end if;

  -- Round 3: the suspension checks of respond_follow_request.
  perform public._assert_social_account_not_suspended(current_user_id);
  if public._is_user_socially_suspended(accepted.follower_id) then
    if accepted.status = 'pending' then
      delete from public.user_follows follows where follows.id = accepted.id;
      return jsonb_build_object('request_id', null, 'relationship_state', 'none');
    end if;
    raise exception 'friend request not found' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.user_blocks blocks
    where (blocks.blocker_id = current_user_id and blocks.blocked_id = accepted.follower_id)
       or (blocks.blocker_id = accepted.follower_id and blocks.blocked_id = current_user_id)
  ) then
    raise exception 'friend request not found' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, accepted.follower_id::text) || ':' || greatest(current_user_id::text, accepted.follower_id::text))
  );

  if accepted.status = 'pending' then
    update public.user_follows follows
    set status = 'accepted'
    where follows.id = accepted.id;
  end if;

  select coalesce(profile.is_public, false)
  into requester_public
  from public.user_profiles profile
  where profile.id = accepted.follower_id;

  -- The caller's own follow back (D3-01): accepted only when the requester's profile is
  -- public; otherwise a pending request that the requester approves.
  update public.user_follows follows
  set status = 'accepted'
  where follows.follower_id = current_user_id
    and follows.following_id = accepted.follower_id
    and follows.status = 'pending'
    and coalesce(requester_public, false);

  insert into public.user_follows (follower_id, following_id, status)
  values (
    current_user_id,
    accepted.follower_id,
    case when coalesce(requester_public, false) then 'accepted' else 'pending' end
  )
  on conflict on constraint uf_unique do nothing;

  return jsonb_build_object(
    'request_id', accepted.id,
    'relationship_state',
      case
        when public.saker_are_friends(current_user_id, accepted.follower_id) then 'friend'
        else 'outgoing_request'
      end
  );
end;
$function$;

-- DBF-03: cancelling also withdraws a one-way follow that stands as the request (an
-- accepted follow the other account has not returned). A mutual follow is left alone:
-- remove_friend ends a friendship.
CREATE OR REPLACE FUNCTION public.cancel_friend_request(request_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_follows follows
  where follows.id = request_id
    and follows.follower_id = current_user_id
    and (
      follows.status = 'pending'
      or not exists (
        select 1
        from public.user_follows reverse_follow
        where reverse_follow.status = 'accepted'
          and reverse_follow.follower_id = follows.following_id
          and reverse_follow.following_id = current_user_id
      )
    );
end;
$function$;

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
    feed.image_url,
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
    feed.image_urls,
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
    feed.image_url,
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
    feed.image_urls,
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
    feed.image_url,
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
    feed.image_urls,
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
    feed.image_url,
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
    feed.image_urls,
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

-- DBF-04 helper: set the named keys of every object in a {key: object} map to null
-- (keys kept, so the app's parsers see the same shape).
CREATE OR REPLACE FUNCTION private.saker_null_keys_in_map(p_map jsonb, p_keys text[])
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN p_map IS NULL OR jsonb_typeof(p_map) <> 'object' THEN p_map
    ELSE COALESCE((
      SELECT jsonb_object_agg(e.key,
               CASE WHEN jsonb_typeof(e.value) = 'object'
                    THEN e.value || COALESCE((
                           SELECT jsonb_object_agg(k, 'null'::jsonb)
                             FROM unnest(p_keys) AS k
                            WHERE e.value ? k), '{}'::jsonb)
                    ELSE e.value END)
        FROM jsonb_each(p_map) AS e), '{}'::jsonb)
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_null_keys_in_map(jsonb, text[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.compare_users(p_target_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_can_compare boolean;
  v_can_workouts boolean;
  v_result jsonb;
  v_me_exercises jsonb;
  v_them_exercises jsonb;
  v_me_cardio jsonb;
  v_them_cardio jsonb;
  v_exercise_names jsonb;
  v_cardio_types jsonb;
  v_year_start timestamptz := date_trunc('year', now());
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF v_caller = p_target_id THEN
    RAISE EXCEPTION 'Cannot compare with yourself';
  END IF;

  -- Same suspension rule as get_user_profile (wave 2, P2-S5); the
  -- answer is the one a block gives, so no new response shape.
  IF public._is_user_socially_suspended(p_target_id) THEN
    RETURN jsonb_build_object('error', 'compare_not_allowed');
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'allow_compare')
    INTO v_can_compare;
  IF NOT v_can_compare THEN
    RETURN jsonb_build_object('error', 'compare_not_allowed');
  END IF;

  SELECT _can_see_section(v_caller, p_target_id, 'show_workouts')
    INTO v_can_workouts;
  IF NOT v_can_workouts THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH all_exercises AS (
    SELECT DISTINCT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment
    FROM public.workout_exercises we
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id IN (v_caller, p_target_id)
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  )
  SELECT COALESCE(
    jsonb_agg(
      exercise_key
      ORDER BY lower(display_name), lower(equipment), exercise_key
    ),
    '[]'::jsonb
  )
  INTO v_exercise_names
  FROM all_exercises;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = v_caller
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_me_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_target_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_them_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH all_types AS (
    SELECT DISTINCT activity_type
    FROM public.health_activities
    WHERE user_id IN (v_caller, p_target_id)
      AND activity_type NOT IN ('strength_training', 'other')
  )
  SELECT jsonb_agg(activity_type ORDER BY activity_type)
    INTO v_cardio_types
    FROM all_types;

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_me_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = v_caller
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  SELECT jsonb_object_agg(activity_type, cardio_obj)
  INTO v_them_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = p_target_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  -- The other athlete's lift numbers and activity results follow their privacy
  -- switches (round 2, DBF-04); keys stay, values become null. Round 5 (DBF5-04) adds
  -- best_volume_reps to the lift numbers.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, p_target_id);
  IF NOT v_vis.lifts THEN
    v_them_exercises := private.saker_null_keys_in_map(v_them_exercises, ARRAY['best_weight_kg', 'best_volume_kg', 'best_volume_weight_kg', 'best_volume_reps', 'total_volume_kg']);
  END IF;
  IF NOT v_vis.activity THEN
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['best_distance_m', 'best_duration_s', 'total_distance_m', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s', 'total_distance_year_m']);
  END IF;
  -- Round 4 (DBF4-01): run and cardio bests follow share_run_performances; totals and
  -- counts (training history) follow share_training_history.
  IF NOT v_vis.run_performances THEN
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['best_distance_m', 'best_duration_s', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s']);
  END IF;
  IF NOT v_vis.training_history THEN
    v_them_exercises := private.saker_null_keys_in_map(v_them_exercises, ARRAY['total_volume_kg', 'set_count']);
    v_them_cardio := private.saker_null_keys_in_map(v_them_cardio, ARRAY['total_distance_m', 'activity_count', 'total_distance_year_m', 'activity_count_year']);
  END IF;

  v_result := jsonb_build_object(
    'exercise_keys', COALESCE(v_exercise_names, '[]'::jsonb),
    'exercise_names', COALESCE(v_exercise_names, '[]'::jsonb),
    'cardio_types', COALESCE(v_cardio_types, '[]'::jsonb),
    'me_exercises', COALESCE(v_me_exercises, '{}'::jsonb),
    'them_exercises', COALESCE(v_them_exercises, '{}'::jsonb),
    'me_cardio', COALESCE(v_me_cardio, '{}'::jsonb),
    'them_cardio', COALESCE(v_them_cardio, '{}'::jsonb)
  );

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_personal_records(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_exercises jsonb;
  v_cardio jsonb;
  v_year_start timestamptz := date_trunc('year', now());
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Same suspension rule as get_user_profile (wave 2, P2-S5); the
  -- answer is the one a block gives, so no new response shape.
  IF v_caller <> target_user_id
     AND public._is_user_socially_suspended(target_user_id) THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  IF NOT _can_see_section(v_caller, target_user_id, 'show_workouts') THEN
    RETURN jsonb_build_object('error', 'workouts_private');
  END IF;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = target_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC, load_kg DESC, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_volume_kg', best_volume_kg,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  SELECT COALESCE(jsonb_object_agg(activity_type, cardio_obj), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type NOT IN ('strength_training', 'other', 'running')
    GROUP BY activity_type

    UNION ALL

    SELECT
      'running' AS activity_type,
      jsonb_build_object(
        'best_distance_m', MAX(distance_m),
        'best_duration_s', MAX(duration_seconds),
        'total_distance_m', SUM(distance_m),
        'activity_count', COUNT(*),
        'best_1mi_s', MIN(CASE WHEN distance_m BETWEEN 1529 AND 1690 THEN duration_seconds END),
        'best_5k_s', MIN(CASE WHEN distance_m BETWEEN 4750 AND 5250 THEN duration_seconds END),
        'best_10k_s', MIN(CASE WHEN distance_m BETWEEN 9500 AND 10500 THEN duration_seconds END),
        'best_half_marathon_s', MIN(CASE WHEN distance_m BETWEEN 20043 AND 22153 THEN duration_seconds END),
        'best_marathon_s', MIN(CASE WHEN distance_m BETWEEN 40085 AND 44305 THEN duration_seconds END),
        'total_distance_year_m', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN distance_m END), 0),
        'activity_count_year', COALESCE(SUM(CASE WHEN start_time >= v_year_start THEN 1 ELSE 0 END)::int, 0)
      ) AS cardio_obj
    FROM public.health_activities
    WHERE user_id = target_user_id
      AND activity_type = 'running'
    HAVING COUNT(*) > 0
  ) sub;

  -- Round 2 (DBF-04): lift numbers and activity results follow the owner's switches.
  -- Round 5 (DBF5-04) adds best_volume_reps to the lift numbers.
  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, target_user_id);
  IF NOT v_vis.lifts THEN
    v_exercises := private.saker_null_keys_in_map(v_exercises, ARRAY['best_weight_kg', 'best_volume_kg', 'best_volume_weight_kg', 'best_volume_reps', 'total_volume_kg']);
  END IF;
  IF NOT v_vis.activity THEN
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['best_distance_m', 'best_duration_s', 'total_distance_m', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s', 'total_distance_year_m']);
  END IF;
  -- Round 4 (DBF4-01): run and cardio bests follow share_run_performances; totals and
  -- counts (training history) follow share_training_history.
  IF NOT v_vis.run_performances THEN
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['best_distance_m', 'best_duration_s', 'best_1mi_s', 'best_5k_s', 'best_10k_s', 'best_half_marathon_s', 'best_marathon_s']);
  END IF;
  IF NOT v_vis.training_history THEN
    v_exercises := private.saker_null_keys_in_map(v_exercises, ARRAY['total_volume_kg', 'set_count']);
    v_cardio := private.saker_null_keys_in_map(v_cardio, ARRAY['total_distance_m', 'activity_count', 'total_distance_year_m', 'activity_count_year']);
  END IF;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_profile_stats(target_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '{}'::jsonb;
  _val    RECORD;
  _can_workouts  BOOLEAN;
  _can_nutrition  BOOLEAN;
  _can_sleep      BOOLEAN;
  _can_routines   BOOLEAN;
  _member_since   TIMESTAMPTZ;
  _year_start     DATE := date_trunc('year', current_date)::date;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  IF NOT _can_see_user(_caller, target_user_id) THEN
    RETURN NULL;
  END IF;

  _can_workouts  := _can_see_section(_caller, target_user_id, 'show_workouts');
  _can_nutrition := _can_see_section(_caller, target_user_id, 'show_nutrition');
  _can_sleep     := _can_see_section(_caller, target_user_id, 'show_sleep');
  _can_routines  := _can_see_section(_caller, target_user_id, 'show_routines');

  -- Member since (always visible)
  SELECT created_at INTO _member_since
  FROM user_profiles WHERE id = target_user_id;

  _result := jsonb_build_object('member_since', _member_since);

  -- Workout stats — all-time + this year
  IF _can_workouts THEN
    _result := _result || jsonb_build_object(
      'workout_count_30d', (
        SELECT count(*) FROM workouts
        WHERE user_id = target_user_id
          AND created_at >= now() - interval '30 days'
      ),
      'total_workouts', (
        SELECT count(*) FROM workouts WHERE user_id = target_user_id
      ),
      'total_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
      ),
      'total_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
      ),
      -- Year-scoped workout stats
      'year_workouts', (
        SELECT count(*) FROM workouts
        WHERE user_id = target_user_id
          AND created_at >= _year_start
      ),
      'year_volume_kg', (
        SELECT COALESCE(SUM(es.weight_kg * es.reps), 0)
        FROM exercise_sets es
        JOIN workout_exercises we ON we.id = es.workout_exercise_id
        JOIN workouts w ON w.id = we.workout_id
        WHERE w.user_id = target_user_id
          AND es.is_completed = true
          AND w.created_at >= _year_start
      ),
      'year_distance_m', (
        SELECT COALESCE(SUM(distance_m), 0)
        FROM health_activities
        WHERE user_id = target_user_id
          AND start_time >= _year_start
      )
    );
  END IF;

  -- Round 2 (DBF-04): volume (lift numbers) and distance (activity) follow the
  -- owner's privacy switches; the keys stay with null values.
  IF _can_workouts THEN
    SELECT CASE WHEN v.lifts THEN _result
                ELSE _result || jsonb_build_object('total_volume_kg', NULL, 'year_volume_kg', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
    SELECT CASE WHEN v.activity THEN _result
                ELSE _result || jsonb_build_object('total_distance_m', NULL, 'year_distance_m', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
    -- Round 4 (DBF4-01): counts and totals are training history (share_training_history).
    SELECT CASE WHEN v.training_history THEN _result
                ELSE _result || jsonb_build_object(
                  'workout_count_30d', NULL, 'total_workouts', NULL, 'total_volume_kg', NULL,
                  'total_distance_m', NULL, 'year_workouts', NULL, 'year_volume_kg', NULL,
                  'year_distance_m', NULL) END
      INTO _result
      FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v;
  END IF;

  -- Nutrition stats
  IF _can_nutrition THEN
    _result := _result || jsonb_build_object(
      'avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= now() - interval '30 days'
          GROUP BY logged_at::date
        ) sub
      ),
      'year_avg_calories', (
        SELECT ROUND(AVG(daily_cal)::numeric, 0)
        FROM (
          SELECT SUM(calories) AS daily_cal
          FROM food_logs
          WHERE user_id = target_user_id
            AND logged_at >= _year_start
          GROUP BY logged_at::date
        ) sub
      )
    );
  END IF;

  -- Sleep stats
  IF _can_sleep THEN
    _result := _result || jsonb_build_object(
      'avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= (current_date - 30)
          AND sleep_seconds > 0
      ),
      'year_avg_sleep_seconds', (
        SELECT ROUND(AVG(sleep_seconds)::numeric, 0)
        FROM health_daily_summaries
        WHERE user_id = target_user_id
          AND summary_date >= _year_start
          AND sleep_seconds > 0
      )
    );
  END IF;

  -- Shared routine count
  IF _can_routines THEN
    _result := _result || jsonb_build_object(
      'shared_routine_count', (
        SELECT count(*)
        FROM routines
        WHERE user_id = target_user_id
          AND is_shared = true
      )
    );
  END IF;

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_user_shared_routines(target_user_id uuid, lim integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _result JSONB := '[]'::jsonb;
  _r     RECORD;
  _re    RECORD;
  _rs    RECORD;
  _routine_json  JSONB;
  _exercises     JSONB;
  _sets          JSONB;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Check section visibility
  IF NOT _can_see_section(_caller, target_user_id, 'show_routines') THEN
    RETURN '[]'::jsonb;
  END IF;

  FOR _r IN
    SELECT id, name, folder, sort_order, created_at, updated_at
    FROM routines
    WHERE user_id = target_user_id
      AND is_shared = true
    ORDER BY sort_order
    LIMIT GREATEST(1, LEAST(lim, 50))
  LOOP
    _exercises := '[]'::jsonb;

    FOR _re IN
      SELECT id, exercise_name, exercise_id, user_exercise_id,
             order_index, rest_timer_seconds, warmup_rest_timer_seconds,
             target_sets, target_reps, notes
      FROM routine_exercises
      WHERE routine_id = _r.id
      ORDER BY order_index
    LOOP
      _sets := '[]'::jsonb;

      FOR _rs IN
        SELECT set_number, target_reps, target_weight_kg, target_rpe, set_type
        FROM routine_sets
        WHERE routine_exercise_id = _re.id
        ORDER BY set_number
      LOOP
        _sets := _sets || jsonb_build_object(
          'set_number', _rs.set_number,
          'target_reps', _rs.target_reps,
          'target_weight_kg', CASE WHEN (SELECT v.lifts FROM private.saker_post_viewer_visibility(_caller, target_user_id) AS v)
                                   THEN _rs.target_weight_kg END,
          'target_rpe', _rs.target_rpe,
          'set_type', _rs.set_type
        );
      END LOOP;

      _exercises := _exercises || jsonb_build_object(
        'id', _re.id,
        'exercise_name', _re.exercise_name,
        'exercise_id', _re.exercise_id,
        'user_exercise_id', _re.user_exercise_id,
        'order_index', _re.order_index,
        'rest_timer_seconds', _re.rest_timer_seconds,
        'warmup_rest_timer_seconds', _re.warmup_rest_timer_seconds,
        'target_sets', _re.target_sets,
        'target_reps', _re.target_reps,
        'notes', _re.notes,
        'sets', _sets
      );
    END LOOP;

    _routine_json := jsonb_build_object(
      'id', _r.id,
      'user_id', target_user_id,
      'name', _r.name,
      'folder', _r.folder,
      'sort_order', _r.sort_order,
      'is_shared', true,
      'created_at', _r.created_at,
      'updated_at', _r.updated_at,
      'exercises', _exercises
    );

    _result := _result || _routine_json;
  END LOOP;

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_exercise_leaderboard(p_exercise_id uuid DEFAULT NULL::uuid, p_user_exercise_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'authentication required';
  END IF;

  WITH visible_users AS (
    SELECT v_caller AS user_id

    UNION

    SELECT follow.following_id AS user_id
    FROM public.user_follows AS follow
    WHERE follow.follower_id = v_caller
      AND follow.status = 'accepted'
      AND NOT public._is_user_socially_suspended(follow.following_id)
      AND public._can_see_section(
        v_caller,
        follow.following_id,
        'show_workouts'
      )
      -- Round 2 (DBF-04): only athletes who share lift numbers with the caller.
      AND (SELECT v.lifts
             FROM private.saker_post_viewer_visibility(v_caller, follow.following_id) AS v)
  ),
  user_bests AS (
    SELECT
      workout.user_id,
      pg_catalog.max(exercise_set.weight_kg) AS best_weight_kg
    FROM public.exercise_sets AS exercise_set
    JOIN public.workout_exercises AS workout_exercise
      ON workout_exercise.id = exercise_set.workout_exercise_id
    JOIN public.workouts AS workout
      ON workout.id = workout_exercise.workout_id
    WHERE exercise_set.is_completed = true
      AND exercise_set.weight_kg > 0
      AND workout.user_id IN (
        SELECT visible.user_id
        FROM visible_users AS visible
      )
      AND (
        (
          p_exercise_id IS NOT NULL
          AND workout_exercise.exercise_id = p_exercise_id
        )
        OR (
          p_user_exercise_id IS NOT NULL
          AND workout_exercise.user_exercise_id = p_user_exercise_id
        )
      )
    GROUP BY workout.user_id
  ),
  ranked_bests AS (
    SELECT
      best.user_id,
      best.best_weight_kg,
      pg_catalog.row_number() OVER (
        ORDER BY best.best_weight_kg DESC, best.user_id
      ) AS rank
    FROM user_bests AS best
  )
  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'user_id', ranked.user_id,
      'display_name', COALESCE(profile.display_name, 'User'),
      'avatar_url', profile.avatar_url,
      'best_weight_kg', ranked.best_weight_kg,
      'rank', ranked.rank
    )
    ORDER BY ranked.best_weight_kg DESC, ranked.user_id
  )
  INTO v_result
  FROM ranked_bests AS ranked
  LEFT JOIN public.user_profiles AS profile
    ON profile.id = ranked.user_id;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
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

-- DBF-05 / F3-01: race verification sanity checks and the XP clamp.

CREATE OR REPLACE FUNCTION private.passport_activity_match(p_user_id uuid, p_participation_id uuid, p_event_instance_id uuid, p_linked_activity_id bigint, p_metrics_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_activity record;
  v_event record;
  v_reference numeric;
  v_event_tz text;
  v_activity_day date;
  v_evidence text;
BEGIN
  IF p_user_id IS NULL OR p_linked_activity_id IS NULL
     OR p_event_instance_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_linked_activity');
  END IF;

  SELECT h.id, h.user_id, h.start_time, h.duration_seconds, h.distance_m,
         h.source, h.manual_overrides, h.recording_method, h.summary,
         h.activity_type, h.name
    INTO v_activity
    FROM public.health_activities AS h
   WHERE h.id = p_linked_activity_id;

  IF NOT FOUND OR v_activity.user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_not_owned');
  END IF;

  v_evidence := CASE
    WHEN coalesce(v_activity.manual_overrides, '{}'::jsonb) <> '{}'::jsonb
      THEN 'edited'
    WHEN pg_catalog.lower(coalesce(v_activity.source, 'manual'))
      IN ('manual', 'user') THEN 'manual'
    WHEN private.health_activity_recording_method(
      v_activity.recording_method, v_activity.summary) = 'manual' THEN 'manual'
    ELSE 'device'
  END;
  IF v_evidence <> 'device' THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'evidence_' || v_evidence);
  END IF;

  -- Round 2: the activity itself must be physically plausible (start time between
  -- 2000 and now, positive duration and distance, pace/speed within human range).
  IF coalesce(v_activity.distance_m, 0) <= 0
     OR NOT private.saker_activity_is_plausible(
       coalesce(v_activity.activity_type, v_activity.name),
       v_activity.start_time, v_activity.duration_seconds::numeric,
       v_activity.distance_m::numeric) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'implausible_activity');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.activity_performance_exclusions AS x
     WHERE x.user_id = p_user_id
       AND x.source_type = 'health_activity'
       AND x.source_id = p_linked_activity_id::text
       AND x.restored_at IS NULL
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_excluded');
  END IF;

  SELECT ei.date, ei.timezone_name, ei.canonical_distance_meters
    INTO v_event
    FROM public.event_instances AS ei
   WHERE ei.id = p_event_instance_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'event_missing');
  END IF;

  v_event_tz := private.timezone_or_utc(v_event.timezone_name);
  v_activity_day := (v_activity.start_time AT TIME ZONE v_event_tz)::date;
  -- One day either side absorbs time zone uncertainty and late-night starts.
  IF v_activity_day NOT BETWEEN v_event.date - 1 AND v_event.date + 1 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'date_outside_window');
  END IF;

  IF coalesce(v_activity.duration_seconds, 0) <= 0 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'missing_duration');
  END IF;

  -- The reference distance comes from the event row. A client-entered result
  -- distance is used only when the event has none, and it is bounded to the
  -- plausible race range.
  v_reference := nullif(v_event.canonical_distance_meters, 0);
  IF v_reference IS NULL
     AND jsonb_typeof(p_metrics_payload -> 'distanceMeters') = 'number' THEN
    v_reference := (p_metrics_payload ->> 'distanceMeters')::numeric;
  END IF;
  IF v_reference IS NULL OR v_reference < 400 OR v_reference > 400000 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_reference_distance');
  END IF;

  -- Round 2: the activity distance must be within 15% of the race distance.
  IF coalesce(v_activity.distance_m, 0) < v_reference * 0.85
     OR coalesce(v_activity.distance_m, 0) > v_reference * 1.15 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'distance_outside_tolerance');
  END IF;

  -- One activity can back only one live verified entry (first saved wins).
  IF EXISTS (
    SELECT 1
      FROM public.user_event_participations AS other
     WHERE other.user_id = p_user_id
       AND other.linked_activity_id = p_linked_activity_id
       AND other.deleted_at IS NULL
       AND other.verification_status = 'verified'
       AND other.id IS DISTINCT FROM p_participation_id
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_already_used');
  END IF;

  RETURN jsonb_build_object(
    'matched', true,
    'reason', 'activity_matched',
    'activity_day', v_activity_day,
    'reference_distance_m', v_reference,
    'activity_distance_m', v_activity.distance_m
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.progression_effort_rows(p_user_id uuid, p_config jsonb, p_timezone text)
 RETURNS TABLE(source_kind text, source_ref text, track text, xp integer, ranked boolean, evidence_class text, occurred_at timestamp with time zone, local_day date, details jsonb, flag text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
WITH cfg AS (
  SELECT
    (p_config #>> '{effort,run_xp_per_km}')::numeric AS run_rate,
    (p_config #>> '{effort,ride_xp_per_km}')::numeric AS ride_rate,
    (p_config #>> '{effort,swim_xp_per_km}')::numeric AS swim_rate,
    (p_config #>> '{effort,walk_xp_per_km}')::numeric AS walk_rate,
    (p_config #>> '{effort,walk_min_seconds}')::numeric AS walk_min,
    (p_config #>> '{effort,walk_no_distance_xp_per_min}')::numeric AS walk_nodist_rate,
    (p_config #>> '{effort,cardio_xp_per_min}')::numeric AS cardio_rate,
    (p_config #>> '{effort,cardio_cap_seconds}')::numeric AS cardio_cap,
    (p_config #>> '{effort,strength_xp_per_set}')::numeric AS set_rate,
    (p_config #>> '{effort,strength_set_cap}')::numeric AS set_cap,
    (p_config #>> '{effort,strength_seconds_per_set}')::numeric AS sec_per_set,
    (p_config #>> '{effort,hr_bonus_max}')::numeric AS hr_bonus_max,
    (p_config ->> 'manual_daily_cap_xp')::integer AS manual_cap,
    (p_config ->> 'daily_effort_cap_xp')::integer AS daily_cap,
    (p_config ->> 'overlap_min_fraction')::numeric AS overlap_frac,
    (p_config #>> '{ranked,max_ingest_delay_hours}')::numeric AS ranked_hours,
    p_config #> '{ranked,evidence}' AS ranked_evidence,
    p_config -> 'evidence_multiplier' AS multipliers,
    p_config -> 'plausibility' AS bands,
    (p_config #>> '{legacy_workout,cutover_at}')::timestamptz AS legacy_cutover,
    coalesce((p_config #>> '{legacy_workout,multiplier}')::numeric, 0) AS legacy_multiplier,
    pg_catalog.lower(coalesce(p_config #>> '{legacy_workout,source}', 'manual')) AS legacy_source
),
src AS (
  SELECT
    c.source_type,
    c.source_id,
    c.occurred_at,
    c.modality,
    greatest(coalesce(c.duration_seconds, 0), 0)::numeric AS dur,
    greatest(coalesce(c.distance_meters, 0), 0)::numeric AS dist,
    c.avg_hr::numeric AS avg_hr,
    coalesce(c.completed_sets, 0) AS completed_sets,
    -- Round 2 (F3-01): an implausible device activity earns XP as a manual one.
    CASE
      WHEN c.source_type = 'health_activity'
       AND c.evidence_class = 'device'
       AND NOT coalesce(private.saker_activity_is_plausible(
             coalesce(h.activity_type, h.name, c.modality), c.occurred_at,
             c.duration_seconds::numeric, c.distance_meters::numeric), false)
        THEN 'manual'
      ELSE c.evidence_class
    END AS evidence_class,
    c.source_rank,
    pg_catalog.lower(coalesce(h.activity_type, h.name, ws.session_type_key, c.modality, '')) AS kind_text,
    h.hr_zone_data,
    seen.first_seen_at,
    working.working_sets,
    -- Legacy in-app log: snapshotted at the cutover, still carrying the
    -- legacy default source and a creation time before the cutover.
    (c.source_type = 'logged_workout'
     AND c.evidence_class = 'manual'
     AND lw.workout_id IS NOT NULL
     AND w.created_at < cfg.legacy_cutover
     AND pg_catalog.lower(pg_catalog.btrim(coalesce(w.external_source, 'manual'))) = cfg.legacy_source
    ) IS TRUE AS legacy_log
  FROM private.performance_activity_canonical AS c
  CROSS JOIN cfg
  LEFT JOIN public.workouts AS w
    ON w.id = CASE WHEN c.source_type = 'logged_workout'
                    AND c.source_id ~ '^[0-9]{1,18}$'
                   THEN c.source_id::bigint END
   AND w.user_id = c.user_id
  LEFT JOIN private.progression_legacy_workouts AS lw
    ON lw.workout_id = w.id AND lw.user_id = w.user_id
  LEFT JOIN public.health_activities AS h
    ON h.id = CASE WHEN c.source_type = 'health_activity'
                    AND c.source_id ~ '^[0-9]{1,18}$'
                   THEN c.source_id::bigint END
  LEFT JOIN public.workout_sessions AS ws
    ON ws.id = CASE WHEN c.source_type = 'saker_workout'
                     AND c.source_id ~ '^[0-9]{1,18}$'
                    THEN c.source_id::bigint END
  LEFT JOIN private.progression_source_seen AS seen
    ON seen.user_id = c.user_id
   AND seen.source_type = c.source_type
   AND seen.source_id = c.source_id
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (
             WHERE es.is_completed
               AND pg_catalog.upper(pg_catalog.btrim(coalesce(es.set_type, ''))) <> 'W'
               AND pg_catalog.lower(pg_catalog.btrim(coalesce(es.set_type, '')))
                   NOT IN ('warmup', 'warm-up')
           )::integer AS working_sets
      FROM public.workout_exercises AS we
      JOIN public.exercise_sets AS es ON es.workout_exercise_id = we.id
     WHERE we.workout_id = CASE WHEN c.source_type = 'logged_workout'
                                  AND c.source_id ~ '^[0-9]{1,18}$'
                                 THEN c.source_id::bigint END
  ) AS working ON c.source_type = 'logged_workout'
  WHERE c.user_id = p_user_id
),
classified AS (
  SELECT s.*,
    CASE
      WHEN s.modality = 'run' OR s.kind_text LIKE '%run%' THEN 'run'
      WHEN s.modality = 'bike' OR s.kind_text ~ '(bik|cycl|ride|spin)' THEN 'ride'
      WHEN s.kind_text LIKE '%swim%' THEN 'swim'
      WHEN s.modality = 'walk' OR s.kind_text ~ '(walk|hik)' THEN 'walk'
      WHEN s.modality = 'strength' OR s.kind_text ~ '(strength|weight)' THEN 'strength'
      ELSE 'cardio'
    END AS sport,
    CASE WHEN s.source_type = 'health_activity' THEN s.occurred_at
         ELSE s.occurred_at - make_interval(secs => s.dur::double precision)
    END AS started_at,
    CASE WHEN s.source_type = 'logged_workout'
         THEN coalesce(s.working_sets, s.completed_sets)
         ELSE s.completed_sets END AS sets
  FROM src AS s
),
checked AS (
  SELECT k.*,
    CASE k.sport WHEN 'run' THEN 'run' WHEN 'ride' THEN 'ride'
                 WHEN 'strength' THEN 'strength' ELSE 'move' END AS track_key,
    CASE
      WHEN k.occurred_at > now() + make_interval(secs => (cfg.bands ->> 'max_future_seconds')::double precision)
        THEN 'future_activity'
      WHEN k.dur > (cfg.bands ->> 'max_duration_seconds')::numeric
        THEN 'duration_out_of_band'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0 AND k.dur <= 0
        THEN 'missing_duration'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0
           AND k.dist > (cfg.bands -> k.sport ->> 'max_distance_m')::numeric
        THEN 'distance_out_of_band'
      WHEN k.sport IN ('run', 'ride', 'walk', 'swim') AND k.dist > 0
           AND k.dist / k.dur > (cfg.bands -> k.sport ->> 'max_speed_mps')::numeric
        THEN 'speed_out_of_band'
      ELSE NULL
    END AS flag,
    CASE
      WHEN k.sport = 'strength' AND k.sets > 0
        THEN least(k.sets::numeric, cfg.set_cap, floor(k.dur / cfg.sec_per_set))
      ELSE NULL
    END AS sets_counted,
    (k.avg_hr IS NULL OR k.avg_hr BETWEEN (cfg.bands #>> '{hr,min_bpm}')::numeric
                                      AND (cfg.bands #>> '{hr,max_bpm}')::numeric) AS hr_ok
  FROM classified AS k CROSS JOIN cfg
),
based AS (
  SELECT c.*,
    CASE
      WHEN c.flag IS NOT NULL THEN 0::numeric
      WHEN c.sport = 'run' AND c.dist > 0 THEN c.dist / 1000 * cfg.run_rate
      WHEN c.sport = 'ride' AND c.dist > 0 THEN c.dist / 1000 * cfg.ride_rate
      WHEN c.sport = 'swim' AND c.dist > 0 THEN c.dist / 1000 * cfg.swim_rate
      WHEN c.sport = 'walk' THEN
        CASE WHEN c.dur < cfg.walk_min THEN 0::numeric
             WHEN c.dist > 0 THEN c.dist / 1000 * cfg.walk_rate
             ELSE least(c.dur, cfg.cardio_cap) / 60 * cfg.walk_nodist_rate END
      WHEN c.sport = 'strength' AND c.sets_counted IS NOT NULL
        THEN c.sets_counted * cfg.set_rate
      -- A Saker-logged workout earns by completed working sets only.
      WHEN c.source_type = 'logged_workout' THEN 0::numeric
      ELSE least(c.dur, cfg.cardio_cap) / 60 * cfg.cardio_rate
    END AS base_xp,
    CASE WHEN c.legacy_log THEN cfg.legacy_multiplier
         ELSE coalesce((cfg.multipliers ->> c.evidence_class)::numeric, 0)
    END AS multiplier,
    CASE
      WHEN c.hr_ok AND cfg.ranked_evidence ? c.evidence_class
           AND jsonb_typeof(c.hr_zone_data -> 'zone_seconds') = 'array'
      THEN (
        SELECT CASE WHEN sum(z.v) > 0
                    THEN cfg.hr_bonus_max * sum(z.v) FILTER (WHERE z.i >= 3) / sum(z.v)
                    ELSE 0 END
          FROM (
            SELECT ordinality AS i,
                   greatest(CASE WHEN jsonb_typeof(e) = 'number' THEN e::text::numeric ELSE 0 END, 0) AS v
              FROM jsonb_array_elements(c.hr_zone_data -> 'zone_seconds') WITH ORDINALITY AS t(e, ordinality)
             WHERE ordinality <= 5
          ) AS z)
      ELSE 0::numeric
    END AS hr_bonus,
    cfg.overlap_frac, cfg.manual_cap, cfg.daily_cap, cfg.ranked_hours, cfg.ranked_evidence
  FROM checked AS c CROSS JOIN cfg
),
scored AS (
  SELECT b.*,
    round(b.base_xp * (1 + b.hr_bonus) * b.multiplier)::integer AS xp_pre,
    b.started_at + make_interval(secs => b.dur::double precision) AS ended_at,
    (b.occurred_at AT TIME ZONE p_timezone)::date AS day_local
  FROM based AS b
),
overlapped AS (
  SELECT a.source_type, a.source_id,
         min(b.source_type || ':' || b.source_id) AS overlapped_by
    FROM scored AS a
    JOIN scored AS b
      ON (b.source_type, b.source_id) <> (a.source_type, a.source_id)
     AND a.dur > 0 AND b.dur > 0 AND a.xp_pre > 0 AND b.xp_pre > 0
     AND b.started_at < a.ended_at AND a.started_at < b.ended_at
     AND extract(epoch FROM least(a.ended_at, b.ended_at) - greatest(a.started_at, b.started_at))
         >= a.overlap_frac * least(a.dur, b.dur)
     AND (b.xp_pre, b.source_rank, b.source_type, b.source_id)
         > (a.xp_pre, a.source_rank, a.source_type, a.source_id)
   GROUP BY a.source_type, a.source_id
),
after_overlap AS (
  SELECT s.*, o.overlapped_by,
         CASE WHEN o.overlapped_by IS NULL THEN s.xp_pre ELSE 0 END AS xp_o
    FROM scored AS s
    LEFT JOIN overlapped AS o
      ON o.source_type = s.source_type AND o.source_id = s.source_id
),
manual_capped AS (
  -- Legacy in-app logs are manual evidence but neither use nor count toward
  -- the manual daily cap.
  SELECT a.*,
    CASE WHEN a.evidence_class = 'manual' AND NOT a.legacy_log THEN
      greatest(0, least(a.xp_o, a.manual_cap - coalesce(sum(CASE WHEN a.evidence_class = 'manual' AND NOT a.legacy_log THEN a.xp_o ELSE 0 END)
        OVER (PARTITION BY a.day_local ORDER BY a.occurred_at, a.source_type, a.source_id
              ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))
    ELSE a.xp_o END AS xp_m
  FROM after_overlap AS a
),
day_capped AS (
  SELECT m.*,
    greatest(0, least(m.xp_m, m.daily_cap - coalesce(sum(m.xp_m)
      OVER (PARTITION BY m.day_local ORDER BY m.occurred_at, m.source_type, m.source_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))::integer AS xp_final
  FROM manual_capped AS m
)
SELECT
  'activity'::text,
  d.source_type || ':' || d.source_id,
  d.track_key,
  d.xp_final,
  (d.xp_final > 0
   AND NOT d.legacy_log
   AND d.ranked_evidence ? d.evidence_class
   AND d.first_seen_at IS NOT NULL
   AND d.first_seen_at <= d.ended_at + make_interval(hours => d.ranked_hours::integer)),
  d.evidence_class,
  d.occurred_at,
  d.day_local,
  jsonb_strip_nulls(jsonb_build_object(
    'title', CASE d.sport WHEN 'run' THEN 'Run' WHEN 'ride' THEN 'Ride'
                          WHEN 'swim' THEN 'Swim' WHEN 'walk' THEN 'Walk'
                          WHEN 'strength' THEN 'Strength' ELSE 'Cardio' END,
    'sport', d.sport,
    'source_type', d.source_type,
    'source_id', d.source_id,
    'distance_m', CASE WHEN d.dist > 0 THEN round(d.dist, 1) END,
    'duration_s', d.dur::integer,
    'sets_counted', d.sets_counted::integer,
    'base_xp', round(d.base_xp, 2),
    'hr_bonus', CASE WHEN d.hr_bonus > 0 THEN round(d.hr_bonus, 3) END,
    'multiplier', d.multiplier,
    'legacy_log', CASE WHEN d.legacy_log THEN true END,
    'flag', d.flag,
    'overlapped_by', d.overlapped_by,
    'zero_reason', CASE
      WHEN d.xp_final > 0 THEN NULL
      WHEN d.flag IS NOT NULL THEN 'implausible'
      WHEN d.overlapped_by IS NOT NULL THEN 'overlap'
      WHEN d.xp_pre <= 0 THEN 'below_minimum'
      WHEN d.xp_m <= 0 AND d.evidence_class = 'manual' AND NOT d.legacy_log THEN 'manual_daily_cap'
      ELSE 'daily_cap' END,
    'capped_by', CASE
      WHEN d.xp_final > 0 AND d.xp_final < d.xp_m THEN 'daily_cap'
      WHEN d.xp_final > 0 AND d.xp_m < d.xp_o THEN 'manual_daily_cap' END,
    'input_hash', pg_catalog.md5(concat_ws('|', d.source_type, d.source_id, d.occurred_at,
                  d.dur, d.dist, d.sets, d.evidence_class, d.avg_hr, d.sport,
                  d.hr_zone_data::text, CASE WHEN d.legacy_log THEN 'legacy' END))
  )),
  d.flag
FROM day_capped AS d;
$function$;

CREATE OR REPLACE FUNCTION public.user_event_participation_prepare()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _resolved_metrics_type TEXT;
  _instance_sport_key TEXT;
  _pin_count INT;
  _tagged_workout_id INT;
  _tagged_activity_id BIGINT;
  _match jsonb;
BEGIN
  NEW.metrics_payload := COALESCE(NEW.metrics_payload, '{}'::JSONB);
  NEW.metadata_payload := COALESCE(NEW.metadata_payload, '{}'::JSONB);
  NEW.tagged_workout_ids := COALESCE(NEW.tagged_workout_ids, '{}'::INT[]);
  NEW.tagged_activity_ids := COALESCE(NEW.tagged_activity_ids, '{}'::BIGINT[]);

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  -- Soft delete (live -> deleted). The entry is leaving the passport: keep
  -- its identity and stored verification exactly as they were and do not
  -- re-check event access, metrics or the pin limit, so a delete cannot fail
  -- because the event was unpublished or the rules changed since it was
  -- logged. Restoring (deleted -> live) is a normal UPDATE and is validated.
  IF TG_OP = 'UPDATE'
     AND OLD.deleted_at IS NULL
     AND NEW.deleted_at IS NOT NULL THEN
    NEW.user_id := OLD.user_id;
    NEW.event_instance_id := OLD.event_instance_id;
    NEW.sport_key := OLD.sport_key;
    NEW.metrics_type := OLD.metrics_type;
    NEW.verification_status := OLD.verification_status;
    NEW.verified_at := OLD.verified_at;
    NEW.proof_source := OLD.proof_source;
    NEW.proof_ref := OLD.proof_ref;
    RETURN NEW;
  END IF;

  IF (auth.jwt() ->> 'role') = 'authenticated' THEN
    NEW.user_id := auth.uid();
  END IF;

  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF NOT public._can_use_event_instance(NEW.user_id, NEW.event_instance_id) THEN
    RAISE EXCEPTION 'Event instance not found or not accessible';
  END IF;

  SELECT ei.sport_key
    INTO _instance_sport_key
    FROM public.event_instances AS ei
   WHERE ei.id = NEW.event_instance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event instance not found';
  END IF;

  NEW.sport_key := _instance_sport_key;

  SELECT st.metrics_type
    INTO _resolved_metrics_type
    FROM public.sport_types AS st
   WHERE st.key = NEW.sport_key;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown sport_key: %', NEW.sport_key;
  END IF;

  NEW.metrics_type := _resolved_metrics_type;

  IF jsonb_typeof(NEW.metrics_payload) <> 'object' THEN
    RAISE EXCEPTION 'metrics_payload must be a JSON object';
  END IF;

  IF jsonb_typeof(NEW.metadata_payload) <> 'object' THEN
    RAISE EXCEPTION 'metadata_payload must be a JSON object';
  END IF;

  PERFORM public._assert_owned_workout(NEW.linked_workout_id, NEW.user_id);
  PERFORM public._assert_owned_activity(NEW.linked_activity_id, NEW.user_id);

  FOREACH _tagged_workout_id IN ARRAY NEW.tagged_workout_ids LOOP
    PERFORM public._assert_owned_workout(_tagged_workout_id, NEW.user_id);
  END LOOP;

  FOREACH _tagged_activity_id IN ARRAY NEW.tagged_activity_ids LOOP
    PERFORM public._assert_owned_activity(_tagged_activity_id, NEW.user_id);
  END LOOP;

  CASE NEW.metrics_type
    WHEN 'endurance' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'endurance metrics require numeric timeSeconds and distanceMeters';
      END IF;

    WHEN 'multisport' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'segments') <> 'array' THEN
        RAISE EXCEPTION
          'multisport metrics require numeric totalTimeSeconds and array segments';
      END IF;

    WHEN 'obstacle_race' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number' THEN
        RAISE EXCEPTION 'obstacle_race metrics require numeric timeSeconds';
      END IF;
      IF NEW.metrics_payload ? 'distanceMeters'
         AND jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'obstacle_race distanceMeters must be numeric when provided';
      END IF;

    WHEN 'hyrox' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'roxzoneTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'division') <> 'string' THEN
        RAISE EXCEPTION
          'hyrox metrics require totalTimeSeconds, roxzoneTimeSeconds, and division';
      END IF;

    WHEN 'powerlifting' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'squatKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'benchKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'deadliftKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'totalKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'federation') <> 'string' THEN
        RAISE EXCEPTION
          'powerlifting metrics require squatKg, benchKg, deadliftKg, totalKg, and federation';
      END IF;

    WHEN 'generic' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'primaryLabel') <> 'string'
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryUnit') <> 'string'
         OR NOT (NEW.metrics_payload ? 'primaryValue')
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryValue') = 'null' THEN
        RAISE EXCEPTION
          'generic metrics require primaryLabel, primaryUnit, and primaryValue';
      END IF;
  END CASE;

  -- Verification is decided here, never by the client. metadata_payload.
  -- distance_source is kept as the client's own label but no longer matters.
  IF TG_OP = 'UPDATE' AND OLD.verification_status = 'rejected'
     AND (auth.jwt() ->> 'role') IS NOT DISTINCT FROM 'authenticated' THEN
    -- Round 2: the owner cannot undo a race rejection by editing the entry.
    NEW.verification_status := 'rejected';
    NEW.verified_at := OLD.verified_at;
    NEW.proof_source := OLD.proof_source;
    NEW.proof_ref := OLD.proof_ref;
  ELSIF NEW.verification_status = 'rejected' THEN
    NULL; -- a rejection stands (baseline behaviour)
  ELSIF (auth.jwt() ->> 'role') IS NOT DISTINCT FROM 'authenticated'
        AND private.saker_passport_was_rejected(NEW.user_id, NEW.event_instance_id,
                                                NEW.linked_activity_id) THEN
    -- Round 3 (D3-05): an entry rejected in review stays rejected when the owner deletes it
    -- and logs it again (same instance, same activity, or same official event and date).
    NEW.verification_status := 'rejected';
    NEW.verified_at := NULL;
    NEW.proof_source := NULL;
    NEW.proof_ref := NULL;
  ELSIF NEW.deleted_at IS NULL AND NEW.linked_activity_id IS NOT NULL THEN
    _match := private.passport_activity_match(
      NEW.user_id, NEW.id, NEW.event_instance_id,
      NEW.linked_activity_id, NEW.metrics_payload
    );
    IF coalesce((_match ->> 'matched')::boolean, false) THEN
      NEW.verification_status := 'verified';
      NEW.proof_source := 'activity_match';
      NEW.proof_ref := NEW.linked_activity_id::text;
      NEW.verified_at := CASE
        WHEN TG_OP = 'UPDATE' AND OLD.verification_status = 'verified'
          THEN coalesce(OLD.verified_at, pg_catalog.now())
        ELSE pg_catalog.now()
      END;
    ELSE
      NEW.verification_status := 'claimed';
      NEW.verified_at := NULL;
    END IF;
  ELSE
    NEW.verification_status := 'claimed';
    NEW.verified_at := NULL;
  END IF;

  IF NEW.is_pinned_highlight THEN
    -- The invoker definition ran this count under the caller's RLS, which
    -- hides soft-deleted rows from an authenticated caller (uep_select). As
    -- SECURITY DEFINER it must exclude them explicitly for that caller;
    -- privileged callers (service role, definer functions) bypassed RLS and
    -- keep counting them.
    SELECT count(*)
      INTO _pin_count
      FROM public.user_event_participations AS uep
     WHERE uep.user_id = NEW.user_id
       AND uep.is_pinned_highlight = true
       AND uep.id IS DISTINCT FROM NEW.id
       AND (uep.deleted_at IS NULL
            OR (auth.jwt() ->> 'role') IS DISTINCT FROM 'authenticated');

    IF _pin_count >= 3 THEN
      RAISE EXCEPTION 'Cannot pin more than 3 highlights';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- A2-01: owner-checked write paths for skip, un-skip and delete of a planned workout.
-- planned_workouts has no client write policy; release builds (legacy planner mode)
-- call these instead of writing the table. The table's triggers (identity, prepare,
-- capture, write barrier, performance/progression queues) run as for any write.
CREATE OR REPLACE FUNCTION public.set_planned_workout_skipped(
  p_planned_workout_id bigint, p_skipped boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF NOT private.saker_write_authorized(v_caller)
     OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  IF p_planned_workout_id IS NULL OR p_skipped IS NULL THEN
    RAISE EXCEPTION 'Planned workout and skip state are required.' USING ERRCODE = '22023';
  END IF;

  IF p_skipped THEN
    UPDATE public.planned_workouts AS pw
       SET is_skipped = true,
           is_completed = false,
           completed_workout_id = NULL,
           completed_health_activity_id = NULL
     WHERE pw.id = p_planned_workout_id
       AND pw.user_id = v_caller;
  ELSE
    UPDATE public.planned_workouts AS pw
       SET is_skipped = false
     WHERE pw.id = p_planned_workout_id
       AND pw.user_id = v_caller;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Planned workout not found.' USING ERRCODE = 'P0002';
  END IF;
END;
$function$;

-- Deleting a row the caller does not own, or one already gone, is a no-op.
CREATE OR REPLACE FUNCTION public.delete_planned_workout(p_planned_workout_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF NOT private.saker_write_authorized(v_caller)
     OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.planned_workouts AS pw
   WHERE pw.id = p_planned_workout_id
     AND pw.user_id = v_caller;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_planned_workout_skipped(bigint, boolean) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.delete_planned_workout(bigint) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.set_planned_workout_skipped(bigint, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_planned_workout(bigint) TO authenticated;

-- BE2-04: opaque RevenueCat customer ids. The app identifies the user to RevenueCat
-- with an opaque id instead of the Supabase user id. Accounts already known to
-- RevenueCat by the legacy uuid keep working: every billing function below accepts
-- either form. Contract: /home/user/secreview/round2_contract.md (copied into the
-- release notes for the app and saker-api changes).
CREATE TABLE IF NOT EXISTS private.billing_customers (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  customer_id text NOT NULL UNIQUE
    CHECK (customer_id ~ '^rc_[0-9a-f]{32}$'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.billing_customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.billing_customers FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.billing_customers IS
  'Opaque RevenueCat app_user_id per account (round 2, BE2-04). No client access; '
  'read through get_my_billing_customer_id, saker_semantic.billing_* and '
  'account_deletion_billing_manifest.';

-- The signed-in user's opaque billing id, created on first call.
CREATE OR REPLACE FUNCTION public.get_my_billing_customer_id()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_id text;
BEGIN
  IF v_caller IS NULL
     OR COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authorized.' USING ERRCODE = '42501';
  END IF;
  SELECT bc.customer_id INTO v_id
    FROM private.billing_customers AS bc WHERE bc.user_id = v_caller;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  INSERT INTO private.billing_customers (user_id, customer_id)
  VALUES (v_caller, 'rc_' || pg_catalog.encode(extensions.gen_random_bytes(16), 'hex'))
  ON CONFLICT (user_id) DO NOTHING;
  SELECT bc.customer_id INTO v_id
    FROM private.billing_customers AS bc WHERE bc.user_id = v_caller;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.get_my_billing_customer_id() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_billing_customer_id() TO authenticated;

-- RevenueCat app_user_id -> account. Accepts the legacy uuid of an existing account
-- or an opaque id; anything else (including RevenueCat anonymous ids) is NULL.
CREATE OR REPLACE FUNCTION saker_semantic.billing_resolve_customer(p_app_user_id text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id text := pg_catalog.btrim(COALESCE(p_app_user_id, ''));
  v_user uuid;
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF v_id ~ '^rc_[0-9a-f]{32}$' THEN
    SELECT bc.user_id INTO v_user
      FROM private.billing_customers AS bc WHERE bc.customer_id = v_id;
  ELSIF v_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT u.id INTO v_user FROM auth.users AS u WHERE u.id = v_id::uuid;
  END IF;
  RETURN v_user;
END;
$function$;

-- Every RevenueCat customer id of an account (legacy uuid first, then the opaque id
-- when one exists), for /v1/billing/manage.
CREATE OR REPLACE FUNCTION saker_semantic.billing_customer_ids(p_user_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.saker_billing_require_api_role();
  IF p_user_id IS NULL THEN
    RETURN ARRAY[]::text[];
  END IF;
  RETURN ARRAY[p_user_id::text]
    || COALESCE((SELECT ARRAY[bc.customer_id] FROM private.billing_customers AS bc
                   WHERE bc.user_id = p_user_id), ARRAY[]::text[]);
END;
$function$;

-- Text overloads: p_app_user_id is either form. Callers must pass it typed as text
-- ($1::text); the existing uuid signatures are unchanged.
CREATE OR REPLACE FUNCTION saker_semantic.billing_event_processed(p_event_id text, p_app_user_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := saker_semantic.billing_resolve_customer(p_app_user_id);
BEGIN
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  RETURN saker_semantic.billing_event_processed(p_event_id, v_user);
END;
$function$;

CREATE OR REPLACE FUNCTION saker_semantic.billing_has_pro(p_app_user_id text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := saker_semantic.billing_resolve_customer(p_app_user_id);
BEGIN
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  RETURN saker_semantic.billing_has_pro(v_user);
END;
$function$;

CREATE OR REPLACE FUNCTION saker_semantic.billing_apply_entitlement(
  p_app_user_id text, p_event_id text, p_event_type text, p_source_event_at timestamptz,
  p_active boolean, p_expires_at timestamptz, p_grace_until timestamptz,
  p_period_type text, p_store text, p_product_id text, p_original_transaction_ref text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := saker_semantic.billing_resolve_customer(p_app_user_id);
BEGIN
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'unknown_user', 'is_pro', false);
  END IF;
  RETURN saker_semantic.billing_apply_entitlement(
    v_user, p_event_id, p_event_type, p_source_event_at, p_active, p_expires_at,
    p_grace_until, p_period_type, p_store, p_product_id, p_original_transaction_ref);
END;
$function$;

REVOKE ALL ON FUNCTION saker_semantic.billing_resolve_customer(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_customer_ids(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_event_processed(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_has_pro(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.billing_apply_entitlement(text, text, text, timestamptz, boolean, timestamptz, timestamptz, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_resolve_customer(text) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_customer_ids(uuid) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_event_processed(text, text) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_has_pro(text) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.billing_apply_entitlement(text, text, text, timestamptz, boolean, timestamptz, timestamptz, text, text, text, text) TO saker_semantic;

-- Deletion: every RevenueCat id the delete-account function must remove. Same gate
-- as account_deletion_ai_manifest (service role, active owned request).
CREATE OR REPLACE FUNCTION public.account_deletion_billing_manifest(p_user_id uuid, p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF COALESCE(pg_catalog.current_setting('role', true), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Server cleanup required.' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.account_deletion_requests
   WHERE id = p_request_id AND user_id = p_user_id AND status = 'in_progress'
   FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active owned deletion request required.' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'request_id', p_request_id,
    'user_id', p_user_id,
    'customer_ids', pg_catalog.to_jsonb(
      ARRAY[p_user_id::text]
      || COALESCE((SELECT ARRAY[bc.customer_id] FROM private.billing_customers AS bc
                    WHERE bc.user_id = p_user_id), ARRAY[]::text[])));
END;
$function$;
REVOKE ALL ON FUNCTION public.account_deletion_billing_manifest(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_billing_manifest(uuid, uuid) TO service_role;

-- D2-06: once a deletion attempt may have removed data, the request remembers it
-- across retries (begin_account_deletion_request resets result_summary to '{}').
CREATE OR REPLACE FUNCTION private.saker_deletion_keep_removal_flag()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF private.saker_deletion_removal_started(OLD.status, OLD.result_summary)
     AND NOT COALESCE((NEW.result_summary ->> 'data_removal_ever_started')::boolean, false) THEN
    NEW.result_summary := COALESCE(NEW.result_summary, '{}'::jsonb)
      || '{"data_removal_ever_started": true}'::jsonb;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_deletion_keep_removal_flag() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS saker_deletion_keep_removal_flag ON public.account_deletion_requests;
CREATE TRIGGER saker_deletion_keep_removal_flag
  BEFORE UPDATE ON public.account_deletion_requests
  FOR EACH ROW EXECUTE FUNCTION private.saker_deletion_keep_removal_flag();

-- D2-06: the email-ownership functions use the same deletion rule as sign-in access.

CREATE OR REPLACE FUNCTION public.saker_email_ownership_check(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=p_user AND NOT coalesce(u.is_anonymous,false)
    AND nullif(u.email,'') IS NOT NULL AND NOT private.saker_account_deletion_blocks_access(u.id)
    AND ((SELECT NOT enforcement_required FROM private.saker_email_ownership_policy WHERE singleton)
      OR private.saker_current_email_proven(u.id)));
$function$;

CREATE OR REPLACE FUNCTION public.saker_record_email_ownership(p_user uuid, p_email text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_user IS NULL OR nullif(p_email,'') IS NULL OR length(p_email)>254 THEN
    RAISE EXCEPTION 'Invalid provider verification.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM auth.users WHERE id=p_user AND email=p_email AND NOT coalesce(is_anonymous,false) FOR UPDATE;
  IF NOT FOUND OR private.saker_account_deletion_blocks_access(p_user) THEN
    RAISE EXCEPTION 'The verified account is unavailable or its email changed.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.saker_email_ownership_proofs(user_id,email_sha256)
    VALUES(p_user,encode(sha256(convert_to(p_email,'UTF8')),'hex'))
    ON CONFLICT(user_id) DO UPDATE SET email_sha256=excluded.email_sha256,verified_at=clock_timestamp();
  RETURN true;
END; $function$;

-- DBF lows (round 2).

CREATE OR REPLACE FUNCTION public.join_arena_room(p_room_id uuid DEFAULT NULL::uuid, p_room_code text DEFAULT NULL::text, p_display_name text DEFAULT 'Saker Guest'::text, p_device_role text DEFAULT 'none'::text, p_local_guest_id text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(room_id uuid, room_code text, room_name text, participant_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
  target_access text;
  late_join_policy text;
  spectators_allowed boolean;
  should_mark_unranked boolean := false;
  next_participant_id uuid;
  existing_status text;
  code_lookup boolean := false;
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  if p_room_id is null and safe_room_code = '' then
    raise exception 'room id or room code required' using errcode = '22023';
  end if;

  -- Round 2 (DBF lows): client metadata is capped at 8 KB.
  if octet_length(coalesce(p_metadata, '{}'::jsonb)::text) > 8192 then
    raise exception 'metadata too large' using errcode = '22023';
  end if;

  -- Round 2: a room-code lookup is charged to the 'arena_code' rate limit, like
  -- preview_arena_room_by_code. An unknown code returns no row (instead of an error)
  -- so the charge is kept; a known room still raises its access errors.
  if safe_room_code <> '' then
    perform private.saker_take_social_rate_token(current_user_id, 'arena_code');
  end if;
  -- Round 3 (DBF3-05): with a room code, every refusal after the charge returns no row
  -- (the charge is kept and the answer does not tell a closed room from a wrong code).
  code_lookup := safe_room_code <> '';

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  if p_room_id is not null then
    select *
    into target_room
    from public.arena_rooms room
    where room.id = p_room_id
      and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
    limit 1;
  else
    select *
    into target_room
    from public.arena_rooms room
    where room.room_code = safe_room_code
      and room.status in ('lobby_open', 'staging', 'countdown_ready', 'active')
    limit 1;
  end if;

  if target_room.id is null and safe_room_code <> '' and p_room_id is null then
    return;
  end if;

  -- Round 3 (DBF3-07): a block in either direction with the room owner hides the room.
  if target_room.id is not null
     and private.saker_arena_owner_blocked(current_user_id, target_room.owner_user_id) then
    target_room := null;
  end if;

  if target_room.id is null then
    if code_lookup then
      return;
    end if;
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  if safe_room_code <> '' and target_room.room_code <> safe_room_code then
    -- Round 3 (DBF3-05): a wrong code for a known room id is charged and looks like a miss.
    return;
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    when target_room.visibility = 'unlisted' and target_room.room_mode = 'private_room' then 'code'
    else 'unknown'
  end;

  if target_access = 'unknown' then
    if code_lookup then
      return;
    end if;
    raise exception 'room is not joinable' using errcode = '42501';
  end if;

  if target_access = 'friends'
    and (
      is_anonymous
      or not public.saker_are_friends(current_user_id, target_room.owner_user_id)
    ) then
    if code_lookup then
      return;
    end if;
    raise exception 'room is not joinable' using errcode = '42501';
  end if;

  if target_access = 'code'
    and (safe_room_code = '' or target_room.room_code <> safe_room_code) then
    raise exception 'room code required' using errcode = '42501';
  end if;

  select participant.id, participant.connection_status
  into next_participant_id, existing_status
  from public.arena_room_participants participant
  where participant.room_id = target_room.id
    and participant.user_id = current_user_id
    and participant.connection_status in ('active', 'resumable')
    and (
      participant.connection_status = 'active'
      or participant.resume_expires_at is null
      or participant.resume_expires_at > now()
    )
  order by participant.joined_at desc
  limit 1;

  if next_participant_id is null
    and not exists (
      select 1
      from public.arena_room_participants participant
      where participant.room_id = target_room.id
        and participant.connection_status = 'active'
    ) then
    if code_lookup then
      return;
    end if;
    raise exception 'room is not currently open' using errcode = '42501';
  end if;

  late_join_policy := coalesce(nullif(target_room.metadata->>'lateJoinPolicy', ''), 'allow_active');
  if late_join_policy not in ('allow_active', 'allow_unranked', 'allow_spectate_only', 'deny_after_start') then
    late_join_policy := 'allow_active';
  end if;

  spectators_allowed := coalesce(nullif(target_room.metadata->>'spectatorsAllowed', '')::boolean, true);

  if next_participant_id is null and safe_device_role = 'none' and not spectators_allowed then
    if code_lookup then
      return;
    end if;
    raise exception 'spectators are not enabled for this room' using errcode = '42501';
  end if;

  if next_participant_id is null and target_room.status = 'active' then
    if late_join_policy = 'deny_after_start' then
      if code_lookup then
        return;
      end if;
      raise exception 'room does not allow late joins' using errcode = '42501';
    end if;

    if late_join_policy = 'allow_spectate_only' and safe_device_role <> 'none' then
      if code_lookup then
        return;
      end if;
      raise exception 'active room only allows late spectators' using errcode = '42501';
    end if;

    should_mark_unranked := late_join_policy = 'allow_unranked' and safe_device_role <> 'none';
  end if;

  perform public.abandon_current_arena_participants(next_participant_id);

  if next_participant_id is null then
    insert into public.arena_room_participants (
      room_id,
      user_id,
      local_guest_id,
      display_name,
      role,
      device_role,
      joined_at,
      left_at,
      connection_status,
      last_seen_at,
      resume_expires_at,
      metadata
    )
    values (
      target_room.id,
      current_user_id,
      safe_local_guest_id,
      safe_display_name,
      case when safe_device_role = 'none' then 'spectator' else 'participant' end,
      safe_device_role,
      now(),
      null,
      'active',
      now(),
      null,
      safe_metadata
        || jsonb_build_object(
          'phase', 'arena-w2',
          'source', 'browser',
          'worldId', target_room.world_id,
          'roomAccess', target_access,
          'participantRoomStatus', case when should_mark_unranked then 'unranked' when safe_device_role = 'none' then 'spectator' else 'ranked' end,
          'isUnranked', should_mark_unranked
        )
    )
    returning id into next_participant_id;
  else
    update public.arena_room_participants participant
    set
      display_name = safe_display_name,
      device_role = safe_device_role,
      role = case
        when target_room.host_participant_id = participant.id then 'host'
        when safe_device_role = 'none' then 'spectator'
        else 'participant'
      end,
      local_guest_id = coalesce(safe_local_guest_id, participant.local_guest_id),
      connection_status = 'active',
      left_at = null,
      last_seen_at = now(),
      resume_expires_at = null,
      metadata = participant.metadata
        || safe_metadata
        || jsonb_build_object(
          'phase', 'arena-w2',
          'source', 'browser',
          'worldId', target_room.world_id,
          'roomAccess', target_access
        )
    where participant.id = next_participant_id;
  end if;

  perform public.reconcile_arena_room(target_room.id);

  return query
    select target_room.id, target_room.room_code, target_room.name, next_participant_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_arena_room(p_name text, p_world_id text, p_access text, p_display_name text, p_device_role text DEFAULT 'none'::text, p_local_guest_id text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(room_id uuid, room_code text, room_name text, participant_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_access text := lower(coalesce(nullif(btrim(p_access), ''), 'code'));
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_name text := left(coalesce(nullif(btrim(p_name), ''), 'Saker Arena Room'), 80);
  safe_world_id text := lower(coalesce(nullif(btrim(p_world_id), ''), 'saker_city_loop'));
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  has_w2_metadata boolean;
  scheduled_start_at timestamptz;
  lobby_open_at timestamptz;
  initial_status text := 'active';
  room_visibility text;
  room_mode text;
  next_room public.arena_rooms%rowtype;
  next_participant_id uuid;
  next_room_code text;
  alphabet text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  attempt integer;
  character_index integer;
begin
  -- Round 2 (DBF lows): client metadata is capped at 8 KB.
  if octet_length(coalesce(p_metadata, '{}'::jsonb)::text) > 8192 then
    raise exception 'metadata too large' using errcode = '22023';
  end if;
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();
  perform public.abandon_current_arena_participants(null);

  if safe_access not in ('public', 'friends', 'code') then
    raise exception 'invalid room access' using errcode = '22023';
  end if;

  if is_anonymous and safe_access <> 'code' then
    raise exception 'Saker account required for public and friends rooms' using errcode = '42501';
  end if;

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  if safe_world_id !~ '^[a-z0-9_]{3,80}$' then
    raise exception 'invalid world id' using errcode = '22023';
  end if;

  has_w2_metadata := (safe_metadata ? 'startPolicy')
    and (safe_metadata ? 'lateJoinPolicy')
    and (safe_metadata ? 'routeProjection');

  if has_w2_metadata then
    initial_status := 'staging';

    if jsonb_typeof(safe_metadata->'startPolicy') = 'object'
      and safe_metadata->'startPolicy'->>'type' = 'scheduled' then
      begin
        scheduled_start_at := nullif(safe_metadata->'startPolicy'->>'scheduledStartAt', '')::timestamptz;
        lobby_open_at := nullif(safe_metadata->'startPolicy'->>'lobbyOpenAt', '')::timestamptz;
      exception
        when others then
          raise exception 'invalid scheduled start policy' using errcode = '22023';
      end;

      if scheduled_start_at is null then
        raise exception 'scheduled start required' using errcode = '22023';
      end if;

      initial_status := case
        when lobby_open_at is not null and lobby_open_at > now() then 'draft'
        when scheduled_start_at > now() then 'lobby_open'
        else 'staging'
      end;
    end if;
  end if;

  room_visibility := case safe_access
    when 'public' then 'public'
    when 'friends' then 'private'
    else 'unlisted'
  end;
  room_mode := case safe_access
    when 'public' then 'public_room'
    else 'private_room'
  end;

  for attempt in 1..8 loop
    next_room_code := '';

    for character_index in 1..6 loop
      next_room_code := next_room_code
        || substr(alphabet, 1 + (get_byte(extensions.gen_random_bytes(1), 0) % length(alphabet)), 1);
    end loop;

    begin
      insert into public.arena_rooms (
        owner_user_id,
        room_code,
        name,
        visibility,
        status,
        world_id,
        room_mode,
        metadata
      )
      values (
        current_user_id,
        next_room_code,
        safe_name,
        room_visibility,
        initial_status,
        safe_world_id,
        room_mode,
        safe_metadata
          || jsonb_build_object(
            'phase', case when has_w2_metadata then 'arena-w2' else 'arena-entry-v1' end,
            'app', 'saker-connect',
            'worldId', safe_world_id,
            'roomMode', room_mode,
            'roomAccess', safe_access
          )
      )
      returning * into next_room;

      exit;
    exception
      when unique_violation then
        if attempt = 8 then
          raise;
        end if;
    end;
  end loop;

  insert into public.arena_room_participants (
    room_id,
    user_id,
    local_guest_id,
    display_name,
    role,
    device_role,
    joined_at,
    left_at,
    connection_status,
    last_seen_at,
    resume_expires_at,
    metadata
  )
  values (
    next_room.id,
    current_user_id,
    safe_local_guest_id,
    safe_display_name,
    'host',
    safe_device_role,
    now(),
    null,
    'active',
    now(),
    null,
    safe_metadata
      || jsonb_build_object(
        'phase', case when has_w2_metadata then 'arena-w2' else 'arena-entry-v1' end,
        'source', 'browser',
        'worldId', safe_world_id,
        'roomAccess', safe_access,
        'participantRoomStatus', 'ranked',
        'isUnranked', false
      )
  )
  returning id into next_participant_id;

  update public.arena_rooms
  set host_participant_id = next_participant_id
  where id = next_room.id
  returning * into next_room;

  return query
    select next_room.id, next_room.room_code, next_room.name, next_participant_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.resume_arena_room(p_room_id uuid DEFAULT NULL::uuid, p_room_code text DEFAULT NULL::text, p_participant_id uuid DEFAULT NULL::uuid, p_display_name text DEFAULT 'Saker Guest'::text, p_device_role text DEFAULT 'none'::text, p_local_guest_id text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(room_id uuid, room_code text, room_name text, participant_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  safe_room_code text := upper(regexp_replace(coalesce(p_room_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  safe_display_name text := left(coalesce(nullif(btrim(p_display_name), ''), 'Saker Guest'), 80);
  safe_device_role text := coalesce(nullif(p_device_role, ''), 'none');
  safe_local_guest_id text := nullif(left(coalesce(p_local_guest_id, ''), 128), '');
  safe_metadata jsonb := case
    when jsonb_typeof(coalesce(p_metadata, '{}'::jsonb)) = 'object' then coalesce(p_metadata, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
  target_participant public.arena_room_participants%rowtype;
  target_access text;
begin
  -- Round 2 (DBF lows): client metadata is capped at 8 KB.
  if octet_length(coalesce(p_metadata, '{}'::jsonb)::text) > 8192 then
    raise exception 'metadata too large' using errcode = '22023';
  end if;
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  perform public.cleanup_expired_arena_resumes();

  if safe_device_role = 'spectator' then
    safe_device_role := 'none';
  end if;

  if safe_device_role not in ('bike', 'treadmill', 'none') then
    raise exception 'invalid device role' using errcode = '22023';
  end if;

  select participant.*
  into target_participant
  from public.arena_room_participants participant
  join public.arena_rooms room on room.id = participant.room_id
  where participant.user_id = current_user_id
    and participant.connection_status = 'resumable'
    and (
      participant.resume_expires_at is null
      or participant.resume_expires_at > now()
    )
    and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
    and (p_participant_id is null or participant.id = p_participant_id)
    and (p_room_id is null or participant.room_id = p_room_id)
    and (safe_room_code = '' or room.room_code = safe_room_code)
  order by participant.last_seen_at desc, participant.joined_at desc
  limit 1;

  if target_participant.id is null then
    raise exception 'resumable room not found' using errcode = 'P0002';
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = target_participant.room_id
    and room.status in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown')
  limit 1;

  if target_room.id is null then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  target_access := case
    when target_room.visibility = 'public' and target_room.room_mode = 'public_room' then 'public'
    when target_room.visibility = 'private' and target_room.room_mode = 'private_room' then 'friends'
    else 'code'
  end;

  perform public.abandon_current_arena_participants(target_participant.id);

  update public.arena_room_participants participant
  set
    display_name = safe_display_name,
    device_role = safe_device_role,
    role = case
      when target_room.host_participant_id = participant.id then 'host'
      when safe_device_role = 'none' then 'spectator'
      else 'participant'
    end,
    local_guest_id = coalesce(safe_local_guest_id, participant.local_guest_id),
    connection_status = 'active',
    left_at = null,
    last_seen_at = now(),
    resume_expires_at = null,
    metadata = participant.metadata
      || safe_metadata
      || jsonb_build_object(
        'phase', 'arena-w2',
        'source', 'browser',
        'worldId', target_room.world_id,
        'roomAccess', target_access
      )
  where participant.id = target_participant.id;

  perform public.reconcile_arena_room(target_room.id);

  return query
    select target_room.id, target_room.room_code, target_room.name, target_participant.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_arena_room_lifecycle_status(p_room_id uuid, p_status text, p_metadata_patch jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(id uuid, owner_user_id uuid, room_code text, name text, visibility text, status text, world_id text, room_mode text, host_participant_id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, metadata jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  safe_status text := lower(coalesce(nullif(btrim(p_status), ''), ''));
  safe_metadata_patch jsonb := case
    when jsonb_typeof(coalesce(p_metadata_patch, '{}'::jsonb)) = 'object' then coalesce(p_metadata_patch, '{}'::jsonb)
    else '{}'::jsonb
  end;
  target_room public.arena_rooms%rowtype;
begin
  -- Round 2 (DBF lows): client metadata is capped at 8 KB.
  if octet_length(coalesce(p_metadata_patch, '{}'::jsonb)::text) > 8192 then
    raise exception 'metadata too large' using errcode = '22023';
  end if;
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if safe_status not in ('draft', 'lobby_open', 'staging', 'countdown_ready', 'active', 'cooldown', 'ended', 'cancelled') then
    raise exception 'invalid room status' using errcode = '22023';
  end if;

  select *
  into target_room
  from public.arena_rooms room
  where room.id = p_room_id
  for update;

  if target_room.id is null then
    raise exception 'room not found' using errcode = 'P0002';
  end if;

  if not public.arena_is_room_host(p_room_id) then
    raise exception 'room host required' using errcode = '42501';
  end if;

  update public.arena_rooms room
  set
    status = safe_status,
    ended_at = case
      when safe_status in ('ended', 'cancelled') then coalesce(room.ended_at, now())
      else null
    end,
    metadata = room.metadata
      || safe_metadata_patch
      || jsonb_build_object(
        'phase', 'arena-w2',
        'lifecycleStatus', safe_status,
        'lifecycleUpdatedAt', now()
      )
  where room.id = p_room_id
  returning * into target_room;

  if safe_status in ('ended', 'cancelled') then
    update public.arena_room_participants participant
    set
      connection_status = 'left',
      left_at = coalesce(participant.left_at, now()),
      last_seen_at = now(),
      resume_expires_at = null
    where participant.room_id = p_room_id
      and participant.connection_status in ('active', 'resumable');
  end if;

  return query
    select
      target_room.id,
      target_room.owner_user_id,
      target_room.room_code,
      target_room.name,
      target_room.visibility,
      target_room.status,
      target_room.world_id,
      target_room.room_mode,
      target_room.host_participant_id,
      target_room.created_at,
      target_room.ended_at,
      target_room.metadata;
end;
$function$;

-- Stored arena metadata stays bounded (new and updated rows; existing rows are
-- not re-checked).
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'arena_rooms_metadata_size_check') THEN
    ALTER TABLE public.arena_rooms ADD CONSTRAINT arena_rooms_metadata_size_check
      CHECK (octet_length(metadata::text) <= 16384) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'arena_room_participants_metadata_size_check') THEN
    ALTER TABLE public.arena_room_participants ADD CONSTRAINT arena_room_participants_metadata_size_check
      CHECK (octet_length(metadata::text) <= 16384) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'arena_session_summaries_metadata_size_check') THEN
    ALTER TABLE public.arena_session_summaries ADD CONSTRAINT arena_session_summaries_metadata_size_check
      CHECK (octet_length(metadata::text) <= 16384) NOT VALID;
  END IF;
END;
$do$;

CREATE OR REPLACE FUNCTION public.ensure_post(target_date date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _post_id UUID;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF target_date IS NULL
     OR target_date < current_date - 366
     OR target_date > current_date + 1 THEN
    RETURN NULL;
  END IF;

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

  -- Round 2: a new daily post is charged to the 'post' rate limit. Over the limit
  -- the post is simply not created (NULL), as for a deleted date.
  BEGIN
    PERFORM private.saker_take_social_rate_token(_caller, 'post');
  EXCEPTION WHEN SQLSTATE 'PT429' THEN
    RETURN NULL;
  END;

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
$function$;

CREATE OR REPLACE FUNCTION public.like_post(target_post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _post_owner UUID;
  _inserted INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_interact_with_post(_caller, target_post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT up.user_id
    INTO _post_owner
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post_owner IS NULL THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  INSERT INTO public.post_likes (post_id, user_id)
  VALUES (target_post_id, _caller)
  ON CONFLICT (post_id, user_id) DO NOTHING;
  GET DIAGNOSTICS _inserted = ROW_COUNT;

  -- Round 2: one notification per like; re-liking does not notify again while an
  -- unread notification for the same like exists.
  IF _inserted > 0 AND _caller != _post_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications AS n
        WHERE n.user_id = _post_owner AND n.type = 'like' AND n.actor_id = _caller
          AND n.reference_id = target_post_id::text AND n.read IS NOT TRUE) THEN
    INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      _post_owner,
      'like',
      _caller,
      target_post_id::text,
      (
        SELECT COALESCE(display_name, username, 'Someone')
          FROM public.user_profiles
         WHERE id = _caller
      ) || ' liked your post'
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.like_comment(p_comment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _comment RECORD;
  _inserted INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  PERFORM public._assert_social_account_not_suspended(_caller);

  SELECT c.id, c.user_id, c.post_id
    INTO _comment
    FROM public.post_comments c
   WHERE c.id = p_comment_id
     AND public._can_view_comment(_caller, c.id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found';
  END IF;

  IF NOT public._can_interact_with_post(_caller, _comment.post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  INSERT INTO public.comment_likes (comment_id, user_id)
  VALUES (p_comment_id, _caller)
  ON CONFLICT (comment_id, user_id) DO NOTHING;
  GET DIAGNOSTICS _inserted = ROW_COUNT;

  -- Round 2: one notification per comment like (see like_post).
  IF _inserted > 0 AND _caller != _comment.user_id
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications AS n
        WHERE n.user_id = _comment.user_id AND n.type = 'comment_like' AND n.actor_id = _caller
          AND n.reference_id = _comment.post_id::text AND n.read IS NOT TRUE) THEN
    INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
    VALUES (
      _comment.user_id,
      'comment_like',
      _caller,
      _comment.post_id::text,
      (
        SELECT COALESCE(display_name, username, 'Someone')
          FROM public.user_profiles
         WHERE id = _caller
      ) || ' liked your comment'
    );
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_post_text(target_post_id uuid, new_title text, new_caption text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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

  SELECT up.user_id, up.deleted OR COALESCE(up.moderation_hidden, false)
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
     AND user_id = _caller
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.append_post_image(target_post_id uuid, new_url text)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _result TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NULLIF(btrim(new_url), '') IS NULL THEN
    RAISE EXCEPTION 'Media reference required';
  END IF;

  -- Round 2: a URL reference must point at the caller's own folder in Saker's
  -- public post-images bucket; other hosts are refused. Storage paths are unchanged.
  IF new_url ~* '^[a-z][a-z0-9+.-]*:' AND new_url !~ (
       '^https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/'
       || _caller::text || '/[A-Za-z0-9_./-]+$')
     OR new_url ~ '\.\.' THEN
    RAISE EXCEPTION 'Media reference not allowed' USING ERRCODE = '22023';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false
   FOR UPDATE;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  IF new_url = ANY(_current) THEN
    RETURN _current;
  END IF;

  IF array_length(_current, 1) >= 5 THEN
    RAISE EXCEPTION 'Maximum 5 images per post';
  END IF;

  _result := _current || ARRAY[new_url];

  UPDATE public.user_posts
     SET image_urls = _result,
         image_url = _result[1],
         media_storage_paths = public.post_media_storage_paths(_result),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.remove_post_image(target_post_id uuid, url_to_remove text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _before text[];
  _result text[];
  _objects jsonb := '[]'::jsonb;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT up.image_urls
    INTO _before
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.user_id = _caller
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false
   FOR UPDATE;

  UPDATE public.user_posts
     SET image_urls = pg_catalog.array_remove(image_urls, url_to_remove),
         image_url = CASE
           WHEN pg_catalog.array_length(
                  pg_catalog.array_remove(image_urls, url_to_remove), 1) > 0
           THEN (pg_catalog.array_remove(image_urls, url_to_remove))[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(
           pg_catalog.array_remove(image_urls, url_to_remove)
         ),
         updated_at = pg_catalog.now()
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false
  RETURNING image_urls INTO _result;

  IF _result IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  -- Only a ref the post actually held. The update above already counts: the
  -- post's remaining refs keep an object that is still shown.
  IF url_to_remove = ANY(COALESCE(_before, '{}'::text[])) THEN
    _objects := private.post_media_unreferenced_objects(
      _caller,
      ARRAY[url_to_remove]
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'post_id', target_post_id,
    'image_urls', pg_catalog.to_jsonb(_result),
    'media_objects', _objects
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reorder_post_images(target_post_id uuid, new_order text[])
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _current TEXT[];
  _sorted TEXT[];
  _new_sorted TEXT[];
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT image_urls
    INTO _current
    FROM public.user_posts
   WHERE id = target_post_id
     AND user_id = _caller
     AND deleted = false
     AND COALESCE(moderation_hidden, false) = false
   FOR UPDATE;

  IF _current IS NULL THEN
    RAISE EXCEPTION 'Post not found or not owned by caller';
  END IF;

  SELECT array_agg(u ORDER BY u) INTO _sorted FROM unnest(_current) AS u;
  SELECT array_agg(u ORDER BY u) INTO _new_sorted FROM unnest(new_order) AS u;

  IF _sorted IS DISTINCT FROM _new_sorted THEN
    RAISE EXCEPTION 'new_order must contain exactly the same URLs';
  END IF;

  UPDATE public.user_posts
     SET image_urls = new_order,
         image_url = CASE
           WHEN array_length(new_order, 1) > 0 THEN new_order[1]
           ELSE NULL
         END,
         media_storage_paths = public.post_media_storage_paths(new_order),
         updated_at = now()
   WHERE id = target_post_id;

  RETURN new_order;
END;
$function$;

-- W2-02: admin branches of RLS policies require a verified (aal2) admin session.
-- Every public policy that calls is_admin(auth.uid()) is rewritten to call
-- is_verified_admin() instead; is_admin itself is unchanged (it is also used by
-- server-side functions that have their own checks). Expressions are read and
-- written with search_path = public so the deparsed text parses back to the same
-- objects.
DO $do$
DECLARE
  v_old_path text := pg_catalog.current_setting('search_path');
  v_pattern constant text := 'is_admin(( SELECT auth.uid() AS uid))';
  v_new constant text := 'is_verified_admin()';
  r record;
  v_sql text;
  v_count integer := 0;
BEGIN
  PERFORM pg_catalog.set_config('search_path', 'public', true);
  FOR r IN
    SELECT p.tablename, p.policyname, p.qual, p.with_check
      FROM pg_catalog.pg_policies AS p
     WHERE p.schemaname = 'public'
       AND (pg_catalog.strpos(COALESCE(p.qual, ''), v_pattern) > 0
            OR pg_catalog.strpos(COALESCE(p.with_check, ''), v_pattern) > 0)
     ORDER BY p.tablename, p.policyname
  LOOP
    v_sql := pg_catalog.format('ALTER POLICY %I ON public.%I', r.policyname, r.tablename);
    IF r.qual IS NOT NULL THEN
      v_sql := v_sql || ' USING (' || pg_catalog.replace(r.qual, v_pattern, v_new) || ')';
    END IF;
    IF r.with_check IS NOT NULL THEN
      v_sql := v_sql || ' WITH CHECK (' || pg_catalog.replace(r.with_check, v_pattern, v_new) || ')';
    END IF;
    EXECUTE v_sql;
    v_count := v_count + 1;
  END LOOP;
  PERFORM pg_catalog.set_config('search_path', v_old_path, true);
  RAISE NOTICE 'W2-02: % admin policies now require aal2', v_count;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies AS p
     WHERE p.schemaname = 'public'
       AND COALESCE(p.qual, '') || COALESCE(p.with_check, '') ~ '(^|[^_])is_admin\('
  ) THEN
    RAISE EXCEPTION 'W2-02: a public policy still calls is_admin directly';
  END IF;
END;
$do$;

-- =============================================================================================
-- Round 3 (third review, owner-approved). Function bodies below are the live definitions
-- (project yhjrpgjglzzwgzvffjmv, ledger head 20261205120000) with the marked changes, or the
-- round-1/2 versions earlier in this file when those already replace them.
-- =============================================================================================

-- DBF3-03: client-callable functions that take table-wide locks -----------------------------
-- Each entry point takes a per-user rate token before any table lock (the 'sync_*',
-- 'planner_write', 'recovery_write' and 'nutrition_import' limits at the top of this file)
-- and waits at most 3 s for a lock (SET lock_timeout), so a queued caller fails fast and
-- retries instead of piling up behind the barrier. The lock order itself is unchanged.
-- Service calls without a user (auth.uid() IS NULL) are not charged; the implementations
-- still refuse a missing caller.
-- Round 4 (D4-01 / DBF4-03): the token takes no lock. The social token's per-user advisory
-- lock was held to the end of the caller's transaction, so one account's sync calls ran one
-- at a time and a queued call failed with 55P03 after the 3 s lock_timeout. Now the count
-- and the insert never wait: concurrent calls of one account may each see the other's row
-- missing and slightly over-run a window (accepted). Pruning skips rows another
-- transaction holds. So only the callers' table barriers can hit lock_timeout.
CREATE OR REPLACE FUNCTION private.saker_take_lock_rate_token(p_action text)
RETURNS void
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := (SELECT auth.uid());
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_limit record;
  v_count integer;
  v_horizon timestamptz;
BEGIN
  IF v_user IS NULL THEN
    RETURN;
  END IF;

  FOR v_limit IN
    SELECT l.window_length, l.max_events
      FROM private.social_rate_limits AS l
     WHERE l.action = p_action
  LOOP
    SELECT count(*)::integer
      INTO v_count
      FROM private.social_rate_events AS e
     WHERE e.user_id = v_user
       AND e.action = p_action
       AND e.created_at > v_now - v_limit.window_length;

    IF v_count >= v_limit.max_events THEN
      RAISE EXCEPTION USING
        ERRCODE = 'PT429',
        MESSAGE = 'Too many requests. Try again shortly.',
        DETAIL = 'saker_social_rate_limit:' || p_action;
    END IF;
  END LOOP;

  INSERT INTO private.social_rate_events (user_id, action, created_at)
  VALUES (v_user, p_action, v_now);

  v_horizon := v_now - (GREATEST(
    COALESCE((SELECT max(l.window_length) FROM private.social_rate_limits AS l), interval '0'),
    interval '1 day') + interval '1 hour');
  DELETE FROM private.social_rate_events AS e
   WHERE e.id IN (
     SELECT stale.id
       FROM private.social_rate_events AS stale
      WHERE stale.user_id = v_user
        AND stale.action = p_action
        AND stale.created_at < v_horizon
      ORDER BY stale.created_at
      LIMIT 200
      FOR UPDATE SKIP LOCKED);
  DELETE FROM private.social_rate_events AS e
   WHERE e.id IN (
     SELECT stale.id
       FROM private.social_rate_events AS stale
      WHERE stale.created_at < v_horizon
      ORDER BY stale.created_at
      LIMIT 50
      FOR UPDATE SKIP LOCKED);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_take_lock_rate_token(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.saker_sync_push(p_request jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT private.saker_take_lock_rate_token('sync_push');
  SELECT private.saker_sync_push_impl(p_request);
$function$;

CREATE OR REPLACE FUNCTION public.saker_sync_pull(p_device_id uuid, p_domain text, p_protocol_version integer, p_client_version bigint, p_after_cursor bigint, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT private.saker_take_lock_rate_token('sync_pull');
  SELECT private.saker_sync_pull_impl(
    p_device_id,
    p_domain,
    p_protocol_version,
    p_client_version,
    p_after_cursor,
    p_limit
  );
$function$;

CREATE OR REPLACE FUNCTION public.saker_sync_reconcile_workout_plan(p_workout_sync_id uuid, p_server_version bigint)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT private.saker_take_lock_rate_token('sync_reconcile');
  SELECT private.saker_sync_reconcile_workout_plan_impl(p_workout_sync_id,p_server_version);
$function$;

CREATE OR REPLACE FUNCTION public.saker_api_plan(p_action text, p_body jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_take_lock_rate_token('planner_write');
  RETURN private.saker_builder_plan(caller,NULL,p_action,p_body);
END; $function$;

CREATE OR REPLACE FUNCTION public.saker_api_change(p_action text, p_body jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('preview','apply','status') THEN RAISE EXCEPTION 'Invalid change request.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_take_lock_rate_token('planner_write');
  RETURN private.saker_change_plan(caller,NULL,'change_'||p_action,p_body);
END; $function$;

CREATE OR REPLACE FUNCTION public.publish_builder_plan(p_request_id uuid, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
BEGIN
  PERFORM private.saker_take_lock_rate_token('planner_write');
  RETURN private.publish_builder_plan_for_user(private.web_builder_owner(),p_request_id,p_payload); END; $function$;

CREATE OR REPLACE FUNCTION public.update_recovery_session(p_recovery_session_id uuid, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM private.saker_take_lock_rate_token('recovery_write');
  RETURN private.update_recovery_session_for_user(auth.uid(),p_recovery_session_id,p_started_at,p_ended_at,p_notes,p_temperature_celsius); END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_recovery_session(p_recovery_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM private.saker_take_lock_rate_token('recovery_write');
  RETURN private.delete_recovery_session_for_user(auth.uid(),p_recovery_session_id); END;
$function$;

CREATE OR REPLACE FUNCTION public.log_recovery_session(p_recovery_type text, p_started_at timestamp with time zone, p_ended_at timestamp with time zone, p_source text, p_planned_recovery_session_id bigint DEFAULT NULL::bigint, p_notes text DEFAULT NULL::text, p_temperature_celsius double precision DEFAULT NULL::double precision)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _planned public.planned_recovery_sessions%ROWTYPE;
  _existing public.recovery_sessions%ROWTYPE;
  _session public.recovery_sessions%ROWTYPE;
  _duration_seconds INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Round 3 (DBF3-03): charged before the table lock.
  PERFORM private.saker_take_lock_rate_token('recovery_write');

  -- Match planner sync before locking or updating either recovery table.
  -- Reproduced legacy-edit versus sync deadlock: P9B concurrency regression.
  LOCK TABLE public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;

  IF p_recovery_type IS NULL OR btrim(p_recovery_type) = '' THEN
    RAISE EXCEPTION 'A recovery type is required.';
  END IF;

  IF p_recovery_type NOT IN (
    'stretch',
    'foam_roll',
    'sauna',
    'cold_plunge',
    'massage',
    'yoga'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery type.';
  END IF;

  IF p_source IS NULL OR btrim(p_source) = '' THEN
    RAISE EXCEPTION 'A recovery source is required.';
  END IF;

  IF p_source NOT IN (
    'timer_planned',
    'timer_manual',
    'manual_planned',
    'manual_unscheduled'
  ) THEN
    RAISE EXCEPTION 'Unsupported recovery source.';
  END IF;

  IF p_started_at IS NULL OR p_ended_at IS NULL THEN
    RAISE EXCEPTION 'Recovery session start and end times are required.';
  END IF;

  IF p_ended_at <= p_started_at THEN
    RAISE EXCEPTION 'Recovery session end time must be after the start time.';
  END IF;

  _duration_seconds := GREATEST(
    ROUND(EXTRACT(EPOCH FROM (p_ended_at - p_started_at)))::INT,
    1
  );

  IF p_planned_recovery_session_id IS NOT NULL THEN
    SELECT *
      INTO _planned
      FROM public.planned_recovery_sessions prs
     WHERE prs.id = p_planned_recovery_session_id
       AND prs.user_id = _caller
     LIMIT 1;

    IF _planned.id IS NULL THEN
      RAISE EXCEPTION 'Planned recovery session not found.';
    END IF;

    IF _planned.recovery_type IS DISTINCT FROM p_recovery_type THEN
      RAISE EXCEPTION 'Planned recovery type does not match the logged session.';
    END IF;

    SELECT *
      INTO _existing
      FROM public.recovery_sessions rs
     WHERE rs.planned_recovery_session_id = p_planned_recovery_session_id
       AND rs.user_id = _caller
     LIMIT 1;

    IF _existing.id IS NOT NULL THEN
      UPDATE public.planned_recovery_sessions
         SET is_completed = true,
             updated_at = now()
       WHERE id = _planned.id;

      RETURN to_jsonb(_existing);
    END IF;
  END IF;

  INSERT INTO public.recovery_sessions (
    user_id,
    recovery_type,
    started_at,
    ended_at,
    duration_seconds,
    source,
    planned_recovery_session_id,
    notes,
    temperature_celsius
  ) VALUES (
    _caller,
    p_recovery_type,
    p_started_at,
    p_ended_at,
    _duration_seconds,
    p_source,
    p_planned_recovery_session_id,
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    p_temperature_celsius
  )
  RETURNING * INTO _session;

  IF p_planned_recovery_session_id IS NOT NULL THEN
    UPDATE public.planned_recovery_sessions
       SET is_completed = true,
           updated_at = now()
     WHERE id = p_planned_recovery_session_id
       AND user_id = _caller;
  END IF;

  RETURN to_jsonb(_session);
END;
$function$;

CREATE OR REPLACE FUNCTION public.import_macrofactor_logs(p_expected_user_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); row jsonb; normalized jsonb; digest bytea; v_occurrence integer;
  rules jsonb:='{"log_date":"date","meal_name":"string","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","serving_size_g":"number?","quantity":"number","quantity_unit":"string","_occurrence":"integer","log_source":"string"}';
  zone text; day date; stamp timestamptz; inserted integer:=0; duplicates integer:=0; food_id bigint;
  prepared jsonb:='[]'::jsonb;
BEGIN
  IF caller IS DISTINCT FROM p_expected_user_id OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'The import account changed.' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500
    OR octet_length(p_rows::text)>524288 THEN RAISE EXCEPTION 'Reduce the import batch.' USING ERRCODE='22023'; END IF;
  SELECT coalesce(nullif(timezone,''),'UTC') INTO zone FROM public.user_profiles WHERE id=caller;
  zone:=coalesce(zone,'UTC');
  IF NOT EXISTS(SELECT 1 FROM private.timezone_names WHERE name=zone) THEN
    RAISE EXCEPTION 'Update the account timezone before importing.' USING ERRCODE='22023'; END IF;
  -- Round 4 (DBF4-02): the whole batch is validated and normalized before the rate token
  -- and the table locks, so a failing call never holds the nutrition barrier.
  FOR row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    PERFORM private.saker_nutrition_fields(row,rules,ARRAY(SELECT jsonb_object_keys(rules-'log_source')));
    day:=(row->>'log_date')::date; v_occurrence:=(row->>'_occurrence')::integer;
    IF day<'1900-01-01'::date OR day>(clock_timestamp() AT TIME ZONE zone)::date
      OR length(btrim(row->>'food_name')) NOT BETWEEN 1 AND 200
      OR length(btrim(row->>'meal_name'))>200 OR length(btrim(row->>'quantity_unit')) NOT BETWEEN 1 AND 100
      OR v_occurrence NOT BETWEEN 1 AND 1000000 OR (row->>'quantity')::float8<>1
      OR row->>'serving_size_g' IS NOT NULL
      OR (row ? 'log_source' AND row->>'log_source' NOT IN ('macrofactor','macrofactor_import'))
      OR EXISTS(SELECT 1 FROM unnest(ARRAY['calories','protein_g','carbs_g','fat_g']) metric
        WHERE (row->>metric)::numeric NOT BETWEEN 0 AND 1000000) THEN
      RAISE EXCEPTION 'Invalid historical nutrition row.' USING ERRCODE='22023'; END IF;
    normalized:=jsonb_build_object('log_date',day::text,'meal_name',btrim(row->>'meal_name'),
      'food_name',btrim(row->>'food_name'),'calories',(row->>'calories')::float8,
      'protein_g',(row->>'protein_g')::float8,'carbs_g',(row->>'carbs_g')::float8,'fat_g',(row->>'fat_g')::float8,
      'quantity',1,'quantity_unit',btrim(row->>'quantity_unit'),'serving_size_g',NULL);
    prepared:=prepared||jsonb_build_array(jsonb_build_object('n',normalized,'o',v_occurrence));
  END LOOP;
  -- Round 3 (DBF3-03): charged before the table locks.
  PERFORM private.saker_take_lock_rate_token('nutrition_import');
  PERFORM private.saker_sync_lock_account(caller);
  -- Accepted P9A order: account, legacy relation barriers, then owner stream.
  -- Round 5 (DBF5-02): the tables in the canonical barrier order
  -- (private.saker_table_barrier_order(), the push order).
  LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods,
    public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins,
    public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients,
    public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  -- Round 4 (D4-01): past the barrier, waits are on this account's own rows (statement
  -- timeout bounds them); lock_timeout is for the table barrier only.
  PERFORM pg_catalog.set_config('lock_timeout', '0', true);
  INSERT INTO private.sync_streams(user_id,domain) VALUES(caller,'nutrition') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=caller AND domain='nutrition' FOR UPDATE;
  FOR row IN SELECT value FROM jsonb_array_elements(prepared) LOOP
    normalized:=row->'n'; v_occurrence:=(row->>'o')::integer; day:=(normalized->>'log_date')::date;
    digest:=extensions.digest(convert_to(normalized::text,'UTF8'),'sha256');
    INSERT INTO private.history_nutrition_import_receipts(user_id,row_digest,occurrence)
      VALUES(caller,digest,v_occurrence) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN duplicates:=duplicates+1; CONTINUE; END IF;
    -- File has a civil date, not an instant. Noon in the owner's timezone avoids
    -- invented UTC-day boundaries. Distinct repeated entries retain distinct IDs.
    stamp:=(day+time '12:00') AT TIME ZONE zone;
    SELECT stamp+count(*)*interval '1 microsecond' INTO stamp FROM public.food_logs
      WHERE user_id=caller AND log_source='macrofactor_import' AND logged_at>=stamp AND logged_at<stamp+interval '1 second';
    INSERT INTO public.food_logs(user_id,food_name,calories,protein_g,carbs_g,fat_g,
      serving_size_g,quantity,quantity_unit,log_source,logged_at,serving_description)
    VALUES(caller,normalized->>'food_name',(normalized->>'calories')::float8,
      (normalized->>'protein_g')::float8,(normalized->>'carbs_g')::float8,(normalized->>'fat_g')::float8,
      NULL,1,normalized->>'quantity_unit','macrofactor_import',stamp,normalized->>'meal_name') RETURNING id INTO food_id;
    UPDATE private.history_nutrition_import_receipts SET food_log_id=food_id WHERE user_id=caller AND row_digest=digest AND occurrence=v_occurrence;
    inserted:=inserted+1;
  END LOOP;
  RETURN jsonb_build_object('inserted',inserted,'duplicates',duplicates);
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_sync_pull_impl(p_device_id uuid, p_domain text, p_protocol_version integer, p_client_version bigint, p_after_cursor bigint, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  high_water_cursor bigint;
  retention_floor bigint;
  next_cursor bigint;
  has_more boolean;
  page_records jsonb;
BEGIN
  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(p_device_id),
    false
  ) THEN
    RAISE EXCEPTION 'device_id must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health', 'weight_goals', 'private_preferences', 'workout') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_protocol_version IS NULL OR p_protocol_version <> 1 THEN
    RAISE EXCEPTION 'protocol_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_client_version IS NULL
    OR p_client_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'client_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_after_cursor IS NULL
    OR p_after_cursor NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'after_cursor is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR (p_domain='health' AND p_limit<>1) THEN
    RAISE EXCEPTION 'limit is invalid.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  IF p_domain='nutrition' THEN
    -- Round 3 (DBF3-03): no table barrier. A pull answers from private.sync_changes /
    -- private.sync_entities under the stream row lock only. Every writer of the nutrition
    -- stream (push, imports, planner, the deferred legacy capture) allocates its cursor
    -- and commits while holding that same stream row lock, so cursor order stays commit
    -- order and a snapshot taken under it is consistent. The pull's only table write is
    -- the caller's own preferences row below: row lock, then (capture) stream lock, the
    -- same order as a legacy write, and it waits behind any barrier holder through its
    -- ROW EXCLUSIVE lock. A pull therefore no longer blocks other accounts' food logs.
    -- Round 5 (DBF5-01): the row is created only when missing, and before the device row
    -- lock below. A push holds the nutrition barrier and then locks the device row, so a
    -- pull that held the device row while waiting for ROW EXCLUSIVE here deadlocked with
    -- it. An ordinary pull (row present) now takes no table write lock at all.
    IF NOT EXISTS (SELECT 1 FROM public.nutrition_goal_preferences WHERE user_id=caller_id) THEN
      INSERT INTO public.nutrition_goal_preferences(user_id) VALUES(caller_id) ON CONFLICT(user_id) DO NOTHING;
      SET CONSTRAINTS public.saker_nutrition_capture IMMEDIATE;
      SET CONSTRAINTS public.saker_nutrition_capture DEFERRED;
    END IF;
  END IF;

  PERFORM private.saker_sync_require_device(
    caller_id,
    p_device_id,
    p_client_version
  );

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (caller_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  SELECT stream.current_cursor, stream.retention_floor_cursor
  INTO high_water_cursor, retention_floor
  FROM private.sync_streams AS stream
  WHERE stream.user_id = caller_id
    AND stream.domain = p_domain
  FOR UPDATE;

  IF p_after_cursor > high_water_cursor THEN
    RAISE EXCEPTION 'after_cursor is ahead of the server stream.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_checkpoints (
    user_id,
    device_id,
    domain,
    acknowledged_cursor,
    created_at,
    updated_at
  )
  VALUES (
    caller_id,
    p_device_id,
    p_domain,
    p_after_cursor,
    server_time,
    server_time
  )
  ON CONFLICT (user_id, device_id, domain) DO UPDATE
  SET
    acknowledged_cursor = greatest(
      private.sync_checkpoints.acknowledged_cursor,
      EXCLUDED.acknowledged_cursor
    ),
    updated_at = EXCLUDED.updated_at;

  IF p_domain IN ('planner','nutrition','health') OR p_after_cursor < retention_floor THEN
    RETURN private.saker_sync_create_snapshot(
      caller_id,
      p_device_id,
      p_domain,
      server_time
    );
  END IF;

  WITH bounded_changes AS (
    SELECT
      change.cursor,
      change.entity_type,
      change.entity_id,
      change.change_type,
      change.server_version,
      change.record,
      change.changed_at,
      pg_catalog.row_number() OVER (ORDER BY change.cursor) AS page_ordinal
    FROM private.sync_changes AS change
    WHERE change.user_id = caller_id
      AND change.domain = p_domain
      AND change.cursor > p_after_cursor
      AND change.cursor <= high_water_cursor
    ORDER BY change.cursor
    LIMIT p_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        (pg_catalog.jsonb_build_object(
          'cursor', page.cursor,
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', page.change_type,
          'version', page.server_version,
          'changed_at', page.changed_at
        ) || CASE WHEN page.record IS NULL THEN '{}'::jsonb
          ELSE pg_catalog.jsonb_build_object('record', page.record) END)
        ORDER BY page.cursor
      ) FILTER (WHERE page.page_ordinal <= p_limit),
      '[]'::jsonb
    ),
    coalesce(
      pg_catalog.max(page.cursor) FILTER (
        WHERE page.page_ordinal <= p_limit
      ),
      p_after_cursor
    ),
    pg_catalog.count(*) > p_limit
  INTO page_records, next_cursor, has_more
  FROM bounded_changes AS page;

  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'changes',
    'domain', p_domain,
    'from_cursor', p_after_cursor,
    'next_cursor', next_cursor,
    'has_more', has_more,
    'server_time', server_time,
    'changes', page_records
  );
END;
$function$;

DO $lockcfg$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid IN (
       'public.saker_sync_push(jsonb)'::regprocedure,
       'public.saker_sync_reconcile_workout_plan(uuid,bigint)'::regprocedure,
       'public.saker_api_plan(text,jsonb)'::regprocedure,
       'public.saker_api_change(text,jsonb)'::regprocedure,
       'public.publish_builder_plan(uuid,jsonb)'::regprocedure,
       'public.log_recovery_session(text,timestamptz,timestamptz,text,bigint,text,double precision)'::regprocedure,
       'public.update_recovery_session(uuid,timestamptz,timestamptz,text,double precision)'::regprocedure,
       'public.delete_recovery_session(uuid)'::regprocedure,
       'public.import_macrofactor_logs(uuid,jsonb)'::regprocedure,
       'private.saker_sync_push_impl(jsonb)'::regprocedure,
       'private.saker_sync_reconcile_workout_plan_impl(uuid,bigint)'::regprocedure,
       'private.saker_planner_lock_tables()'::regprocedure,
       'private.saker_change_lock(uuid,text[])'::regprocedure,
       'private.update_recovery_session_for_user(uuid,uuid,timestamptz,timestamptz,text,double precision)'::regprocedure,
       'private.delete_recovery_session_for_user(uuid,uuid)'::regprocedure,
       'private.publish_builder_plan_for_user(uuid,uuid,jsonb,uuid)'::regprocedure)
  LOOP
    EXECUTE pg_catalog.format('ALTER FUNCTION %s VOLATILE SET lock_timeout = %L', r.sig, '3s');
  END LOOP;
  -- Round 4 (D4-01): a pull takes no table lock, so it has no lock_timeout of its own; its
  -- only waits are the caller's own stream row, bounded by the statement timeout.
  ALTER FUNCTION public.saker_sync_pull(uuid,text,integer,bigint,bigint,integer) VOLATILE RESET lock_timeout;
  ALTER FUNCTION private.saker_sync_pull_impl(uuid,text,integer,bigint,bigint,integer) RESET lock_timeout;
  -- Every client-callable function that can take a table lock is covered.
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
       AND p.prosrc ~* '\mlock\s+table'
       AND NOT COALESCE('lock_timeout=3s' = ANY (p.proconfig)
                        OR (p.oid = 'public.delete_account_owned_data(uuid)'::regprocedure
                            AND 'lock_timeout=30s' = ANY (p.proconfig)), false)
  ) THEN
    RAISE EXCEPTION 'DBF3-03: a table-locking function has no lock_timeout';
  END IF;
END;
$lockcfg$;

-- DBF3-07: blocks apply to arena rooms and events ------------------------------------------
-- join_arena_room and preview_arena_room_by_code (above) hide a room whose owner has a block
-- with the caller in either direction; the list below does the same, and event access
-- (list, get, join, and the RLS policies that call arena_can_read_event) is refused across
-- a block, except to the event owner.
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
        )
      )
    order by room.created_at desc
    limit 50;
end;
$function$;

CREATE OR REPLACE FUNCTION public.arena_can_read_event(p_event_id uuid, p_invite_code text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_invite_code text := upper(regexp_replace(coalesce(p_invite_code, ''), '[^a-zA-Z0-9]', '', 'g'));
  target_event public.arena_events%rowtype;
begin
  select *
  into target_event
  from public.arena_events event
  where event.id = p_event_id;

  if target_event.id is null then
    return false;
  end if;

  -- Round 3 (DBF3-07): no access across a block with the event owner.
  if private.saker_arena_owner_blocked(current_user_id, target_event.owner_user_id) then
    return false;
  end if;

  if target_event.visibility = 'public_listed' then
    return true;
  end if;

  if current_user_id is null then
    return false;
  end if;

  if target_event.owner_user_id = current_user_id then
    return true;
  end if;

  if exists (
    select 1
    from public.arena_event_entries entry
    where entry.event_id = target_event.id
      and entry.user_id = current_user_id
      and entry.status not in ('left', 'cancelled')
  ) then
    return true;
  end if;

  if target_event.visibility = 'friends'
    and is_anonymous is false
    and public.saker_are_friends(current_user_id, target_event.owner_user_id) then
    return true;
  end if;

  if target_event.visibility = 'invite_code'
    and target_event.invite_code is not null
    and safe_invite_code <> ''
    and target_event.invite_code = safe_invite_code then
    return true;
  end if;

  return false;
end;
$function$;

-- DBF3-08: a moderation-hidden post is not edited through create_*_post; the existing
-- post id is returned unchanged. A missing activity or workout and another user's give
-- the same answer.
CREATE OR REPLACE FUNCTION public.create_activity_post(p_activity_id bigint, p_caption text DEFAULT NULL::text, p_visibility text DEFAULT NULL::text, p_hr_zone_data jsonb DEFAULT NULL::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _post_id UUID;
  _a_user_id UUID;
  _a_date DATE;
  _activity_hr_zone_data JSONB;
  _hidden BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  PERFORM public._assert_social_account_not_suspended(_caller);

  SELECT user_id,
         public.health_activity_local_date(user_id, start_time),
         hr_zone_data
    INTO _a_user_id, _a_date, _activity_hr_zone_data
    FROM public.health_activities
   WHERE id = p_activity_id;

  IF _a_user_id IS NULL OR _a_user_id != _caller THEN
    RAISE EXCEPTION 'Activity not found';
  END IF;

  SELECT id, COALESCE(moderation_hidden, false) INTO _post_id, _hidden
    FROM public.user_posts
   WHERE user_id = _caller
     AND activity_id = p_activity_id
     AND deleted = false;

  IF _post_id IS NOT NULL AND _hidden THEN
    RETURN _post_id;
  END IF;

  IF _post_id IS NOT NULL THEN
    UPDATE public.user_posts
       SET caption = COALESCE(p_caption, caption),
           visibility = COALESCE(p_visibility, visibility),
           hr_zone_data = COALESCE(
             p_hr_zone_data,
             _activity_hr_zone_data,
             hr_zone_data
           ),
           post_date = _a_date,
           updated_at = now()
     WHERE id = _post_id;
    RETURN _post_id;
  END IF;

  INSERT INTO public.user_posts (
    user_id,
    post_date,
    post_type,
    activity_id,
    caption,
    visibility,
    hr_zone_data
  )
  VALUES (
    _caller,
    _a_date,
    'activity',
    p_activity_id,
    p_caption,
    p_visibility,
    COALESCE(p_hr_zone_data, _activity_hr_zone_data)
  )
  RETURNING id INTO _post_id;

  RETURN _post_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_workout_post(p_workout_id integer, p_caption text DEFAULT NULL::text, p_visibility text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller    UUID := auth.uid();
  _post_id   UUID;
  _w_user_id UUID;
  _w_date    DATE;
  _muscle_volumes JSONB;
  _hidden BOOLEAN := false;
BEGIN
  IF _caller IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;

  -- Validate ownership
  SELECT user_id, (logged_at AT TIME ZONE 'UTC')::date
    INTO _w_user_id, _w_date
    FROM workouts
   WHERE id = p_workout_id;

  IF _w_user_id IS NULL OR _w_user_id != _caller THEN
    RAISE EXCEPTION 'Workout not found';
  END IF;

  -- Compute muscle volumes from workout exercises + sets
  -- For each exercise, resolve muscle data from exercises or user_exercises.
  -- Primary muscle → full volume. Secondary muscles → 50% volume each.
  WITH exercise_muscles AS (
    SELECT
      we.id AS we_id,
      COALESCE(e.primary_muscle, ue.primary_muscle, 'Full Body') AS primary_muscle,
      COALESCE(e.secondary_muscles, ue.secondary_muscles, ARRAY[]::text[]) AS secondary_muscles
    FROM workout_exercises we
    LEFT JOIN exercises e ON e.id = we.exercise_id
    LEFT JOIN user_exercises ue ON ue.id = we.user_exercise_id
    WHERE we.workout_id = p_workout_id
  ),
  set_volumes AS (
    SELECT
      em.primary_muscle,
      em.secondary_muscles,
      COALESCE(es.weight_kg, 0) * COALESCE(es.reps, 0) AS set_vol
    FROM exercise_muscles em
    JOIN exercise_sets es ON es.workout_exercise_id = em.we_id
  ),
  primary_agg AS (
    SELECT primary_muscle AS muscle, sum(set_vol) AS vol
    FROM set_volumes
    WHERE primary_muscle != ''
    GROUP BY primary_muscle
  ),
  secondary_exploded AS (
    SELECT unnest(secondary_muscles) AS muscle, set_vol * 0.5 AS vol
    FROM set_volumes
  ),
  secondary_agg AS (
    SELECT muscle, sum(vol) AS vol
    FROM secondary_exploded
    WHERE muscle != ''
    GROUP BY muscle
  ),
  combined AS (
    SELECT muscle, sum(vol) AS vol FROM (
      SELECT muscle, vol FROM primary_agg
      UNION ALL
      SELECT muscle, vol FROM secondary_agg
    ) sub
    GROUP BY muscle
  )
  SELECT COALESCE(
    jsonb_object_agg(muscle, round(vol::numeric, 1)),
    '{}'::jsonb
  ) INTO _muscle_volumes
  FROM combined
  WHERE vol > 0;

  -- Check if post already exists
  SELECT id, COALESCE(moderation_hidden, false) INTO _post_id, _hidden
    FROM user_posts
   WHERE user_id = _caller
     AND workout_id = p_workout_id
     AND deleted = false;

  IF _post_id IS NOT NULL AND _hidden THEN
    RETURN _post_id;
  END IF;

  IF _post_id IS NOT NULL THEN
    -- Update caption/visibility/muscle_volumes if provided
    UPDATE user_posts
       SET caption = COALESCE(p_caption, caption),
           visibility = COALESCE(p_visibility, visibility),
           muscle_volumes = _muscle_volumes,
           updated_at = now()
     WHERE id = _post_id;
    RETURN _post_id;
  END IF;

  -- Create new post
  INSERT INTO user_posts (user_id, post_date, post_type, workout_id, caption, visibility, muscle_volumes)
  VALUES (_caller, _w_date, 'workout', p_workout_id, p_caption, p_visibility, _muscle_volumes)
  RETURNING id INTO _post_id;

  RETURN _post_id;
END;
$function$;

-- DBF3-06: passport image references that are URLs must be the owner's own object in
-- Saker's public post-images bucket (the rule append_post_image uses since round 2).
-- Storage paths keep their existing owner-folder check. Unchanged values are not
-- re-checked. Live had no other host when this was written (counted, 0).
CREATE OR REPLACE FUNCTION public.guard_passport_private_media_ownership()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _old_refs text[] := '{}'::text[];
  _ref text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id IS NOT DISTINCT FROM OLD.user_id THEN
    _old_refs := ARRAY[OLD.passport_image_storage_path,
      OLD.metadata_payload ->> 'passport_image_url'];
  END IF;
  FOR _ref IN SELECT DISTINCT ref FROM unnest(ARRAY[
      NEW.passport_image_storage_path, NEW.metadata_payload ->> 'passport_image_url']) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND NOT (ref ~* '^https?://')
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL OR _ref IS DISTINCT FROM btrim(_ref)
       OR split_part(_ref, '/', 1) <> NEW.user_id::text
       OR length(_ref) <= length(NEW.user_id::text) + 1 THEN
      RAISE EXCEPTION 'Private media must belong to the surface owner'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  -- Round 3 (DBF3-06): URL references to passport images.
  FOR _ref IN SELECT DISTINCT ref FROM unnest(ARRAY[NEW.metadata_payload ->> 'passport_image_url', NEW.passport_image_storage_path]) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND ref ~* '^[a-z][a-z0-9+.-]*:'
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL
       OR _ref !~ ('^https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/'
                   || NEW.user_id::text || '/[A-Za-z0-9_./-]+$')
       OR _ref ~ '\.\.' THEN
      RAISE EXCEPTION 'Passport image must be stored in Saker'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_post_private_media_ownership()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _new_refs text[];
  _old_refs text[] := '{}'::text[];
  _ref text;
BEGIN
  _new_refs := COALESCE(NEW.image_urls, '{}'::text[])
    || COALESCE(NEW.media_storage_paths, '{}'::text[])
    || ARRAY[NEW.image_url,
      NEW.passport_payload -> 'passport_media' ->> 'storage_path',
      NEW.passport_payload ->> 'passport_image_url'];
  IF TG_OP = 'UPDATE' THEN
    _old_refs := COALESCE(OLD.image_urls, '{}'::text[])
      || COALESCE(OLD.media_storage_paths, '{}'::text[])
      || ARRAY[OLD.image_url,
        OLD.passport_payload -> 'passport_media' ->> 'storage_path',
        OLD.passport_payload ->> 'passport_image_url'];
  END IF;
  FOR _ref IN SELECT DISTINCT ref FROM unnest(_new_refs) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND NOT (ref ~* '^https?://')
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL OR _ref IS DISTINCT FROM btrim(_ref)
       OR split_part(_ref, '/', 1) <> NEW.user_id::text
       OR length(_ref) <= length(NEW.user_id::text) + 1 THEN
      RAISE EXCEPTION 'Private media must belong to the surface owner'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  -- Round 3 (DBF3-06): URL references to passport images.
  FOR _ref IN SELECT DISTINCT ref FROM unnest(ARRAY[NEW.passport_payload ->> 'passport_image_url', NEW.passport_payload -> 'passport_media' ->> 'storage_path']) ref
    WHERE NULLIF(btrim(ref), '') IS NOT NULL
      AND ref ~* '^[a-z][a-z0-9+.-]*:'
      AND NOT EXISTS (SELECT 1 FROM unnest(_old_refs) old_ref WHERE old_ref = ref)
  LOOP
    IF NEW.user_id IS NULL
       OR _ref !~ ('^https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/'
                   || NEW.user_id::text || '/[A-Za-z0-9_./-]+$')
       OR _ref ~ '\.\.' THEN
      RAISE EXCEPTION 'Passport image must be stored in Saker'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

-- D3-02: arena rows of deleted accounts -------------------------------------------------------
-- The foreign keys to auth.users are ON DELETE SET NULL, so any removal of an account
-- (delete_account_owned_data, a dashboard delete, anonymous-user clean-up) leaves the row.
-- A BEFORE UPDATE trigger now anonymizes a row when its user becomes NULL, whatever the
-- deletion path; the one-off backfill below does the same for rows already orphaned.
CREATE OR REPLACE FUNCTION private.saker_arena_anonymize_former_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'arena_rooms' THEN
    NEW.name := 'Saker room';
    NEW.metadata := '{}'::jsonb;
  ELSIF TG_TABLE_NAME = 'arena_room_participants' THEN
    NEW.local_guest_id := NULL;
    NEW.display_name := 'Former athlete';
    NEW.metadata := '{}'::jsonb;
    NEW.connection_status := 'left';
    NEW.left_at := COALESCE(NEW.left_at, pg_catalog.now());
    NEW.resume_expires_at := NULL;
  ELSIF TG_TABLE_NAME = 'arena_session_summaries' THEN
    NEW.local_guest_id := NULL;
    NEW.avg_hr_bpm := NULL;
    NEW.avg_power_watts := NULL;
    NEW.notes := NULL;
    NEW.title := NULL;
    NEW.metadata := '{}'::jsonb;
    NEW.visibility := 'private';
  ELSIF TG_TABLE_NAME = 'arena_event_entries' THEN
    NEW.local_guest_id := NULL;
    NEW.display_name := 'Former athlete';
    NEW.metadata := '{}'::jsonb;
  ELSIF TG_TABLE_NAME = 'arena_event_results' THEN
    NEW.metadata := '{}'::jsonb;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_arena_anonymize_former_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_saker_anonymize_former_owner ON public.arena_rooms;
CREATE TRIGGER zz_saker_anonymize_former_owner
  BEFORE UPDATE OF owner_user_id ON public.arena_rooms
  FOR EACH ROW WHEN (OLD.owner_user_id IS NOT NULL AND NEW.owner_user_id IS NULL)
  EXECUTE FUNCTION private.saker_arena_anonymize_former_user();
DROP TRIGGER IF EXISTS zz_saker_anonymize_former_user ON public.arena_room_participants;
CREATE TRIGGER zz_saker_anonymize_former_user
  BEFORE UPDATE OF user_id ON public.arena_room_participants
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL)
  EXECUTE FUNCTION private.saker_arena_anonymize_former_user();
DROP TRIGGER IF EXISTS zz_saker_anonymize_former_user ON public.arena_session_summaries;
CREATE TRIGGER zz_saker_anonymize_former_user
  BEFORE UPDATE OF user_id ON public.arena_session_summaries
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL)
  EXECUTE FUNCTION private.saker_arena_anonymize_former_user();
DROP TRIGGER IF EXISTS zz_saker_anonymize_former_user ON public.arena_event_entries;
CREATE TRIGGER zz_saker_anonymize_former_user
  BEFORE UPDATE OF user_id ON public.arena_event_entries
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL)
  EXECUTE FUNCTION private.saker_arena_anonymize_former_user();
DROP TRIGGER IF EXISTS zz_saker_anonymize_former_user ON public.arena_event_results;
CREATE TRIGGER zz_saker_anonymize_former_user
  BEFORE UPDATE OF user_id ON public.arena_event_results
  FOR EACH ROW WHEN (OLD.user_id IS NOT NULL AND NEW.user_id IS NULL)
  EXECUTE FUNCTION private.saker_arena_anonymize_former_user();

DO $d302$
DECLARE
  v_rooms integer;
  v_participants integer;
  v_summaries integer;
  v_entries integer;
  v_results integer;
BEGIN
  -- Every insert path sets the owner/user to the caller, so a NULL here is a deleted account.
  UPDATE public.arena_rooms
     SET name = 'Saker room', metadata = '{}'::jsonb
   WHERE owner_user_id IS NULL
     AND (name IS DISTINCT FROM 'Saker room' OR metadata IS DISTINCT FROM '{}'::jsonb);
  GET DIAGNOSTICS v_rooms = ROW_COUNT;
  UPDATE public.arena_room_participants
     SET local_guest_id = NULL, display_name = 'Former athlete', metadata = '{}'::jsonb,
         connection_status = 'left', left_at = COALESCE(left_at, pg_catalog.now()),
         resume_expires_at = NULL
   WHERE user_id IS NULL
     AND (local_guest_id IS NOT NULL OR display_name IS DISTINCT FROM 'Former athlete'
          OR metadata IS DISTINCT FROM '{}'::jsonb OR connection_status <> 'left'
          OR left_at IS NULL OR resume_expires_at IS NOT NULL);
  GET DIAGNOSTICS v_participants = ROW_COUNT;
  UPDATE public.arena_session_summaries
     SET local_guest_id = NULL, avg_hr_bpm = NULL, avg_power_watts = NULL, notes = NULL,
         title = NULL, metadata = '{}'::jsonb, visibility = 'private'
   WHERE user_id IS NULL
     AND (local_guest_id IS NOT NULL OR avg_hr_bpm IS NOT NULL OR avg_power_watts IS NOT NULL
          OR notes IS NOT NULL OR title IS NOT NULL OR metadata IS DISTINCT FROM '{}'::jsonb
          OR visibility <> 'private');
  GET DIAGNOSTICS v_summaries = ROW_COUNT;
  UPDATE public.arena_event_entries
     SET local_guest_id = NULL, display_name = 'Former athlete', metadata = '{}'::jsonb
   WHERE user_id IS NULL
     AND (local_guest_id IS NOT NULL OR display_name IS DISTINCT FROM 'Former athlete'
          OR metadata IS DISTINCT FROM '{}'::jsonb);
  GET DIAGNOSTICS v_entries = ROW_COUNT;
  UPDATE public.arena_event_results
     SET metadata = '{}'::jsonb
   WHERE user_id IS NULL AND metadata IS DISTINCT FROM '{}'::jsonb;
  GET DIAGNOSTICS v_results = ROW_COUNT;
  RAISE NOTICE 'D3-02: anonymized % rooms, % participants, % summaries, % event entries, % event results of deleted accounts',
    v_rooms, v_participants, v_summaries, v_entries, v_results;
END;
$d302$;

-- D3-05: a race rejection outlives a delete and re-create -----------------------------------
-- A rejected entry is remembered per account and event instance (also by linked activity
-- and, for official events, by event and date; round 4: for user-created races, by date and
-- distance within 5 %). A new or edited entry of the account that
-- matches one stays 'rejected' when the owner writes it; only a privileged writer (service
-- role, review tooling) can lift it, which also clears the record.
CREATE TABLE IF NOT EXISTS private.passport_rejections (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_instance_id uuid NOT NULL,
  official_event_id uuid,
  event_date date,
  linked_activity_id bigint,
  rejected_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  event_distance_m numeric,
  PRIMARY KEY (user_id, event_instance_id)
);
-- Round 4 (D4-04 / DBF4-06): the race distance, so a user-created race logged again on a
-- new instance (same date, distance within 5 %) is still recognised.
ALTER TABLE private.passport_rejections ADD COLUMN IF NOT EXISTS event_distance_m numeric;
CREATE INDEX IF NOT EXISTS passport_rejections_custom_date
  ON private.passport_rejections (user_id, event_date) WHERE official_event_id IS NULL;
CREATE INDEX IF NOT EXISTS passport_rejections_activity
  ON private.passport_rejections (user_id, linked_activity_id) WHERE linked_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS passport_rejections_official
  ON private.passport_rejections (user_id, official_event_id, event_date) WHERE official_event_id IS NOT NULL;
ALTER TABLE private.passport_rejections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.passport_rejections FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE private.passport_rejections IS
  'D3-05: race entries rejected in review, kept after the entry is deleted so a re-created entry stays rejected. Deleted with the account.';

CREATE OR REPLACE FUNCTION private.saker_passport_was_rejected(
  p_user_id uuid, p_event_instance_id uuid, p_linked_activity_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM private.passport_rejections AS r
      LEFT JOIN public.event_instances AS ei ON ei.id = p_event_instance_id
     WHERE r.user_id = p_user_id
       AND (r.event_instance_id = p_event_instance_id
            OR (p_linked_activity_id IS NOT NULL AND r.linked_activity_id = p_linked_activity_id)
            OR (r.official_event_id IS NOT NULL AND r.official_event_id = ei.official_event_id
                AND r.event_date = ei.date)
            -- Round 4 (D4-04 / DBF4-06): a user-created race on the same date with the
            -- same distance (within 5 %) is the same race logged again.
            OR (r.official_event_id IS NULL AND ei.official_event_id IS NULL
                AND r.event_date = ei.date
                AND r.event_distance_m > 0 AND ei.canonical_distance_meters > 0
                AND abs(ei.canonical_distance_meters - r.event_distance_m)
                    <= 0.05 * r.event_distance_m)));
$function$;
REVOKE ALL ON FUNCTION private.saker_passport_was_rejected(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.saker_passport_record_rejection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Round 4 (D4-04): runs after every insert or update of a rejected entry (not only when
  -- the statement names verification_status), so an owner edit that moves a rejected entry
  -- to another instance or activity adds that instance/activity to the memory.
  IF NEW.verification_status = 'rejected' THEN
    INSERT INTO private.passport_rejections
      (user_id, event_instance_id, official_event_id, event_date, linked_activity_id,
       event_distance_m)
    SELECT NEW.user_id, NEW.event_instance_id, ei.official_event_id, ei.date, NEW.linked_activity_id,
           ei.canonical_distance_meters
      FROM (SELECT 1) AS one
      LEFT JOIN public.event_instances AS ei ON ei.id = NEW.event_instance_id
    ON CONFLICT (user_id, event_instance_id) DO UPDATE
      SET linked_activity_id = COALESCE(EXCLUDED.linked_activity_id,
                                        private.passport_rejections.linked_activity_id),
          event_distance_m = COALESCE(EXCLUDED.event_distance_m,
                                      private.passport_rejections.event_distance_m);
  ELSIF TG_OP = 'UPDATE' AND OLD.verification_status = 'rejected' THEN
    -- Only a privileged writer gets here (the prepare trigger keeps an owner's entry
    -- rejected): the rejection was lifted.
    DELETE FROM private.passport_rejections
     WHERE user_id = NEW.user_id
       AND event_instance_id IN (OLD.event_instance_id, NEW.event_instance_id);
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_passport_record_rejection() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_saker_passport_record_rejection ON public.user_event_participations;
DROP TRIGGER IF EXISTS zz_saker_passport_record_rejection_insert ON public.user_event_participations;
DROP TRIGGER IF EXISTS zz_saker_passport_record_rejection_update ON public.user_event_participations;
CREATE TRIGGER zz_saker_passport_record_rejection_insert
  AFTER INSERT ON public.user_event_participations
  FOR EACH ROW WHEN (NEW.verification_status = 'rejected')
  EXECUTE FUNCTION private.saker_passport_record_rejection();
CREATE TRIGGER zz_saker_passport_record_rejection_update
  AFTER UPDATE ON public.user_event_participations
  FOR EACH ROW WHEN (NEW.verification_status = 'rejected' OR OLD.verification_status = 'rejected')
  EXECUTE FUNCTION private.saker_passport_record_rejection();

DO $d305$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO private.passport_rejections
    (user_id, event_instance_id, official_event_id, event_date, linked_activity_id,
     event_distance_m)
  SELECT DISTINCT ON (uep.user_id, uep.event_instance_id)
         uep.user_id, uep.event_instance_id, ei.official_event_id, ei.date, uep.linked_activity_id,
         ei.canonical_distance_meters
    FROM public.user_event_participations AS uep
    JOIN auth.users AS u ON u.id = uep.user_id
    LEFT JOIN public.event_instances AS ei ON ei.id = uep.event_instance_id
   WHERE uep.verification_status = 'rejected'
   ORDER BY uep.user_id, uep.event_instance_id, uep.updated_at DESC NULLS LAST
  ON CONFLICT (user_id, event_instance_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RAISE NOTICE 'D3-05: % existing race rejections recorded', v_count;
END;
$d305$;

-- A3-01: a profile photo is the account's own object in Saker storage ----------------------
-- Both the app and the website write the public URL of '<user id>/<file>' in the
-- post-images bucket. Anything else (another host, another account's folder) is refused,
-- so a viewer's device never fetches a profile photo from an address the profile owner
-- chose. If the project moves to a custom domain, extend this constraint first.
DO $a301$
DECLARE
  v_count integer;
BEGIN
  UPDATE public.user_profiles
     SET avatar_url = NULL
   WHERE avatar_url IS NOT NULL
     AND avatar_url !~ ('^https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/'
                        || id::text || '/[A-Za-z0-9._-]+$');
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RAISE NOTICE 'A3-01: % profile photos outside the owner''s storage folder cleared', v_count;
END;
$a301$;
ALTER TABLE public.user_profiles DROP CONSTRAINT IF EXISTS user_profiles_avatar_url_own_storage;
ALTER TABLE public.user_profiles ADD CONSTRAINT user_profiles_avatar_url_own_storage
  CHECK (avatar_url IS NULL
         OR avatar_url ~ ('^https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/'
                          || id::text || '/[A-Za-z0-9._-]+$'));

-- D3-04: leftover grants -----------------------------------------------------------------------
-- post_likes and comment_likes are reached only through SECURITY DEFINER functions (their
-- only policy is USING (false)). REFERENCES, TRIGGER, TRUNCATE (and MAINTAIN on Postgres 17)
-- are not needed by API roles on any public table. Sequences: identity columns need no
-- sequence privilege for INSERT; a serial column (DEFAULT nextval) needs USAGE, so USAGE is
-- kept only on the serial sequences of tables the role may insert into.
-- user_progression_states is dropped at the end of this file (round 4, D4-05).
REVOKE ALL ON public.post_likes, public.comment_likes FROM anon, authenticated;
REVOKE REFERENCES, TRIGGER, TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
DO $d304$
DECLARE
  r record;
  v_kept text[] := '{}';
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer >= 170000 THEN
    EXECUTE 'REVOKE MAINTAIN ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
  END IF;
  REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
  FOR r IN
    SELECT DISTINCT seq.oid::regclass AS seq_name, role_name
      FROM pg_catalog.pg_depend AS dep
      JOIN pg_catalog.pg_class AS seq ON seq.oid = dep.objid AND seq.relkind = 'S'
      JOIN pg_catalog.pg_class AS tbl ON tbl.oid = dep.refobjid
      JOIN pg_catalog.pg_attribute AS att ON att.attrelid = tbl.oid AND att.attnum = dep.refobjsubid
      CROSS JOIN (VALUES ('anon'), ('authenticated')) AS roles(role_name)
     WHERE dep.deptype = 'a'
       AND tbl.relnamespace = 'public'::regnamespace
       AND att.attidentity = ''
       AND (pg_catalog.has_table_privilege(role_name, tbl.oid, 'INSERT')
            OR pg_catalog.has_any_column_privilege(role_name, tbl.oid, 'INSERT'))
  LOOP
    EXECUTE pg_catalog.format('GRANT USAGE ON SEQUENCE %s TO %I', r.seq_name, r.role_name);
    v_kept := v_kept || (r.role_name || ':' || r.seq_name::text);
  END LOOP;
  RAISE NOTICE 'D3-04: sequence USAGE kept for %', v_kept;
END;
$d304$;
REVOKE EXECUTE ON FUNCTION private.saker_federation_operator_principal(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION private.set_user_privacy_settings_updated_at() FROM PUBLIC;

-- =============================================================================================
-- Round 4 (fourth review, owner-approved)
-- =============================================================================================

-- DBF4-02 / D4-01: the live push implementation with the request checks moved above the
-- nutrition barrier, and the 3 s lock_timeout limited to the table barriers.
CREATE OR REPLACE FUNCTION private.saker_sync_push_impl(p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  request_id uuid;
  protocol_version integer;
  client_version bigint;
  sent_time timestamp with time zone;
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  commands jsonb;
  operation jsonb;
  operation_results jsonb := '[]'::jsonb;
  operation_count integer;
  first_device uuid;
  lock_domain text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_request,
    ARRAY[
      'request_id',
      'protocol_version',
      'client_version',
      'sent_at',
      'commands'
    ]::text[]
  ), false) THEN
    RAISE EXCEPTION 'Push request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'request_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'sent_at') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'commands') <> 'array' THEN
    RAISE EXCEPTION 'Push request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'request_id'),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_offset_timestamp(p_request ->> 'sent_at'),
      false
    )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric) THEN
    RAISE EXCEPTION 'Push request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  request_id := (p_request ->> 'request_id')::uuid;
  protocol_version := (p_request ->> 'protocol_version')::integer;
  client_version := (p_request ->> 'client_version')::bigint;
  sent_time := (p_request ->> 'sent_at')::timestamptz;
  commands := p_request -> 'commands';

  operation_count := pg_catalog.jsonb_array_length(commands);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
    AND (operation_count<>1 OR octet_length(p_request::text)>8454144) THEN
    RAISE EXCEPTION 'Health push requires one bounded observation.' USING ERRCODE='22023';
  END IF;
  IF operation_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A push must contain 1 through 100 operations.'
      USING ERRCODE = '22023';
  END IF;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  LOOP
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      operation,
      ARRAY[
        'operation_id',
        'device_id',
        'entity_type',
        'entity_id',
        'command',
        'base_version',
        'payload_version',
        'created_at',
        'payload'
      ]::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(operation -> 'operation_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'device_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_type') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'command') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'base_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'payload_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'created_at') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'payload') <> 'object' THEN
      RAISE EXCEPTION 'A sync operation has invalid JSON field types.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT coalesce(
      private.saker_sync_is_uuid_v7_text(operation ->> 'operation_id'),
      false
    )
      OR NOT coalesce(
        private.saker_sync_is_uuid_v7_text(operation ->> 'device_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_uuid_text(operation ->> 'entity_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_offset_timestamp(operation ->> 'created_at'),
        false
      )
      OR (operation ->> 'base_version')::numeric < 0
      OR (operation ->> 'base_version')::numeric > 9007199254740991
      OR (operation ->> 'base_version')::numeric <>
        pg_catalog.trunc((operation ->> 'base_version')::numeric)
      OR (operation ->> 'payload_version')::numeric <> 1 THEN
      RAISE EXCEPTION 'A sync operation has invalid scalar values.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT item ->> 'operation_id'
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate operation IDs.'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT (item ->> 'entity_type') || ':' || (item ->> 'entity_id')
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate entity aggregates.'
      USING ERRCODE = '22023';
  END IF;

  SELECT (item ->> 'device_id')::uuid
  INTO first_device
  FROM pg_catalog.jsonb_array_elements(commands) AS item
  LIMIT 1;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE (item ->> 'device_id')::uuid <> first_device
  ) THEN
    RAISE EXCEPTION 'Every operation must use the same device.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' NOT IN ('health_activity','health_summary','weight_entry', 'water_entry', 'workout', 'custom_exercise', 'routine', 'training_program', 'planned_workout', 'planned_recovery', 'recovery_session', 'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision','weight_goal','private_preference')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  -- Round 4 (DBF4-02): every request-shape check above runs before the first table lock,
  -- so a rejected push never holds a barrier. The nutrition barrier keeps its place
  -- before the account lock.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) THEN
    LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods, public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins, public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients, public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  -- P5 must coexist with legacy clients that write these public tables
  -- directly and acquire a stream lock only from their row trigger. Acquire
  -- the per-domain table barriers before any stream lock or domain mutation,
  -- always Weight then Water. This lets in-flight legacy writes finish and
  -- prevents new legacy writes from producing the inverse domain->stream
  -- lock order while this push owns stream rows. SHARE ROW EXCLUSIVE leaves
  -- reads available but intentionally serializes all writers per requested
  -- pilot domain; a later minimum-client cutover can replace this temporary
  -- compatibility cost with a narrower protocol-owned write path.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'weight_entry'
  ) THEN
    LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'water_entry'
  ) THEN
    LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Custom definitions precede dependent workout tables in every push. Existing
  -- legacy reference constraints remain authoritative, including in-use deletes.
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','custom_exercise','routine','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'routine') THEN
    LOCK TABLE public.routines, public.routine_exercises, public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.training_programs, public.planned_workouts,
      public.planned_workout_exercises, public.planned_workout_sets,
      public.planned_workout_steps, public.planned_recovery_sessions,
      public.recovery_sessions, public.health_activities IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.workouts, public.workout_exercises, public.exercise_sets
      IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Device validation follows the domain barriers. Supported account deletion
  -- mutates Weight/Water before deleting auth.users (which cascades devices),
  -- so taking the device row first would recreate a table->device / device->
  -- table cycle. Pull and snapshot do not acquire public-domain table locks;
  -- their device->stream order therefore remains independent of this barrier.
  PERFORM private.saker_sync_require_device(
    caller_id,
    first_device,
    client_version
  );

  -- Round 4 (D4-01): the table barriers are held from here on. Later waits are on this
  -- account's own operation, stream and data rows; they are bounded by the statement
  -- timeout, not by the 3 s barrier lock_timeout (restored for the health barrier below).
  PERFORM pg_catalog.set_config('lock_timeout', '0', true);

  -- Acquire idempotency locks in stable order before domain work so concurrent
  -- overlapping batches cannot deadlock by presenting operation IDs in a
  -- different order.
  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    ORDER BY item ->> 'operation_id'
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        caller_id::text || ':' || (operation ->> 'operation_id'),
        53414
      )
    );
  END LOOP;

  -- A mixed-domain batch still returns operation results in caller order, but
  -- it acquires every needed stream row in one global order first. Reversed
  -- Weight/Water batches therefore cannot deadlock on the per-domain cursor
  -- allocator.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary')) THEN
    PERFORM pg_catalog.set_config('lock_timeout', '3s', true);
    LOCK TABLE public.health_daily_summaries IN SHARE ROW EXCLUSIVE MODE;
    PERFORM pg_catalog.set_config('lock_timeout', '0', true);
  END IF;

  FOR lock_domain IN
    SELECT requested.domain
    FROM (
      SELECT DISTINCT CASE item ->> 'entity_type'
        WHEN 'health_activity' THEN 'health'
        WHEN 'health_summary' THEN 'health'
        WHEN 'weight_entry' THEN 'weight'
        WHEN 'water_entry' THEN 'water'
        WHEN 'workout' THEN 'workouts'
        WHEN 'custom_exercise' THEN 'custom_exercises'
        WHEN 'routine' THEN 'routines'
        WHEN 'food_log' THEN 'nutrition'
        WHEN 'fasting_session' THEN 'nutrition'
        WHEN 'recipe' THEN 'nutrition'
        WHEN 'custom_food' THEN 'nutrition'
        WHEN 'library_favorite' THEN 'nutrition'
        WHEN 'nutrition_goal' THEN 'nutrition'
        WHEN 'nutrition_checkin' THEN 'nutrition'
        WHEN 'nutrition_preferences' THEN 'nutrition'
        WHEN 'tdee_day_decision' THEN 'nutrition'
        WHEN 'weight_goal' THEN 'weight_goals'
        WHEN 'private_preference' THEN 'private_preferences'
        ELSE 'planner'
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
      UNION
      SELECT 'planner' WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
      UNION
      SELECT 'workouts' WHERE EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
        WHERE item->>'entity_type' IN ('training_program','planned_workout','planned_recovery','recovery_session'))
    ) AS requested
    ORDER BY requested.domain
  LOOP
    INSERT INTO private.sync_streams (user_id, domain)
    VALUES (caller_id, lock_domain)
    ON CONFLICT (user_id, domain) DO NOTHING;

    PERFORM 1
    FROM private.sync_streams AS stream
    WHERE stream.user_id = caller_id
      AND stream.domain = lock_domain
    FOR UPDATE;
  END LOOP;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) WITH ORDINALITY
      AS ordered_item(item, ordinal)
    ORDER BY ordinal
  LOOP
    operation_results := operation_results || pg_catalog.jsonb_build_array(
      private.saker_sync_apply_operation(
        caller_id,
        request_id,
        client_version,
        operation,
        server_time
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', request_id,
    'request_status', 'accepted',
    'server_time', server_time,
    'operation_results', operation_results
  );
END;
$function$;

-- D4-05: public.user_progression_states is empty on live (0 rows checked 2026-12-05), and no
-- function, policy, view, publication or foreign key names it; only its own two triggers.
-- Deploy order: release the website build whose data export and generated types no longer
-- name the table, then apply this migration, then regenerate the website schema snapshot.
DROP TABLE IF EXISTS public.user_progression_states;
DROP FUNCTION IF EXISTS private.set_user_progression_states_updated_at();

DO $r4check$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid IN ('public.saker_sync_pull(uuid,text,integer,bigint,bigint,integer)'::regprocedure,
                     'private.saker_sync_pull_impl(uuid,text,integer,bigint,bigint,integer)'::regprocedure)
       AND EXISTS (SELECT 1 FROM unnest(p.proconfig) AS c WHERE c LIKE 'lock_timeout=%')
  ) OR NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = 'private.saker_sync_push_impl(jsonb)'::regprocedure
       AND 'lock_timeout=3s' = ANY (p.proconfig)
  ) THEN
    RAISE EXCEPTION 'round 4: unexpected lock_timeout settings';
  END IF;
END;
$r4check$;

-- =============================================================================================
-- Round 5 (fifth review, owner-approved)
-- =============================================================================================

-- DBF5-02 / D5-01: one order for the table barriers. Every function that takes LOCK TABLE
-- on these tables takes the ones it needs in this order (the order of
-- private.saker_sync_push_impl), each table once at its own place and in the strongest mode
-- it needs there, so two callers can never wait on each other's barriers in a cycle.
-- The check at the end of this migration and supabase/tests/security_hardening_round5_test.sql
-- read every LOCK TABLE in public and private against this list.
CREATE OR REPLACE FUNCTION private.saker_table_barrier_order()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT ARRAY[
    -- nutrition (push: nutrition entities)
    'food_logs', 'fasting_sessions', 'recipes', 'custom_foods', 'library_favorites',
    'nutrition_goal_plans', 'nutrition_checkins', 'nutrition_goal_preferences',
    'tdee_excluded_days', 'recipe_ingredients', 'nutrition_goal_targets',
    -- weight, water
    'weight_logs', 'water_logs',
    -- custom exercises, routines
    'user_exercises', 'routines', 'routine_exercises', 'routine_sets',
    -- planner and recovery (planned_workouts and health_activities EXCLUSIVE for the planner)
    'training_programs', 'planned_workouts', 'planned_workout_exercises', 'planned_workout_sets',
    'planned_workout_steps', 'planned_recovery_sessions', 'recovery_sessions', 'health_activities',
    -- workouts
    'workouts', 'workout_exercises', 'exercise_sets',
    -- health summaries (the push takes this one last)
    'health_daily_summaries'
  ]::text[];
$function$;
REVOKE ALL ON FUNCTION private.saker_table_barrier_order() FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.saker_table_barrier_order() IS
  'Canonical LOCK TABLE order (the sync push order). Every barrier-taking function follows it (round 5, DBF5-02).';

-- The order violations of one function: LOCK TABLE targets read in text order (comments
-- removed), with a call of private.saker_planner_lock_tables() standing for its tables.
-- A table already taken may be named again (a weaker or equal re-lock); a new table must
-- come after every table taken before it. Unknown tables are reported too.
CREATE OR REPLACE FUNCTION private.saker_lock_order_violations(p_function regprocedure)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  canonical text[] := private.saker_table_barrier_order();
  src text;
  planner_src text;
  m text[];
  tables text[] := '{}';
  t text;
  seen text[] := '{}';
  idx integer;
  max_idx integer := 0;
  problems text[] := '{}';
  pattern constant text :=
    '\mlock\s+table\s+(?:only\s+)?([a-z0-9_."\s,]+?)\s+in\s+[a-z ]+?\s+mode|\m(saker_planner_lock_tables)\s*\(\s*\)';
BEGIN
  SELECT pg_catalog.regexp_replace(p.prosrc, '--[^\n]*', '', 'g') INTO src
    FROM pg_catalog.pg_proc AS p WHERE p.oid = p_function;
  SELECT pg_catalog.regexp_replace(p.prosrc, '--[^\n]*', '', 'g') INTO planner_src
    FROM pg_catalog.pg_proc AS p WHERE p.oid = 'private.saker_planner_lock_tables()'::regprocedure;
  FOR m IN SELECT pg_catalog.regexp_matches(pg_catalog.lower(src), pattern, 'g') LOOP
    IF m[2] IS NOT NULL AND p_function <> 'private.saker_planner_lock_tables()'::regprocedure THEN
      tables := tables || private.saker_lock_order_tables(planner_src);
    ELSIF m[1] IS NOT NULL THEN
      tables := tables || private.saker_lock_order_tables('lock' || ' table ' || m[1] || ' in share mode');
    END IF;
  END LOOP;
  FOREACH t IN ARRAY tables LOOP
    idx := pg_catalog.array_position(canonical, t);
    IF idx IS NULL THEN
      problems := problems || ('unknown table ' || t);
    ELSIF t = ANY (seen) THEN
      CONTINUE;
    ELSIF idx < max_idx THEN
      problems := problems || (t || ' after ' || canonical[max_idx]);
    ELSE
      max_idx := idx;
    END IF;
    seen := seen || t;
  END LOOP;
  RETURN problems;
END;
$function$;

-- The tables of every LOCK TABLE statement in a source text, in order, without schema or
-- quotes.
CREATE OR REPLACE FUNCTION private.saker_lock_order_tables(p_src text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(pg_catalog.array_agg(
           pg_catalog.regexp_replace(pg_catalog.regexp_replace(tbl, '[\s"]', '', 'g'), '^public\.', '')
           ORDER BY stmt_no, tbl_no), '{}')
    FROM pg_catalog.regexp_matches(pg_catalog.lower(p_src),
           '\mlock\s+table\s+(?:only\s+)?([a-z0-9_."\s,]+?)\s+in\s+[a-z ]+?\s+mode', 'g')
           WITH ORDINALITY AS s(m, stmt_no)
   CROSS JOIN LATERAL pg_catalog.unnest(pg_catalog.string_to_array(s.m[1], ','))
           WITH ORDINALITY AS t(tbl, tbl_no);
$function$;
REVOKE ALL ON FUNCTION private.saker_lock_order_tables(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.saker_lock_order_violations(regprocedure) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.saker_planner_lock_tables()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
BEGIN
  -- Round 5 (DBF5-02): canonical barrier order (private.saker_table_barrier_order()).
  LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
  LOCK TABLE public.planned_workout_exercises,public.planned_workout_sets,public.planned_workout_steps,
    public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.health_activities IN EXCLUSIVE MODE;
  LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_change_lock(p_user uuid, p_domains text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
DECLARE stream text; training boolean:=p_domains&&ARRAY['workouts','planner','programs','recovery'];
BEGIN
  IF p_domains IS NULL OR cardinality(p_domains)=0 OR EXISTS(SELECT 1 FROM unnest(p_domains) d WHERE private.saker_ai_change_scopes(d) IS NULL) THEN
    RAISE EXCEPTION 'Invalid change domains.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(p_user);
  IF p_domains&&ARRAY['nutrition','programs'] THEN
    LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,public.library_favorites,public.nutrition_goal_plans,
      public.nutrition_checkins,public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF 'weight'=ANY(p_domains) THEN LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF 'water'=ANY(p_domains) THEN LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF p_domains&&ARRAY['workouts','programs'] THEN LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN
    -- Round 5 (DBF5-02): canonical barrier order; the program planner's EXCLUSIVE locks
    -- are taken at the table's own place in that order.
    LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
    IF 'programs'=ANY(p_domains) THEN LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE; END IF;
    LOCK TABLE public.planned_workouts,public.planned_workout_exercises,public.planned_workout_sets,
      public.planned_workout_steps,public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;
    IF 'programs'=ANY(p_domains) THEN LOCK TABLE public.health_activities IN EXCLUSIVE MODE; END IF;
    LOCK TABLE public.health_activities IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  FOR stream IN SELECT DISTINCT s FROM unnest(p_domains) d CROSS JOIN LATERAL unnest(CASE d
      WHEN 'weight' THEN ARRAY['weight','weight_goals'] WHEN 'water' THEN ARRAY['water'] WHEN 'nutrition' THEN ARRAY['nutrition']
      WHEN 'workouts' THEN ARRAY['custom_exercises','routines','workout','workouts']
      WHEN 'programs' THEN ARRAY['nutrition','planner','workout','workouts']
      ELSE ARRAY['planner','workout','workouts'] END) s ORDER BY 1 LOOP
    INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,stream) ON CONFLICT (user_id,domain) DO NOTHING;
    PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain=stream FOR UPDATE;
  END LOOP;
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_sync_reconcile_workout_plan_impl(p_workout_sync_id uuid, p_server_version bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '3s'
AS $function$
DECLARE caller_id uuid := private.saker_sync_require_caller(); workout public.workouts%ROWTYPE;
  version bigint; result jsonb;
BEGIN
  IF caller_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users WHERE id=caller_id AND NOT coalesce(is_anonymous,false)
  ) THEN RAISE EXCEPTION 'Authentication required.' USING ERRCODE='42501'; END IF;
  IF p_workout_sync_id IS NULL OR p_server_version IS NULL OR p_server_version < 1 THEN
    RAISE EXCEPTION 'Invalid acknowledged workout revision.' USING ERRCODE='22023';
  END IF;
  -- Same table-before-stream order as workout pushes and legacy completion.
  -- Round 5 (DBF5-02): tables in the canonical barrier order.
  LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.routines, public.routine_exercises, public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
  LOCK TABLE public.workouts, public.workout_exercises, public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
  SELECT * INTO workout FROM public.workouts WHERE user_id=caller_id AND sync_id=p_workout_sync_id;
  SELECT server_version INTO version FROM private.sync_entities
    WHERE user_id=caller_id AND domain='workout' AND entity_type='workout' AND entity_id=p_workout_sync_id;
  IF workout.id IS NULL OR version IS DISTINCT FROM p_server_version THEN
    RETURN jsonb_build_object('status','stale');
  END IF;
  IF workout.planned_workout_id IS NULL THEN
    RETURN jsonb_build_object('status','not_applicable');
  END IF;
  IF EXISTS (SELECT 1 FROM public.planned_workouts WHERE id=workout.planned_workout_id
    AND user_id=caller_id AND is_completed AND completed_workout_id=workout.id) THEN
    RETURN jsonb_build_object('status','complete');
  END IF;
  BEGIN
    result := public.complete_planned_workout(workout.planned_workout_id, workout.id, NULL);
  EXCEPTION WHEN raise_exception OR unique_violation THEN
    -- Business conflicts never undo an already acknowledged workout. The
    -- caller shows a planner action item; unexpected database failures escape.
    RETURN jsonb_build_object('status','blocked');
  END;
  IF result->>'is_completed' IS DISTINCT FROM 'true'
    OR (result->>'completed_workout_id')::bigint IS DISTINCT FROM workout.id THEN
    RAISE EXCEPTION 'Planner completion returned inconsistent state.' USING ERRCODE='23514';
  END IF;
  RETURN jsonb_build_object('status','complete');
END;
$function$;

CREATE OR REPLACE FUNCTION private.publish_builder_plan_for_user(p_user uuid, p_request_id uuid, p_payload jsonb, p_identity uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
 SET lock_timeout TO '3s'
AS $function$
<<builder_write>>
DECLARE owner uuid:=p_user; receipt private.web_builder_receipts%ROWTYPE;
  program public.training_programs%ROWTYPE; session public.plan_sessions%ROWTYPE;
  entry jsonb; row_data jsonb; snapshot jsonb; materialized jsonb; item jsonb; effect jsonb;
  plan_id bigint; session_id bigint; touched_ids bigint[]:='{}'; session_ids bigint[]:='{}';
  identities jsonb:='{}'; result jsonb; touched jsonb; nutrition_touched jsonb; nutrition_id bigint;
  nutrition public.nutrition_goal_targets%ROWTYPE; timezone_name text; sort_index integer:=0;
  digest text:=md5(p_payload::text); start_date date; publish_mode text:=p_payload->>'mode';
BEGIN
  IF NOT private.saker_write_authorized(owner) THEN RAISE EXCEPTION 'First-party authentication required.' USING ERRCODE='42501'; END IF;
  IF p_request_id IS NULL OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>5000000
    OR publish_mode IS NULL OR publish_mode NOT IN ('create_new','update_current') OR p_payload->>'name' IS NULL OR char_length(trim(p_payload->>'name')) NOT BETWEEN 1 AND 200
    OR char_length(coalesce(p_payload->>'description',''))>1000 OR jsonb_typeof(p_payload->'sessions') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_payload->'phase_schedule') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_payload->'sessions') NOT BETWEEN 1 AND 10000
    OR (SELECT count(*)<>count(DISTINCT value->>'client_id') FROM jsonb_array_elements(p_payload->'sessions'))
    OR (p_identity IS NOT NULL AND publish_mode<>'create_new') THEN
    RAISE EXCEPTION 'Invalid Builder request.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(owner);
  -- Round 5 (DBF5-02): the nutrition tables come first in the canonical barrier order.
  LOCK TABLE public.nutrition_goal_plans,public.nutrition_goal_preferences,public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  PERFORM private.saker_planner_lock_tables();
  INSERT INTO private.sync_streams(user_id,domain) VALUES(owner,'planner'),(owner,'workout'),(owner,'nutrition') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=owner AND domain IN ('planner','workout','nutrition') ORDER BY domain FOR UPDATE;
  SELECT * INTO receipt FROM private.web_builder_receipts WHERE user_id=owner AND request_id=p_request_id;
  IF FOUND THEN
    IF receipt.kind<>'publish' OR receipt.request_digest<>digest THEN RAISE EXCEPTION 'Request ID already used.' USING ERRCODE='22023'; END IF;
    RETURN receipt.result;
  END IF;
  IF publish_mode='update_current' THEN
    SELECT * INTO program FROM public.training_programs WHERE id=(p_payload->>'loaded_program_id')::bigint AND user_id=owner AND is_active FOR UPDATE;
    IF NOT FOUND OR p_payload->>'expected_revision' IS NULL
      OR private.web_builder_revision(owner,program.id) IS DISTINCT FROM p_payload->>'expected_revision' THEN
      RAISE EXCEPTION 'The plan changed. Reload it before updating.' USING ERRCODE='40001'; END IF;
    plan_id:=program.id; start_date:=program.start_date;
  ELSE start_date:=(p_payload->>'start_date')::date;
  END IF;
  IF start_date IS NULL THEN RAISE EXCEPTION 'A valid start date is required.' USING ERRCODE='22023'; END IF;
  INSERT INTO private.planner_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),owner);
  INSERT INTO private.nutrition_sync_write_context(transaction_id,user_id) VALUES(pg_current_xact_id(),owner);
  IF publish_mode='create_new' THEN
    INSERT INTO public.training_programs(user_id,name,description,is_active,start_date,phase_schedule,sync_id)
      VALUES(owner,p_payload->>'name',coalesce(p_payload->>'description',''),false,start_date,p_payload->'phase_schedule',
        coalesce(p_identity,gen_random_uuid())) RETURNING id INTO plan_id;
  ELSE
    UPDATE public.training_programs SET name=p_payload->>'name',description=coalesce(p_payload->>'description',''),phase_schedule=p_payload->'phase_schedule' WHERE id=plan_id;
  END IF;
  FOR entry IN SELECT value FROM jsonb_array_elements(p_payload->'sessions') LOOP
    snapshot:=entry->'snapshot'; PERFORM private.web_builder_validate_snapshot(owner,snapshot);
    session_id:=CASE WHEN publish_mode='update_current' THEN (entry->>'plan_session_id')::bigint ELSE NULL END;
    IF session_id IS NOT NULL AND session_id=ANY(session_ids) THEN
      RAISE EXCEPTION 'Loaded session no longer belongs to this plan.' USING ERRCODE='42501'; END IF;
    -- Explicit ownership comparison avoids trusting any user IDs in the request.
    IF session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.plan_sessions s WHERE s.id=session_id AND s.plan_id=builder_write.plan_id) THEN
      RAISE EXCEPTION 'Loaded session not owned.' USING ERRCODE='42501'; END IF;
    row_data:=jsonb_build_object('plan_id',plan_id,'relative_day',entry->'relative_day','week_index',entry->'week_index',
      'phase',entry->'phase','scheduled_label',entry->'scheduled_label','source_template_id',snapshot->'provenance'->'sourceTemplateId',
      'source_template_version_id',snapshot->'provenance'->'sourceTemplateVersionId','session_type_key',snapshot->'sessionTypeKey',
      'session_type_label',snapshot->'sessionTypeLabel','session_snapshot',snapshot,'is_detached',snapshot->'provenance'->'isDetached',
      'detached_from_template_at',CASE WHEN (snapshot->'provenance'->>'isDetached')::boolean THEN clock_timestamp() ELSE NULL END,
      'detached_from_template_version_id',snapshot->'provenance'->'detachedFromTemplateVersionId');
    session:=jsonb_populate_record(NULL::public.plan_sessions,row_data);
    IF session.relative_day IS NULL OR session.week_index IS NULL OR session.relative_day NOT BETWEEN 1 AND 1400 OR session.week_index NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'Invalid session day/week.' USING ERRCODE='22023'; END IF;
    IF session_id IS NULL THEN
      INSERT INTO public.plan_sessions(plan_id,relative_day,week_index,phase,scheduled_label,source_template_id,source_template_version_id,
        session_type_key,session_type_label,session_snapshot,is_detached,detached_from_template_at,detached_from_template_version_id)
      VALUES(plan_id,session.relative_day,session.week_index,session.phase,session.scheduled_label,session.source_template_id,session.source_template_version_id,
        session.session_type_key,session.session_type_label,snapshot,session.is_detached,session.detached_from_template_at,session.detached_from_template_version_id) RETURNING id INTO session_id;
    ELSE
      UPDATE public.plan_sessions SET relative_day=session.relative_day,week_index=session.week_index,phase=session.phase,scheduled_label=session.scheduled_label,
        source_template_id=session.source_template_id,source_template_version_id=session.source_template_version_id,session_type_key=session.session_type_key,
        session_type_label=session.session_type_label,session_snapshot=snapshot,is_detached=session.is_detached,
        detached_from_template_at=session.detached_from_template_at,detached_from_template_version_id=session.detached_from_template_version_id WHERE id=session_id;
    END IF;
    session_ids:=array_append(session_ids,session_id);
    row_data:=entry->'workout'||jsonb_build_object('program_id',plan_id,'sort_order',sort_index,
      'scheduled_date',start_date+session.relative_day-1,'day_of_week',extract(isodow FROM start_date+session.relative_day-1)::integer-1,
      'builder_session_type_key',session.session_type_key,'builder_session_type_label',session.session_type_label,
      'source_template_id',session.source_template_id,'source_template_version_id',session.source_template_version_id,'session_snapshot',snapshot,
      'steps',coalesce(entry->'steps','[]'),'exercises',coalesce(entry->'exercises','[]'));
    materialized:=private.web_builder_materialize(owner,session_id,row_data,private.saker_change_derived_uuid(p_identity,'session:'||sort_index));
    touched_ids:=array_append(touched_ids,(materialized->>'id')::bigint);
    identities:=identities||jsonb_build_object(entry->>'client_id',jsonb_build_object('originalPlanSessionId',session_id,'originalPlannedWorkoutId',materialized->'id'));
    sort_index:=sort_index+1;
  END LOOP;
  UPDATE public.planned_workouts SET is_current=false,superseded_at=clock_timestamp()
    WHERE user_id=owner AND program_id=plan_id AND is_current AND NOT id=ANY(touched_ids);
  IF p_payload->'nutrition_targets' IS NOT NULL AND p_payload->'nutrition_targets'<>'null'::jsonb THEN
    IF jsonb_typeof(p_payload->'nutrition_targets')<>'array' OR jsonb_array_length(p_payload->'nutrition_targets')>1400 THEN
      RAISE EXCEPTION 'Invalid nutrition targets.' USING ERRCODE='22023'; END IF;
    SELECT timezone INTO timezone_name FROM public.user_profiles WHERE id=owner;
    IF timezone_name IS NULL OR NOT EXISTS(SELECT 1 FROM private.timezone_names WHERE name=timezone_name) THEN timezone_name:='UTC'; END IF;
    SELECT id INTO nutrition_id FROM public.nutrition_goal_plans WHERE user_id=owner AND is_active AND mode IN ('builder_static','builder_dynamic') ORDER BY id DESC LIMIT 1;
    IF jsonb_array_length(p_payload->'nutrition_targets')=0 THEN
      UPDATE public.nutrition_goal_plans SET is_active=false WHERE user_id=owner AND is_active AND mode IN ('builder_static','builder_dynamic');
    ELSE
      UPDATE public.nutrition_goal_plans SET is_active=false WHERE user_id=owner AND is_active AND (nutrition_id IS NULL OR id<>nutrition_id);
      IF nutrition_id IS NULL THEN
        INSERT INTO public.nutrition_goal_plans(user_id,mode,goal_direction,goal_pace,is_active,same_every_day,start_date,timezone,sync_id)
          VALUES(owner,'builder_static','maintain','moderate',true,false,start_date,timezone_name,
            coalesce(private.saker_change_derived_uuid(p_identity,'nutrition'),gen_random_uuid())) RETURNING id INTO nutrition_id;
      ELSE
        UPDATE public.nutrition_goal_plans SET start_date=builder_write.start_date,timezone=timezone_name,same_every_day=false WHERE id=nutrition_id;
        DELETE FROM public.nutrition_goal_targets t WHERE t.plan_id=nutrition_id AND t.user_id=owner;
      END IF;
      UPDATE public.nutrition_goal_plans SET mode=CASE WHEN EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'nutrition_targets') t WHERE t->>'tdee_offset_kcal' IS NOT NULL) THEN 'builder_dynamic' ELSE 'builder_static' END WHERE id=nutrition_id;
      FOR item IN SELECT value FROM jsonb_array_elements(p_payload->'nutrition_targets') LOOP
        nutrition:=jsonb_populate_record(NULL::public.nutrition_goal_targets,item);
        IF nutrition.day_index NOT BETWEEN 0 AND 1399 THEN RAISE EXCEPTION 'Invalid nutrition day.' USING ERRCODE='22023'; END IF;
        INSERT INTO public.nutrition_goal_targets(plan_id,user_id,day_index,calorie_target,protein_g,carbs_g,fat_g,tdee_offset_kcal,protein_multiplier_bw,carb_percentage)
          VALUES(nutrition_id,owner,nutrition.day_index,nutrition.calorie_target,nutrition.protein_g,nutrition.carbs_g,nutrition.fat_g,nutrition.tdee_offset_kcal,nutrition.protein_multiplier_bw,nutrition.carb_percentage);
      END LOOP;
    END IF;
  END IF;
  UPDATE public.training_programs SET is_active=false WHERE user_id=owner AND is_active AND id<>plan_id;
  UPDATE public.training_programs SET is_active=true WHERE id=plan_id AND user_id=owner;
  DELETE FROM private.planner_sync_write_context WHERE transaction_id=pg_current_xact_id() RETURNING planner_sync_write_context.touched INTO touched;
  FOR effect IN SELECT DISTINCT value FROM jsonb_array_elements(touched) ORDER BY value LOOP
    PERFORM private.saker_planner_capture(owner,effect->>'entity_type',(effect->>'entity_id')::uuid,true);
  END LOOP;
  DELETE FROM private.nutrition_sync_write_context WHERE transaction_id=pg_current_xact_id() RETURNING nutrition_sync_write_context.touched INTO nutrition_touched;
  FOR effect IN SELECT DISTINCT value FROM jsonb_array_elements(nutrition_touched) ORDER BY value LOOP
    PERFORM private.saker_nutrition_capture(owner,effect->>'entity_type',(effect->>'entity_id')::uuid,true);
  END LOOP;
  result:=jsonb_build_object('status','saved','programId',plan_id,'revision',private.web_builder_revision(owner,plan_id),'sessionIdentityByClientId',identities);
  INSERT INTO private.web_builder_receipts(user_id,request_id,kind,request_digest,result) VALUES(owner,p_request_id,'publish',digest,result);
  RETURN result;
END; $function$;

-- DBF5-03: Passport entries for other viewers (definition otherwise the live one).
CREATE OR REPLACE FUNCTION public.get_safe_passport_entries(p_target_user_id uuid, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, user_id uuid, event_instance_id uuid, sport_key text, metrics_type text, metrics_payload jsonb, official_time_seconds integer, is_pinned_highlight boolean, pin_order smallint, verification_status text, passport_media jsonb, created_at timestamp with time zone, updated_at timestamp with time zone, event_instance jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _vis RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Intended future consumer behavior:
  --   * cross-user passport/profile reads should switch to this RPC
  --   * owner self-edit/update flows should continue using the owner-only table
  --     path or write RPCs until the dedicated cutover batch lands
  --   * metadata_payload, proof fields, verification notes, deleted state, and
  --     custom-instance ownership internals stay server-private here
  IF NOT public._can_see_user(_caller, p_target_user_id)
     OR NOT public._can_see_section(_caller, p_target_user_id, 'show_hardware') THEN
    RETURN;
  END IF;

  -- Round 5 (DBF5-03): finish times and results follow share_run_performances (lift
  -- numbers for powerlifting) with athlete_stats_visibility; the owner sees everything.
  -- metrics_payload keeps its keys (the app requires an object), values NULL.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(_caller, p_target_user_id);

  RETURN QUERY
  SELECT
    uep.id,
    uep.user_id,
    uep.event_instance_id,
    uep.sport_key,
    uep.metrics_type,
    CASE WHEN private.saker_passport_results_visible(uep.metrics_type, _vis.run_performances, _vis.lifts)
         THEN uep.metrics_payload
         ELSE private.saker_jsonb_null_values(uep.metrics_payload) END,
    CASE WHEN private.saker_passport_results_visible(uep.metrics_type, _vis.run_performances, _vis.lifts)
         THEN uep.official_time_seconds END,
    uep.is_pinned_highlight,
    uep.pin_order,
    uep.verification_status,
    public.build_private_media_reference(
      uep.passport_image_storage_path,
      NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
    ) AS passport_media,
    uep.created_at,
    uep.updated_at,
    jsonb_strip_nulls(
      jsonb_build_object(
        'id', ei.id,
        'official_event_id', ei.official_event_id,
        'name', ei.name,
        'date', ei.date,
        'sport_key', ei.sport_key,
        'location_string', ei.location_string,
        'canonical_distance_meters', COALESCE(
          ei.canonical_distance_meters,
          oe.canonical_distance_meters
        ),
        'start_at_utc', COALESCE(ei.start_at_utc, oe.start_at_utc),
        'timezone_name', COALESCE(ei.timezone_name, oe.timezone_name),
        'latitude', COALESCE(ei.latitude, oe.latitude),
        'longitude', COALESCE(ei.longitude, oe.longitude),
        'official_event', CASE
          WHEN oe.id IS NULL THEN NULL
          ELSE jsonb_strip_nulls(
            jsonb_build_object(
              'id', oe.id,
              'name', oe.name,
              'date', oe.date,
              'sport_key', oe.sport_key,
              'location', oe.location,
              'distance_category', oe.distance_category,
              'official_svg_url', oe.official_svg_url,
              'canonical_distance_meters', oe.canonical_distance_meters,
              'start_at_utc', oe.start_at_utc,
              'timezone_name', oe.timezone_name,
              'latitude', oe.latitude,
              'longitude', oe.longitude,
              'is_published', oe.is_published
            )
          )
        END,
        'sport_type', jsonb_strip_nulls(
          jsonb_build_object(
            'key', st.key,
            'display_name', st.display_name,
            'category', st.category,
            'metrics_type', st.metrics_type,
            'default_svg_asset', st.default_svg_asset,
            'is_active', st.is_active
          )
        )
      )
    ) AS event_instance
    FROM public.user_event_participations uep
    JOIN public.event_instances ei
      ON ei.id = uep.event_instance_id
    LEFT JOIN public.official_events oe
      ON oe.id = ei.official_event_id
    LEFT JOIN public.sport_types st
      ON st.key = COALESCE(ei.sport_key, uep.sport_key)
   WHERE uep.user_id = p_target_user_id
     AND uep.deleted_at IS NULL
   ORDER BY uep.created_at DESC, uep.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
END;
$function$;

-- DBF5-05: arena_can_read_event (policy "arena events readable by visibility or access")
-- already serves public_listed events, with the block and hidden-owner checks of the RPCs.
-- This older policy bypassed both. anon has no SELECT grant on the table.
DROP POLICY IF EXISTS arena_events_select_public ON public.arena_events;

-- W5-02: the website's "Download all my data" reads the caller's own social rows here
-- (the tables have no SELECT grant for clients). Moderator identities and reviewer notes
-- are left out; a report's snapshot of someone else's content is left out.
CREATE OR REPLACE FUNCTION public.export_my_social_data()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'user_posts', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p)
               - ARRAY['moderation_hidden_by_user_id', 'moderation_restored_by_user_id']
               ORDER BY p.id)
        FROM public.user_posts AS p WHERE p.user_id = caller), '[]'::jsonb),
    'post_comments', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(c)
               - ARRAY['moderation_hidden_by_user_id', 'moderation_restored_by_user_id']
               ORDER BY c.id)
        FROM public.post_comments AS c WHERE c.user_id = caller), '[]'::jsonb),
    'post_likes', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) ORDER BY l.id)
        FROM public.post_likes AS l WHERE l.user_id = caller), '[]'::jsonb),
    'comment_likes', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) ORDER BY l.id)
        FROM public.comment_likes AS l WHERE l.user_id = caller), '[]'::jsonb),
    'content_reports', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', r.id, 'target_type', r.target_type, 'target_id', r.target_id,
               'reason', r.reason, 'reporter_note', r.reporter_note, 'status', r.status,
               'resolution_code', r.resolution_code, 'resolved_at', r.resolved_at,
               'created_at', r.created_at, 'updated_at', r.updated_at)
               ORDER BY r.id)
        FROM public.content_reports AS r WHERE r.reporter_user_id = caller), '[]'::jsonb),
    'social_account_moderation', COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m)
               - ARRAY['suspended_by_user_id', 'lifted_by_user_id']
               ORDER BY m.user_id)
        FROM public.social_account_moderation AS m WHERE m.user_id = caller), '[]'::jsonb)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.export_my_social_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_social_data() TO authenticated;
COMMENT ON FUNCTION public.export_my_social_data() IS
  'The caller''s own posts, comments, likes, filed reports and moderation status, keyed by table (website data export, W5-02).';

-- DBF5-02 check: every function in public and private that takes LOCK TABLE follows the
-- canonical order.
DO $r5check$
DECLARE
  r record;
  bad text := '';
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig, private.saker_lock_order_violations(p.oid::regprocedure) AS v
      FROM pg_catalog.pg_proc AS p
     WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace)
       AND p.prosrc ~* '\mlock\s+table'
  LOOP
    IF cardinality(r.v) > 0 THEN
      bad := bad || r.sig::text || ': ' || array_to_string(r.v, ', ') || '; ';
    END IF;
  END LOOP;
  IF bad <> '' THEN
    RAISE EXCEPTION 'DBF5-02: table barrier order: %', bad;
  END IF;
END;
$r5check$;

NOTIFY pgrst, 'reload schema';


COMMIT;
