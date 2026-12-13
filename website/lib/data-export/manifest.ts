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
  | { table: TableName; owner: string; order: string; columns?: string }
  /**
   * Rows the person's session cannot select directly (no table grant), read
   * through the database function named in `via`, which returns only the
   * caller's own rows keyed by table name. `owner` and `columns` still apply:
   * a row for another account fails the section, other columns are dropped.
   */
  | { table: TableName; via: typeof SOCIAL_EXPORT_FUNCTION; owner: string; order: string; columns?: string }
  /** Rows whose `key` column points at rows of an owned parent table already exported. */
  | { table: TableName; parent: TableName; key: string; parentKey?: string; order: string; columns?: string };

export const EXPORT_FORMAT = "saker-data-export";
/** `public.export_my_social_data()`: the caller's own social rows (auth.uid()), keyed by table name. */
export const SOCIAL_EXPORT_FUNCTION = "export_my_social_data";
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
  // Training log
  { table: "workouts", owner: "user_id", order: "id" },
  { table: "workout_exercises", owner: "user_id", order: "id" },
  { table: "exercise_sets", parent: "workout_exercises", key: "workout_exercise_id", order: "id" },
  { table: "workout_sessions", owner: "user_id", order: "id" },
  { table: "health_activities", owner: "user_id", order: "id" },
  { table: "health_daily_summaries", owner: "user_id", order: "id" },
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
  // Social: what this account wrote, liked, followed, blocked or muted. Posts,
  // comments, likes, reports and moderation status have no table grant for
  // the person's session, so they come from SOCIAL_EXPORT_FUNCTION.
  { table: "user_posts", via: SOCIAL_EXPORT_FUNCTION, owner: "user_id", order: "id" },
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
  { what: "Photos and other uploaded files", why: "Rows that use a photo keep its address; the files themselves are not in this download." },
  { what: "Who follows you", why: "Those rows belong to the other person's account. Who you follow is included." },
  { what: "Comments and likes others left on your posts", why: "They belong to the people who wrote them." },
  { what: "Sign-in records, AI assistant connections and security logs", why: "They are kept by the sign-in and connection services, not with your training data." },
];
