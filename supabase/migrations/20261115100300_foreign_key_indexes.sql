-- Forward only (wave 2 package B, item 4; audit P2-B6): covering indexes for
-- unindexed foreign keys in public, and the duplicate indexes dropped.
--
-- The advisor lists 87 foreign keys without a covering index (64 in public,
-- 23 in private) and 7 duplicate indexes; a replay of this repository shows
-- the same 87 and the same 7. Without an index, every DELETE (or key UPDATE)
-- of a referenced row scans the referencing table: account deletion runs one
-- such action per foreign key to auth.users, and deleting a workout, food,
-- recipe, plan or template scans each child table.
--
-- Added: 53 indexes covering 56 of the 64 public foreign keys. Where a column
-- is nullable the index is partial (WHERE <first key column> IS NOT NULL):
-- the referential lookup `col = $1` implies it, so the index serves every
-- check while NULL rows (most rows, for the optional references) cost
-- nothing. A two-column index (a, b) also covers the single-column key (a).
--
-- Not added (8 public, with reason):
--   * already served by an existing index on the leading key column, so a
--     second index would only slow writes:
--       workout_exercises_workout_id_fkey (workout_id, user_id)
--         -> idx_workout_exercises_workout (workout_id)
--       routine_exercises_routine_id_fkey (routine_id, user_id)
--         -> idx_routine_exercises_routine (routine_id)
--       plan_sessions_source_template_pair_fk and
--       plan_sessions_detached_template_pair_fk (source_template_id, ...)
--         -> plan_sessions_source_template_idx (source_template_id)
--   * NOT NULL, low-cardinality references from high-volume tables to static
--     reference rows that are never deleted (no cascade path from a user; an
--     index would be large, never chosen for reads, and taxes every insert):
--       xp_events_rule_version_fkey, user_progression_rule_version_fkey
--         -> private.progression_rule_versions
--       user_badges_tier_fkey -> badge_tiers
--       user_event_participations_sport_key_fkey -> sport_types
--   * all 23 in schema private: out of scope (sync write contexts,
--     federation and publication tables of the parked self-host line, AI
--     change contexts).
--
-- Duplicates dropped (7): the index no constraint depends on goes, its twin
-- stays. Each drop first checks that the twin exists and is valid with the
-- same columns, operator classes, ordering, predicate and uniqueness, and that
-- nothing depends on the dropped one; otherwise it is skipped with a NOTICE.
-- No "unused" index is dropped.
--
-- CREATE INDEX (not CONCURRENTLY: migrations run in a transaction) holds a
-- SHARE lock on each table while it builds; at today's sizes each build takes
-- milliseconds, and lock_timeout bounds any wait. Re-running is a no-op.
--
-- Independent of wave 2 package A.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Foreign keys to auth.users: account deletion runs one referential action per key.
CREATE INDEX IF NOT EXISTS arena_events_created_by_user_id_fk_idx
  ON public.arena_events (created_by_user_id) WHERE created_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS equipment_brands_user_id_fk_idx
  ON public.equipment_brands (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS equipment_instances_created_by_user_id_fk_idx
  ON public.equipment_instances (created_by_user_id) WHERE created_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_share_tokens_created_by_user_id_fk_idx
  ON public.event_share_tokens (created_by_user_id) WHERE created_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS food_flag_reviews_reviewed_by_fk_idx
  ON public.food_flag_reviews (reviewed_by) WHERE reviewed_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS internal_feature_access_granted_by_fk_idx
  ON public.internal_feature_access (granted_by) WHERE granted_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_actor_id_fk_idx
  ON public.notifications (actor_id);
CREATE INDEX IF NOT EXISTS nutrition_goal_targets_user_id_fk_idx
  ON public.nutrition_goal_targets (user_id);
CREATE INDEX IF NOT EXISTS planned_workout_steps_user_id_fk_idx
  ON public.planned_workout_steps (user_id);
CREATE INDEX IF NOT EXISTS post_comments_user_id_fk_idx
  ON public.post_comments (user_id);
CREATE INDEX IF NOT EXISTS post_comments_moderation_hidden_by_user_id_fk_idx
  ON public.post_comments (moderation_hidden_by_user_id) WHERE moderation_hidden_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS post_comments_moderation_restored_by_user_id_fk_idx
  ON public.post_comments (moderation_restored_by_user_id) WHERE moderation_restored_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_account_moderation_lifted_by_user_id_fk_idx
  ON public.social_account_moderation (lifted_by_user_id) WHERE lifted_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_account_moderation_suspended_by_user_id_fk_idx
  ON public.social_account_moderation (suspended_by_user_id) WHERE suspended_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS template_versions_created_by_user_id_fk_idx
  ON public.template_versions (created_by_user_id) WHERE created_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_posts_moderation_hidden_by_user_id_fk_idx
  ON public.user_posts (moderation_hidden_by_user_id) WHERE moderation_hidden_by_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_posts_moderation_restored_by_user_id_fk_idx
  ON public.user_posts (moderation_restored_by_user_id) WHERE moderation_restored_by_user_id IS NOT NULL;

-- User data under a user-owned parent (cascade, set null or no-action checks).
CREATE INDEX IF NOT EXISTS equipment_exercise_links_user_exercise_id_fk_idx
  ON public.equipment_exercise_links (user_exercise_id) WHERE user_exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS exercise_equipment_defaults_user_exercise_id_fk_idx
  ON public.exercise_equipment_defaults (user_exercise_id) WHERE user_exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS fasting_sessions_ended_by_food_log_id_fk_idx
  ON public.fasting_sessions (ended_by_food_log_id) WHERE ended_by_food_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS food_logs_custom_food_id_fk_idx
  ON public.food_logs (custom_food_id) WHERE custom_food_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS food_scan_training_examples_meal_log_id_fk_idx
  ON public.food_scan_training_examples (meal_log_id) WHERE meal_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_favorites_custom_food_id_fk_idx
  ON public.library_favorites (custom_food_id) WHERE custom_food_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_favorites_recipe_id_fk_idx
  ON public.library_favorites (recipe_id) WHERE recipe_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_recovery_sessions_program_id_fk_idx
  ON public.planned_recovery_sessions (program_id) WHERE program_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_workout_exercises_planned_workout_id_fk_idx
  ON public.planned_workout_exercises (planned_workout_id);
CREATE INDEX IF NOT EXISTS planned_workout_exercises_user_exercise_id_fk_idx
  ON public.planned_workout_exercises (user_exercise_id) WHERE user_exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_workout_sets_planned_workout_exercise_id_fk_idx
  ON public.planned_workout_sets (planned_workout_exercise_id);
CREATE INDEX IF NOT EXISTS planned_workouts_superseded_by_planned_workout_id_fk_idx
  ON public.planned_workouts (superseded_by_planned_workout_id) WHERE superseded_by_planned_workout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS routine_exercises_user_exercise_id_user_id_fk_idx
  ON public.routine_exercises (user_exercise_id, user_id) WHERE user_exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_event_participations_linked_activity_id_fk_idx
  ON public.user_event_participations (linked_activity_id) WHERE linked_activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_posts_activity_id_fk_idx
  ON public.user_posts (activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_posts_workout_id_fk_idx
  ON public.user_posts (workout_id) WHERE workout_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workout_exercises_user_exercise_id_user_id_fk_idx
  ON public.workout_exercises (user_exercise_id, user_id) WHERE user_exercise_id IS NOT NULL;

-- User-authored templates (templates.owner_user_id) and their versions.
CREATE INDEX IF NOT EXISTS plan_sessions_detached_from_template_version_id_fk_idx
  ON public.plan_sessions (detached_from_template_version_id) WHERE detached_from_template_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS plan_sessions_source_template_version_id_fk_idx
  ON public.plan_sessions (source_template_version_id) WHERE source_template_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_workouts_source_template_id_fk_idx
  ON public.planned_workouts (source_template_id, source_template_version_id) WHERE source_template_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_workouts_source_template_version_id_fk_idx
  ON public.planned_workouts (source_template_version_id) WHERE source_template_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS template_versions_duplicated_from_template_id_fk_idx
  ON public.template_versions (duplicated_from_template_id, duplicated_from_version_id) WHERE duplicated_from_template_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS template_versions_duplicated_from_version_id_fk_idx
  ON public.template_versions (duplicated_from_version_id) WHERE duplicated_from_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS templates_latest_version_id_fk_idx
  ON public.templates (latest_version_id) WHERE latest_version_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS user_template_preferences_template_id_fk_idx
  ON public.user_template_preferences (template_id);
CREATE INDEX IF NOT EXISTS workout_sessions_source_template_id_fk_idx
  ON public.workout_sessions (source_template_id, source_template_version_id) WHERE source_template_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workout_sessions_source_template_version_id_fk_idx
  ON public.workout_sessions (source_template_version_id) WHERE source_template_version_id IS NOT NULL;

-- User data pointing at shared catalogue rows (exercises, equipment, events).
CREATE INDEX IF NOT EXISTS equipment_exercise_links_exercise_id_fk_idx
  ON public.equipment_exercise_links (exercise_id) WHERE exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS event_instances_duplicate_of_event_instance_id_fk_idx
  ON public.event_instances (duplicate_of_event_instance_id) WHERE duplicate_of_event_instance_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS exercise_equipment_defaults_default_equipment_model_id_fk_idx
  ON public.exercise_equipment_defaults (default_equipment_model_id) WHERE default_equipment_model_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS exercise_equipment_defaults_exercise_id_fk_idx
  ON public.exercise_equipment_defaults (exercise_id) WHERE exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS exercise_sets_equipment_model_id_fk_idx
  ON public.exercise_sets (equipment_model_id) WHERE equipment_model_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS planned_workout_exercises_exercise_id_fk_idx
  ON public.planned_workout_exercises (exercise_id) WHERE exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS routine_exercises_exercise_id_fk_idx
  ON public.routine_exercises (exercise_id) WHERE exercise_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workout_exercises_equipment_brand_id_fk_idx
  ON public.workout_exercises (equipment_brand_id) WHERE equipment_brand_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS workout_exercises_exercise_id_fk_idx
  ON public.workout_exercises (exercise_id) WHERE exercise_id IS NOT NULL;

-- Duplicates: (drop, keep).
DO $duplicates$
DECLARE
  v_pair record;
  v_drop pg_catalog.pg_index%ROWTYPE;
  v_keep pg_catalog.pg_index%ROWTYPE;
BEGIN
  FOR v_pair IN
    SELECT * FROM (VALUES
      ('public.exercise_sets_sync_id', 'public.exercise_sets_sync_id_key'),
      ('public.workout_exercises_sync_id', 'public.workout_exercises_sync_id_key'),
      ('public.routine_exercises_sync_id', 'public.routine_exercises_sync_id_key'),
      ('public.routine_sets_sync_id', 'public.routine_sets_sync_id_key'),
      ('public.idx_health_activities_user_start_time', 'public.idx_health_activities_user_start'),
      ('public.idx_event_instances_official_event', 'public.event_instances_official_event_idx'),
      ('public.official_events_parent_idx', 'public.official_events_parent_event_id_idx')
    ) AS t(drop_name, keep_name)
  LOOP
    IF to_regclass(v_pair.drop_name) IS NULL THEN
      RAISE NOTICE 'duplicate index %: already gone', v_pair.drop_name;
      CONTINUE;
    END IF;
    IF to_regclass(v_pair.keep_name) IS NULL THEN
      RAISE NOTICE 'duplicate index %: twin % missing, kept', v_pair.drop_name, v_pair.keep_name;
      CONTINUE;
    END IF;
    SELECT * INTO v_drop FROM pg_catalog.pg_index WHERE indexrelid = to_regclass(v_pair.drop_name);
    SELECT * INTO v_keep FROM pg_catalog.pg_index WHERE indexrelid = to_regclass(v_pair.keep_name);
    IF v_drop.indrelid <> v_keep.indrelid
       OR v_drop.indkey::text <> v_keep.indkey::text
       OR v_drop.indclass::text <> v_keep.indclass::text
       OR v_drop.indcollation::text <> v_keep.indcollation::text
       OR v_drop.indoption::text <> v_keep.indoption::text
       OR v_drop.indisunique <> v_keep.indisunique
       OR coalesce(pg_catalog.pg_get_expr(v_drop.indpred, v_drop.indrelid), '')
          <> coalesce(pg_catalog.pg_get_expr(v_keep.indpred, v_keep.indrelid), '')
       OR coalesce(pg_catalog.pg_get_expr(v_drop.indexprs, v_drop.indrelid), '')
          <> coalesce(pg_catalog.pg_get_expr(v_keep.indexprs, v_keep.indrelid), '')
       OR NOT v_keep.indisvalid
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conindid = v_drop.indexrelid)
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_depend
                   WHERE refclassid = 'pg_catalog.pg_class'::regclass
                     AND refobjid = v_drop.indexrelid AND deptype <> 'a')
    THEN
      RAISE NOTICE 'duplicate index %: differs from % or is depended on, kept', v_pair.drop_name, v_pair.keep_name;
      CONTINUE;
    END IF;
    EXECUTE pg_catalog.format('DROP INDEX %s', v_pair.drop_name);
    RAISE NOTICE 'duplicate index %: dropped, % kept', v_pair.drop_name, v_pair.keep_name;
  END LOOP;
END
$duplicates$;

DO $postcheck$
DECLARE
  v_missing text;
  v_left text;
BEGIN
  SELECT string_agg(c.conname, ', ' ORDER BY c.conname)
    INTO v_missing
    FROM pg_catalog.pg_constraint AS c
   WHERE c.contype = 'f'
     AND c.connamespace = 'public'::regnamespace
     AND c.conname IN (
       'arena_events_created_by_user_id_fkey',
       'equipment_brands_user_id_fkey',
       'equipment_instances_created_by_user_id_fkey',
       'event_share_tokens_created_by_user_id_fkey',
       'food_flag_reviews_reviewed_by_fkey',
       'internal_feature_access_granted_by_fkey',
       'notifications_actor_id_fkey',
       'nutrition_goal_targets_user_id_fkey',
       'planned_workout_steps_user_id_fkey',
       'post_comments_user_id_fkey',
       'post_comments_moderation_hidden_by_user_id_fkey',
       'post_comments_moderation_restored_by_user_id_fkey',
       'social_account_moderation_lifted_by_user_id_fkey',
       'social_account_moderation_suspended_by_user_id_fkey',
       'template_versions_created_by_user_id_fkey',
       'user_posts_moderation_hidden_by_user_id_fkey',
       'user_posts_moderation_restored_by_user_id_fkey',
       'equipment_exercise_links_user_exercise_id_fkey',
       'exercise_equipment_defaults_user_exercise_id_fkey',
       'fasting_sessions_ended_by_food_log_id_fkey',
       'food_logs_custom_food_id_fkey',
       'food_scan_training_examples_meal_log_id_fkey',
       'library_favorites_custom_food_id_fkey',
       'library_favorites_recipe_id_fkey',
       'planned_recovery_sessions_program_id_fkey',
       'planned_workout_exercises_planned_workout_id_fkey',
       'fk_pwe_user_exercise',
       'planned_workout_sets_planned_workout_exercise_id_fkey',
       'planned_workouts_superseded_by_planned_workout_id_fkey',
       'fk_re_user_exercise',
       'user_event_participations_linked_activity_id_fkey',
       'user_posts_activity_id_fkey',
       'user_posts_workout_id_fkey',
       'fk_we_user_exercise',
       'plan_sessions_detached_from_template_version_id_fkey',
       'plan_sessions_source_template_version_id_fkey',
       'planned_workouts_source_template_id_fkey',
       'planned_workouts_source_template_pair_fk',
       'planned_workouts_source_template_version_id_fkey',
       'template_versions_duplicated_from_template_id_fkey',
       'template_versions_duplicated_from_pair_fk',
       'template_versions_duplicated_from_version_id_fkey',
       'templates_latest_version_fk',
       'user_template_preferences_template_id_fkey',
       'workout_sessions_source_template_id_fkey',
       'workout_sessions_source_template_pair_fk',
       'workout_sessions_source_template_version_id_fkey',
       'equipment_exercise_links_exercise_id_fkey',
       'event_instances_duplicate_of_event_instance_id_fkey',
       'exercise_equipment_defaults_default_equipment_model_id_fkey',
       'exercise_equipment_defaults_exercise_id_fkey',
       'exercise_sets_equipment_model_id_fkey',
       'fk_pwe_exercise',
       'fk_re_exercise',
       'workout_exercises_equipment_brand_id_fkey',
       'fk_we_exercise'
     )
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_index AS i
        WHERE i.indrelid = c.conrelid AND i.indisvalid
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] <@ c.conkey);
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'foreign key indexes: still uncovered: %', v_missing;
  END IF;

  SELECT string_agg(c.conname, ', ' ORDER BY c.conname)
    INTO v_left
    FROM pg_catalog.pg_constraint AS c
   WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_index AS i
        WHERE i.indrelid = c.conrelid
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
          AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] <@ c.conkey);
  RAISE NOTICE 'foreign key indexes: public keys left without an exact covering index (by design): %', v_left;
END
$postcheck$;

COMMIT;
