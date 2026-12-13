import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const migrationPath = "supabase/migrations/202605250002_saker_friends_foundation.sql";

function read(pathname: string) {
  return readFileSync(pathname, "utf8");
}

function functionBody(sql: string, name: string) {
  const pattern = new RegExp(`create or replace function public\\.${name}[\\s\\S]*?\\n\\$\\$;`, "i");
  return sql.match(pattern)?.[0] ?? "";
}

function listSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir);
  return entries.flatMap((entry) => {
    const fullPath = path.join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      if (entry === "node_modules" || entry === ".next") return [];
      return listSourceFiles(fullPath);
    }
    return /\.(ts|tsx|js|jsx)$/.test(entry) ? [fullPath] : [];
  });
}

test("friend search is exact, opt-in, and does not expose email lookup", () => {
  const migration = read(migrationPath);
  const search = functionBody(migration, "search_friend_candidates");

  assert.match(search, /privacy\.allow_friend_search_by_handle is true/);
  assert.match(search, /lower\(profile\.username\) = normalized_query/);
  assert.doesNotMatch(search, /query_user_id/);
  assert.doesNotMatch(search, /profile\.id = query_user_id/);
  assert.doesNotMatch(search, /ilike/i);
  assert.doesNotMatch(search, /email/i);
});

test("friend search execute grants are authenticated-only", () => {
  const migration = read(migrationPath);

  assert.match(migration, /revoke all on function public\.search_friend_candidates\(text\) from public, anon/);
  assert.match(
    migration,
    /grant execute on function public\.search_friend_candidates\(text\) to authenticated, service_role/,
  );
});

test("friend search and listings hide blocked users", () => {
  const migration = read(migrationPath);
  const functions = [
    "search_friend_candidates",
    "list_incoming_friend_requests",
    "list_outgoing_friend_requests",
    "list_friends",
  ].map((name) => functionBody(migration, name));

  for (const body of functions) {
    assert.match(body, /from public\.user_blocks blocks/);
    assert.match(body, /blocks\.blocker_id = current_user_id/);
    assert.match(body, /blocks\.blocked_id = current_user_id/);
  }
});

test("friend request mutations prevent duplicates and accept as the shared friendship edge", () => {
  const migration = read(migrationPath);
  const send = functionBody(migration, "send_friend_request");
  const accept = functionBody(migration, "accept_friend_request");
  const friends = functionBody(migration, "saker_are_friends");

  assert.match(migration, /constraint uf_unique unique \(follower_id, following_id\)/);
  assert.match(send, /on conflict on constraint uf_unique do nothing/);
  assert.match(accept, /set status = 'accepted'/);
  assert.match(friends, /follows\.status = 'accepted'/);
  assert.match(friends, /follows\.follower_id = user_a and follows\.following_id = user_b/);
  assert.match(friends, /follows\.follower_id = user_b and follows\.following_id = user_a/);
});

test("friend removal and block remove both directions of the relationship", () => {
  const migration = read(migrationPath);
  const remove = functionBody(migration, "remove_friend");
  const block = functionBody(migration, "block_user");

  for (const body of [remove, block]) {
    assert.match(body, /follows\.follower_id = current_user_id/);
    assert.match(body, /follows\.following_id = target_/);
    assert.match(body, /follows\.follower_id = target_/);
    assert.match(body, /follows\.following_id = current_user_id/);
  }
});

test("request readers are scoped to the authenticated owner", () => {
  const migration = read(migrationPath);
  const incoming = functionBody(migration, "list_incoming_friend_requests");
  const outgoing = functionBody(migration, "list_outgoing_friend_requests");

  assert.match(migration, /create policy user_follows_select/);
  assert.match(migration, /\(select auth\.uid\(\)\) = follower_id/);
  assert.match(migration, /\(select auth\.uid\(\)\) = following_id/);
  assert.match(incoming, /follows\.following_id = current_user_id/);
  assert.match(outgoing, /follows\.follower_id = current_user_id/);
});

test("service-role keys are not referenced by client social code", () => {
  const clientSources = listSourceFiles("app")
    .filter((file) => read(file).startsWith("\"use client\"") || read(file).startsWith("'use client'"))
    .map(read)
    .join("\n");

  assert.doesNotMatch(clientSources, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(clientSources, /createSupabaseAdminClient/);
  assert.doesNotMatch(clientSources, /lib\/supabase\/admin/);
});

test("production verification SQL covers friends RPCs, grants, and RLS", () => {
  const verification = read("supabase/verification/friends_social_foundation.sql");

  assert.match(verification, /proname in/);
  assert.match(verification, /search_friend_candidates/);
  assert.match(verification, /has_function_privilege\('authenticated'/);
  assert.match(verification, /has_function_privilege\('anon'/);
  assert.match(verification, /routine_privileges/);
  assert.match(verification, /relrowsecurity/);
  assert.match(verification, /pg_policies/);
  assert.match(verification, /role_table_grants/);
});
