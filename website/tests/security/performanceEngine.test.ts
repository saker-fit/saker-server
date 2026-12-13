import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = process.cwd();
const migration = fs.readFileSync(
  path.join(
    root,
    "supabase/migrations/20260728021106_performance_engine_release_1.sql",
  ),
  "utf8",
);
const migrationLower = migration.toLowerCase();

test("Performance derived tables are owner-readable and not client-writable", () => {
  for (const table of [
    "activity_performance_efforts",
    "athlete_daily_metrics",
    "athlete_attribute_snapshots",
    "athlete_records",
    "athlete_trial_previews",
  ]) {
    assert.match(
      migration,
      new RegExp(`alter table public\\.${table} enable row level security`, "i"),
    );
    assert.match(
      migration,
      new RegExp(`grant select on table public\\.${table} to authenticated`, "i"),
    );
    assert.doesNotMatch(
      migration,
      new RegExp(`grant (insert|update|delete|all).*${table}.*authenticated`, "i"),
    );
  }
  assert.match(migration, /using \(\(select auth\.uid\(\)\) = user_id\)/i);
  assert.doesNotMatch(migration, /grant .*athlete_.* to anon/i);
});

test("only exclusions and private/off sharing controls are client-managed", () => {
  assert.match(
    migration,
    /grant select, insert, update on table public\.activity_performance_exclusions to authenticated/i,
  );
  assert.doesNotMatch(
    migration,
    /grant .*delete.*activity_performance_exclusions.*authenticated/i,
  );
  for (const column of [
    "share_attribute_ratings",
    "share_run_performances",
    "share_lift_numbers",
    "share_bodyweight",
    "share_heart_rate",
    "share_training_history",
  ]) {
    assert.match(
      migration,
      new RegExp(`add column if not exists ${column} boolean not null default false`, "i"),
    );
  }
  assert.match(
    migration,
    /add column if not exists athlete_stats_visibility text not null default 'private'/i,
  );
});

test("private scoring functions and queue workers are unavailable to clients", () => {
  assert.match(
    migration,
    /revoke all on function private\.refresh_performance_user\(uuid\)\s+from public, anon, authenticated/i,
  );
  assert.match(
    migration,
    /revoke all on function private\.process_performance_recompute_queue\(integer\)\s+from public, anon, authenticated/i,
  );
  assert.match(migration, /for update skip locked/i);
  assert.match(migration, /pg_advisory_xact_lock/i);
  assert.match(migration, /where q\.requested_at <= now\(\)/i);
  assert.match(migration, /on conflict .* do update/is);
  assert.match(migration, /grant usage on schema private to service_role/i);
  assert.match(
    migration,
    /performance_scoring_versions_approved_by_idx[\s\S]*approved_by/i,
  );
  assert.match(migration, /\*\/2 \* \* \* \*/);
  assert.match(migration, /nightly-reconciliation/);
});

test("canonical analytics enforce precedence and source exclusions", () => {
  assert.match(
    migration,
    /Official > device > Saker-recorded > edited > manual/i,
  );
  assert.match(migration, /s\.deleted_at is null/i);
  assert.match(migration, /s\.hidden_at is null/i);
  assert.match(migration, /not s\.is_test_activity/i);
  assert.match(migration, /activity_performance_exclusions/i);
  assert.match(migration, /duplicate_rank = 1/i);
  assert.match(
    migration,
    /to_regclass\('public\.arena_event_results'\).*to_regclass\('public\.arena_session_summaries'\)/is,
  );
  assert.match(migration, /private\.performance_arena_results_source/i);
  assert.match(migration, /to_regclass\('public\.workout_sessions'\)/i);
  assert.match(migration, /private\.performance_saker_sessions_source/i);
  assert.match(
    migration,
    /if to_regclass\(format\('public\.%I', v_table\)\) is null then\s+continue;/i,
  );
  assert.match(
    migration,
    /performance_json_numeric\(\s*to_jsonb\(es\),\s*'effective_total_resistance_kg'\s*\)/i,
  );
  assert.doesNotMatch(migration, /es\.effective_total_resistance_kg/i);
  assert.doesNotMatch(migrationLower, /user_progression_states/);
});

test("snapshot RPC is authenticated while competitive and friend APIs remain absent", () => {
  assert.match(
    migration,
    /create or replace function public\.get_my_performance_snapshot/i,
  );
  assert.match(
    migration,
    /grant execute on function public\.get_my_performance_snapshot\(text\)\s+to authenticated, service_role/i,
  );
  assert.doesNotMatch(migrationLower, /competitive_percentile/);
  assert.doesNotMatch(migrationLower, /friend_matchup/);
});

test("derived windows and weekly Trials use the athlete timezone", () => {
  assert.match(migration, /from public\.user_profiles profile/i);
  assert.match(migration, /pg_catalog\.pg_timezone_names/i);
  assert.match(migration, /now\(\) at time zone v_timezone/i);
  assert.match(
    migration,
    /\(c\.occurred_at at time zone v_timezone\)::date as metric_date/i,
  );
});
