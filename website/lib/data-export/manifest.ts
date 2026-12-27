/**
 * What "Download all my data" contains: every table that holds rows belonging
 * to the signed-in account, how each is found, and what is left out and why.
 *
 * Rows are read with the person's own session, so row-level security applies
 * on top of the owner filter: the export can never contain another account's
 * rows. A child table without its own owner column (exercise sets, routine
 * sets, recipe ingredients...) is read through the ids of its owned parent.
 */
import type { TableName } from "../supabase/typed.ts";

export type ExportSource =
  /** Rows whose `owner` column is the account id. */
  | { table: TableName; owner: string; order: string; columns?: string; pageSize?: number }
  /**
   * Rows the person's session cannot select directly (no table grant), read
   * through the database function named in `via`, which returns only the
   * caller's own rows keyed by table name. `owner` and `columns` still apply:
   * a row for another account fails the section, other columns are dropped.
   */
  | { table: TableName; via: typeof SOCIAL_EXPORT_FUNCTION; owner: string; order: string; columns?: string }
  /**
   * A section of `export_my_account_data()`: the caller's own rows from tables
   * named in `reads`, which their session cannot select. `table` is the
   * section's name in the file, and every row carries the account id as `owner`.
   */
  | { table: string; via: typeof ACCOUNT_EXPORT_FUNCTION; owner: "user_id"; reads: readonly string[] }
  /** Rows whose `key` column points at rows of an owned parent table already exported. */
  | { table: TableName; parent: TableName; key: string; parentKey?: string; order: string; columns?: string };

export const EXPORT_FORMAT = "saker-data-export";
/** `public.export_my_social_data()`: the caller's own social rows (auth.uid()), keyed by table name. */
export const SOCIAL_EXPORT_FUNCTION = "export_my_social_data";
/** `public.export_my_account_data()`: the caller's own rows of tables without a grant, keyed by section. */
export const ACCOUNT_EXPORT_FUNCTION = "export_my_account_data";
export const EXPORT_FORMAT_VERSION = 1;

export const EXPORT_SOURCES: readonly ExportSource[] = [
  // Account and settings
  { table: "user_profiles", owner: "id", order: "id" },
  { table: "profiles", owner: "id", order: "id" },
  { table: "user_settings", owner: "user_id", order: "id" },
  { table: "user_privacy_settings", owner: "user_id", order: "user_id" },
  { table: "user_roles", owner: "user_id", order: "role" },
  { table: "user_legal_acceptances", owner: "user_id", order: "id" },
  { table: "notifications", owner: "user_id", order: "id" },
  { table: "push_preferences", owner: "user_id", order: "user_id" },
  {
    // The push token is a credential for sending to the phone, and the session has no grant on it.
    table: "push_devices",
    owner: "user_id",
    order: "id",
    columns: "id, user_id, provider, platform, environment, created_at, updated_at, last_success_at, disabled_at, disabled_reason",
  },
  { table: "saker_pro", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.entitlements"] },
  { table: "ai_usage_monthly", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.ai_usage_ledger"] },
  // Access keys: name and last four characters only. The key is stored as a hash, which stays out.
  { table: "access_keys", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.personal_access_keys"] },
  { table: "account_moves", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.account_moves"] },
  // Training log
  { table: "workouts", owner: "user_id", order: "id" },
  { table: "workout_exercises", owner: "user_id", order: "id" },
  { table: "exercise_sets", parent: "workout_exercises", key: "workout_exercise_id", order: "id" },
  { table: "workout_sessions", owner: "user_id", order: "id" },
  { table: "health_activities", owner: "user_id", order: "id" },
  // Heart rate, pace, route and other samples of an activity, and its laps: large rows, so few at a time.
  { table: "health_activity_streams", owner: "user_id", order: "activity_id", pageSize: 20 },
  // Shoes and bikes, and which one each activity used.
  { table: "gear_items", owner: "user_id", order: "id" },
  { table: "activity_gear", owner: "user_id", order: "activity_id" },
  { table: "activity_best_efforts", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.activity_best_efforts"] },
  { table: "health_daily_summaries", owner: "user_id", order: "id" },
  { table: "garmin_daily_metrics", owner: "user_id", order: "calendar_date" },
  { table: "garmin_connection", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.garmin_connections"] },
  { table: "garmin_workouts_sent", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.garmin_workout_pushes"] },
  // Synced activities this account deleted, kept so a re-sync does not bring them back.
  { table: "health_activity_dismissals", owner: "user_id", order: "external_id" },
  { table: "activity_performance_exclusions", owner: "user_id", order: "id" },
  { table: "recovery_sessions", owner: "user_id", order: "id" },
  // Exercises, routines and templates
  { table: "user_exercises", owner: "user_id", order: "id" },
  { table: "library_favorites", owner: "user_id", order: "id" },
  { table: "routines", owner: "user_id", order: "id" },
  { table: "routine_exercises", owner: "user_id", order: "id" },
  { table: "routine_sets", parent: "routine_exercises", key: "routine_exercise_id", order: "id" },
  { table: "templates", owner: "owner_user_id", order: "id" },
  { table: "template_versions", parent: "templates", key: "template_id", order: "id" },
  { table: "user_template_preferences", owner: "user_id", order: "template_id" },
  // Plans
  { table: "training_programs", owner: "user_id", order: "id" },
  { table: "plan_sessions", parent: "training_programs", key: "plan_id", order: "id" },
  { table: "planned_workouts", owner: "user_id", order: "id" },
  { table: "planned_workout_exercises", owner: "user_id", order: "id" },
  { table: "planned_workout_sets", parent: "planned_workout_exercises", key: "planned_workout_exercise_id", order: "id" },
  { table: "planned_workout_steps", owner: "user_id", order: "id" },
  { table: "planned_recovery_sessions", owner: "user_id", order: "id" },
  // Nutrition and body
  { table: "food_logs", owner: "user_id", order: "id" },
  { table: "custom_foods", owner: "user_id", order: "id" },
  { table: "recipes", owner: "user_id", order: "id" },
  { table: "recipe_ingredients", parent: "recipes", key: "recipe_id", order: "id" },
  { table: "recipe_share_links", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.recipe_shares"] },
  { table: "water_logs", owner: "user_id", order: "id" },
  { table: "fasting_sessions", owner: "user_id", order: "id" },
  { table: "nutrition_goal_plans", owner: "user_id", order: "id" },
  { table: "nutrition_goal_targets", owner: "user_id", order: "id" },
  { table: "nutrition_goal_preferences", owner: "user_id", order: "user_id" },
  { table: "nutrition_checkins", owner: "user_id", order: "id" },
  { table: "tdee_history", owner: "user_id", order: "id" },
  { table: "tdee_excluded_days", owner: "user_id", order: "id" },
  { table: "weight_logs", owner: "user_id", order: "id" },
  { table: "weight_goals", owner: "user_id", order: "id" },
  { table: "body_measurements", owner: "user_id", order: "id" },
  { table: "progress_photos", owner: "user_id", order: "id" },
  // Foods this account was the first to add to the shared barcode database.
  { table: "food_cache", owner: "created_by", order: "barcode" },
  { table: "food_flags", owner: "user_id", order: "id" },
  { table: "food_cache_flags", owner: "user_id", order: "id" },
  { table: "food_scan_training_examples", owner: "user_id", order: "id" },
  // Equipment
  { table: "equipment_instances", owner: "owner_user_id", order: "id" },
  { table: "equipment_brands", owner: "user_id", order: "id" },
  { table: "equipment_exercise_links", owner: "user_id", order: "id" },
  { table: "exercise_equipment_defaults", owner: "user_id", order: "id" },
  // Progress, scores and badges (computed from the rows above)
  { table: "user_progression", owner: "user_id", order: "user_id" },
  { table: "xp_events", owner: "user_id", order: "id" },
  { table: "user_badges", owner: "user_id", order: "id" },
  { table: "athlete_records", owner: "user_id", order: "id" },
  { table: "athlete_daily_metrics", owner: "user_id", order: "id" },
  { table: "athlete_attribute_snapshots", owner: "user_id", order: "id" },
  { table: "athlete_trial_previews", owner: "user_id", order: "id" },
  { table: "activity_performance_efforts", owner: "user_id", order: "id" },
  { table: "user_event_participations", owner: "user_id", order: "id" },
  // Event entries this account created (row-level security limits the rest to its own).
  { table: "event_instances", owner: "created_by_user_id", order: "id" },
  { table: "saved_races", owner: "user_id", order: "race_id" },
  { table: "race_share_links", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.event_share_tokens"] },
  { table: "medal_requests", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.medal_requests"] },
  { table: "passport_rejections", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.passport_rejections"] },
  // Finish-line codes for small races. The code itself stays out: whoever has it can claim the medal.
  {
    table: "race_day_kits",
    owner: "host_id",
    order: "id",
    columns: "id, host_id, race_id, organizer, note, expected_finishers, status, created_at, decided_at",
  },
  { table: "race_day_claims", owner: "user_id", order: "kit_id" },
  { table: "challenge_participants", owner: "user_id", order: "period_start, challenge_id" },
  // Clubs: the ones this account made or joined, and what it wrote there.
  { table: "clubs_created", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.clubs"] },
  { table: "club_memberships", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_members"] },
  { table: "club_posts", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_posts"] },
  { table: "club_join_requests", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_join_requests"] },
  { table: "club_challenges_created", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_challenges"] },
  { table: "club_expeditions_started", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_expeditions"] },
  { table: "club_expeditions_finished", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.club_expedition_finishers"] },
  { table: "club_expedition_distance_monthly", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.club_expedition_months"] },
  // Help with a training plan: the owner gets the whole suggestion, the helper only their note and the answer.
  { table: "plan_help", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.plan_helpers"] },
  { table: "plan_suggestions_received", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.plan_suggestions"] },
  { table: "plan_suggestions_sent", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["public.plan_suggestions"] },
  // Social: what this account wrote, liked, followed, blocked or muted. Posts,
  // comments, likes, reports and moderation status have no table grant for
  // the person's session, so they come from SOCIAL_EXPORT_FUNCTION.
  { table: "user_posts", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "id" },
  // The interactive map on a post, as others may see it.
  { table: "post_routes", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["private.post_routes"] },
  { table: "post_comments", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "id" },
  { table: "post_likes", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "id" },
  { table: "comment_likes", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "id" },
  { table: "user_follows", owner: "follower_id", order: "id" },
  { table: "user_blocks", owner: "blocker_id", order: "id" },
  { table: "user_mutes", owner: "muter_id", order: "muted_id" },
  {
    // The reported item's snapshot is someone else's content; it stays out.
    table: "content_reports",
    via: SOCIAL_EXPORT_FUNCTION,
    owner: "reporter_user_id",
    order: "id",
    columns: "id, target_type, target_id, reason, reporter_note, status, resolution_code, resolved_at, created_at, updated_at",
  },
  { table: "social_account_moderation", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "user_id" },
  // People and clubs on other Saker servers.
  { table: "following_on_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.following"] },
  { table: "likes_on_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.reactions"] },
  { table: "comments_on_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.comment_outbox"] },
  { table: "blocked_on_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.blocked_people"] },
  { table: "clubs_on_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.club_memberships"] },
  { table: "reports_about_other_servers", via: ACCOUNT_EXPORT_FUNCTION, owner: "user_id", reads: ["saker_fed.reports"] },
  // Arena (hidden today)
  { table: "arena_event_entries", owner: "user_id", order: "id" },
  { table: "arena_event_results", owner: "user_id", order: "id" },
  { table: "arena_room_participants", owner: "user_id", order: "id" },
  { table: "arena_session_summaries", owner: "user_id", order: "id" },
  { table: "arena_rooms", owner: "owner_user_id", order: "id" },
  { table: "arena_event_host_grants", owner: "user_id", order: "id" },
  // Events this account owns (row-level security limits the rest to its own).
  { table: "arena_events", owner: "owner_user_id", order: "id" },
];

/** Left out on purpose, so the export can say so instead of silently omitting them. */
export const EXPORT_EXCLUSIONS: readonly { what: string; why: string }[] = [
  { what: "Photo files, when you download the data without photos", why: "Rows that use a photo keep its address. The download with photos adds the files themselves." },
  { what: "Who follows you", why: "Those rows belong to the other person's account. Who you follow is included." },
  { what: "Comments and likes others left on your posts", why: "They belong to the people who wrote them." },
  { what: "Club bans, club member lists and moderators' logs", why: "They describe other people, or decisions the club's owner or Saker made. Clubs you made or joined and what you wrote there are included." },
  { what: "Sign-in records, AI assistant connections and security logs", why: "They are kept by the sign-in and connection services, not with your training data." },
  { what: "Secrets", why: "The secret part of your access keys and the codes on race-day kits could be misused by anyone who gets this file. Their names and dates are included." },
  { what: "Purchase references", why: "The store and RevenueCat hold them. Whether you have Saker Pro, until when and from which store is included." },
  { what: "Working copies", why: "Sync state, caches, queues and rate limits repeat or count what is already in the file." },
];

const OTHERS = "about other people or moderation; see EXPORT_EXCLUSIONS";
const WORKING = "sync state, receipt, queue, cache or counter; repeats or counts exported rows";
const SECURITY = "sign-in, connection, billing or security record; see EXPORT_EXCLUSIONS";
const UNUSED = "part of the earlier self-hosting design; the app and this website do not use it";

/**
 * Every table that names a person but is not in the export, with the reason.
 * A key ending in `*` covers every table that starts with it. The test fails
 * when a table with a person's id is neither exported nor listed here, so a
 * new feature's data cannot be forgotten.
 */
export const TABLES_NOT_EXPORTED: Readonly<Record<string, string>> = {
  "public.account_deletion_requests": SECURITY,
  "public.admin_audit_logs": OTHERS,
  "public.club_audit_log": OTHERS,
  "public.club_bans": OTHERS,
  "public.food_log_client_requests": WORKING,
  "public.food_log_rate_limit_events": WORKING,
  "public.internal_feature_access": "Saker's own switch for testers",
  "public.moderation_action_log": OTHERS,
  "private.account_move_usage": WORKING,
  "private.ai_change_context": WORKING,
  "private.ai_connections": SECURITY,
  "private.ai_plan_previews": "short-lived previews of an assistant's changes; an applied change is in the plan itself",
  "private.ai_reservations": WORKING,
  "private.ai_user_daily_spend": "the monthly totals are exported",
  "private.badge_progress": "computed from exported rows; earned badges are exported",
  "private.billing_customers": SECURITY,
  "private.billing_webhook_events": SECURITY,
  "private.club_mutes": OTHERS,
  "private.club_progress_cache": WORKING,
  "private.deleted_suspended_identity_matches": SECURITY,
  "private.garmin_oauth_states": SECURITY,
  "private.health_sync_*": WORKING,
  "private.history_nutrition_import_receipts": WORKING,
  "private.nutrition_device_identities": WORKING,
  "private.nutrition_sync_*": WORKING,
  "private.passport_official_results": "the linked lifts are in the exported event entry",
  "private.performance_recompute_queue": WORKING,
  "private.planner_sync_write_context": WORKING,
  "private.progression_*": WORKING,
  "private.push_deliveries": WORKING,
  "private.race_day_wrong_codes": SECURITY,
  "private.routine_sync_payloads": WORKING,
  "private.saker_actor_card_*": UNUSED,
  "private.saker_ai_credential_epochs": SECURITY,
  "private.saker_email_ownership_proofs": SECURITY,
  "private.saker_federation_*": UNUSED,
  "private.saker_publication_*": UNUSED,
  "private.selfhost_pro_customers": SECURITY,
  "private.social_rate_events": WORKING,
  "private.sync_*": WORKING,
  "private.web_builder_receipts": WORKING,
  "private.workout_sync_*": WORKING,
  "saker_fed.club_join_requests": OTHERS,
  "saker_fed.club_members": OTHERS,
  "saker_fed.follow_requests": OTHERS,
  "saker_fed.followers": OTHERS,
  "saker_fed.remote_people": OTHERS,
  "saker_fed.remote_progress": OTHERS,
  "saker_fed.usage": WORKING,
};
