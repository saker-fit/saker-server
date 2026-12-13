import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migrationPath =
  "supabase/migrations/20260526213208_signup_username_persistence.sql";

function read(pathname: string) {
  return readFileSync(pathname, "utf8");
}

test("signup username migration updates the active auth profile trigger function", () => {
  const migration = read(migrationPath);

  assert.match(migration, /create or replace function public\.create_user_profile_on_signup\(\)/);
  assert.match(migration, /new\.raw_user_meta_data ->> 'username'/);
  assert.match(migration, /requested_username ~ '\^\[a-z0-9_\]\{3,24\}\$'/);
  assert.match(migration, /insert into public\.user_profiles \(id, display_name, username\)/);
  assert.match(migration, /on conflict \(id\) do update/);
  assert.match(migration, /public\.user_profiles\.username/);
  assert.match(migration, /that username is already taken\./);
});

test("signup username migration still initializes legacy profile and settings rows", () => {
  const migration = read(migrationPath);

  assert.match(migration, /create or replace function public\.handle_new_auth_user\(\)/);
  assert.match(migration, /insert into public\.profiles \(id, display_name, created_at\)/);
  assert.match(migration, /insert into public\.user_settings \(id, user_id, created_at, updated_at\)/);
  assert.match(migration, /values \(new\.id, new\.id, now\(\), now\(\)\)/);
  assert.match(migration, /on conflict \(user_id\) do nothing/);
  assert.match(migration, /create trigger on_auth_user_created/);
  assert.match(migration, /execute function public\.create_user_profile_on_signup\(\)/);
});
