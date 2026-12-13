import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migrationPath =
  "supabase/migrations/20260526041003_repair_web_settings_persistence.sql";
const athleteProfileRepairMigrationPath =
  "supabase/migrations/202606190001_athlete_profile_export_data_repair.sql";

function read(pathname: string) {
  return readFileSync(pathname, "utf8");
}

test("web settings migration repairs user_settings schema without dropping legacy columns", () => {
  const migration = read(migrationPath);

  for (const column of [
    "id uuid",
    "user_id uuid",
    "unit_system text",
    "weight_unit text",
    "distance_unit text",
    "height_unit text",
    "temperature_unit text",
    "date_format text",
    "theme text",
    "notifications_enabled boolean",
  ]) {
    assert.match(migration, new RegExp(`add column if not exists ${column}`));
  }

  assert.match(migration, /user_id = coalesce\(user_id, id\)/);
  assert.match(migration, /id = coalesce\(id, user_id\)/);
  assert.match(migration, /alter column id set default auth\.uid\(\)/);
  assert.match(migration, /alter column user_id set default auth\.uid\(\)/);
  assert.match(migration, /constraint user_settings_id_user_id_match/);
  assert.match(migration, /constraint user_settings_user_id_key unique \(user_id\)/);
  assert.match(migration, /constraint user_settings_user_id_auth_fkey/);
  assert.doesNotMatch(migration, /drop column/i);
  assert.doesNotMatch(migration, /drop table/i);
});

test("web settings migration exposes only authenticated owner access through Data API", () => {
  const migration = read(migrationPath);

  assert.match(migration, /alter table public\.user_settings enable row level security/);
  assert.match(migration, /revoke all on table public\.user_settings from public, anon, authenticated/);
  assert.match(migration, /grant select, insert, update on table public\.user_settings to authenticated/);
  assert.match(migration, /grant all on table public\.user_settings to service_role/);
  assert.doesNotMatch(migration, /grant .*user_settings to anon/i);
  assert.doesNotMatch(migration, /grant all on table public\.user_settings to authenticated/i);

  assert.match(migration, /create policy user_settings_select_own/);
  assert.match(migration, /for select\s+to authenticated/i);
  assert.match(migration, /using \(\(select auth\.uid\(\)\) = user_id\)/);
  assert.match(migration, /create policy user_settings_insert_own/);
  assert.match(migration, /for insert\s+to authenticated/i);
  assert.match(migration, /with check \([\s\S]*\(select auth\.uid\(\)\) = user_id[\s\S]*id = user_id[\s\S]*\)/);
  assert.match(migration, /create policy user_settings_update_own/);
  assert.match(migration, /for update\s+to authenticated/i);
});

test("new auth user trigger inserts both user_settings identifiers", () => {
  const migration = read(migrationPath);

  assert.match(migration, /create or replace function public\.handle_new_auth_user/);
  assert.match(migration, /insert into public\.user_settings \(id, user_id, created_at, updated_at\)/);
  assert.match(migration, /values \(new\.id, new\.id, now\(\), now\(\)\)/);
  assert.match(migration, /on conflict \(user_id\) do nothing/);
});

test("athlete profile repair migration persists export context and editable health summaries", () => {
  const migration = read(athleteProfileRepairMigrationPath);

  for (const column of [
    "height_cm numeric",
    "manual_goals text",
    "manual_injuries_limitations text",
    "manual_training_schedule_constraints text",
    "manual_equipment_constraints text",
    "manual_coach_notes text",
    "manual_experience_level text",
  ]) {
    assert.match(migration, new RegExp(`add column if not exists ${column}`));
  }

  assert.match(migration, /add column if not exists preferred_effort_mode text/);
  assert.match(migration, /preferred_effort_mode in \('none', 'rpe', 'rir'\)/);
  assert.match(migration, /add column if not exists summary jsonb/);
  assert.match(migration, /add column if not exists manual_overrides jsonb/);
  assert.match(migration, /health_activities_set_updated_at/);
  assert.doesNotMatch(migration, /drop column/i);
  assert.doesNotMatch(migration, /drop table/i);
});
