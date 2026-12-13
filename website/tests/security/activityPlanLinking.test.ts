import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  "supabase/migrations/20260719192931_activity_plan_linking.sql",
  "utf8",
);
const cleanupMigration = readFileSync(
  "supabase/migrations/20260719195712_deduplicate_fit_hash_index.sql",
  "utf8",
);

test("activity plan linking migration enforces the one-to-one contract", () => {
  assert.match(migration, /health_activities_user_fit_file_hash_uniq/);
  assert.match(migration, /workouts_planned_workout_uniq/);
  assert.match(migration, /planned_workouts_single_direct_activity_check/);
  assert.match(
    migration,
    /num_nonnulls\(\s*completed_workout_id,\s*completed_health_activity_id\s*\) <= 1/,
  );
  assert.match(migration, /workout_sessions_planned_workout_uniq|from public\.workout_sessions/);
});

test("activity plan linking RPC is owner-scoped, same-day, and confirmation-aware", () => {
  assert.match(
    migration,
    /create or replace function public\.link_completed_activity_to_plan/,
  );
  assert.match(migration, /security definer\s+set search_path = ''/);
  assert.match(migration, /_caller uuid := auth\.uid\(\)/);
  assert.match(migration, /and pw\.user_id = _caller\s+and pw\.is_current = true/);
  assert.match(
    migration,
    /_target\.scheduled_date is distinct from _activity_date/,
  );
  assert.match(migration, /'requires_confirmation', true/);
  assert.match(migration, /and not p_allow_reassign/);
});

test("activity plan linking RPC is authenticated-only", () => {
  assert.match(
    migration,
    /revoke all on function public\.link_completed_activity_to_plan[\s\S]*from public/,
  );
  assert.match(
    migration,
    /revoke all on function public\.link_completed_activity_to_plan[\s\S]*from anon/,
  );
  assert.match(
    migration,
    /grant execute on function public\.link_completed_activity_to_plan[\s\S]*to authenticated, service_role/,
  );
  assert.doesNotMatch(
    migration,
    /grant execute on function public\.link_completed_activity_to_plan[\s\S]*to anon/,
  );
});

test("FIT hash cleanup drops only the duplicate index when the legacy index exists", () => {
  assert.match(
    cleanupMigration,
    /to_regclass\('public\.idx_health_activities_fit_hash'\) is not null/,
  );
  assert.match(
    cleanupMigration,
    /to_regclass\('public\.health_activities_user_fit_file_hash_uniq'\) is not null/,
  );
  assert.match(
    cleanupMigration,
    /drop index public\.health_activities_user_fit_file_hash_uniq/,
  );
  assert.doesNotMatch(
    cleanupMigration,
    /drop index public\.idx_health_activities_fit_hash/,
  );
});
