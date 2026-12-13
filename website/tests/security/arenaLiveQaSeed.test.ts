import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const seedScriptPath = "scripts/seed-arena-live-qa.mjs";
const storageStateScriptPath = "scripts/create-arena-storage-states.mjs";
const verificationSqlPath = "supabase/verification/arena_live_qa_accounts.sql";

function read(pathname: string) {
  return readFileSync(pathname, "utf8").replace(/\r\n/g, "\n");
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

test("Arena live QA seed requires explicit server-only environment and confirmation", () => {
  const source = read(seedScriptPath);

  assert.match(source, /SUPABASE_URL/);
  assert.match(source, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.match(source, /QA_ARENA_A_EMAIL/);
  assert.match(source, /QA_ARENA_B_EMAIL/);
  assert.match(source, /SAKER_QA_SEED_CONFIRM/);
  assert.match(source, /arena-live-qa/);
  assert.match(source, /typeof window/);
  assert.match(source, /email_confirm/);
});

test("Arena live QA seed has a dry-run path that does not print secrets or account emails", () => {
  const source = read(seedScriptPath);
  const dryRunBlock = source.match(/if \(isDryRun\) \{[\s\S]*?return;\n  \}/)?.[0] ?? "";

  assert.match(dryRunBlock, /Arena live QA seed dry run/);
  assert.match(dryRunBlock, /planned_changes/);
  assert.doesNotMatch(dryRunBlock, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(dryRunBlock, /QA_ARENA_A_EMAIL/);
  assert.doesNotMatch(dryRunBlock, /QA_ARENA_B_EMAIL/);
});

test("Arena live QA seed resets friendship state and uses existing planned workout tables", () => {
  const source = read(seedScriptPath);

  assert.match(source, /from\("user_follows"\)/);
  assert.match(source, /from\("user_blocks"\)/);
  assert.match(source, /from\("planned_workouts"\)/);
  assert.match(source, /from\("planned_workout_steps"\)/);
  assert.match(source, /QA Arena Endurance 20/);
  assert.match(source, /workout_type: "run"/);
  assert.doesNotMatch(source, /create table/i);
});

test("Arena storage-state helper writes ignored .auth states and does not print magic links", () => {
  const source = read(storageStateScriptPath);
  const gitignore = read(".gitignore");

  assert.match(gitignore, /^\.auth\/$/m);
  assert.match(source, /generateLink/);
  assert.match(source, /type: "magiclink"/);
  assert.match(source, /\.auth\/arena-a\.json/);
  assert.match(source, /\.auth\/arena-b\.json/);
  assert.doesNotMatch(source, /console\.log\([^)]*actionLink/);
  assert.doesNotMatch(source, /console\.warn\([^)]*actionLink/);
});

test("Arena live QA verification SQL covers accounts, RPCs, RLS, friend search, and fixture", () => {
  const sql = read(verificationSqlPath);

  assert.match(sql, /qa_arena_a/);
  assert.match(sql, /qa_arena_b/);
  assert.match(sql, /email_confirmed/);
  assert.match(sql, /search_friend_candidates/);
  assert.match(sql, /send_friend_request/);
  assert.match(sql, /accept_friend_request/);
  assert.match(sql, /anon_search_revoked/);
  assert.match(sql, /friend_state_reset/);
  assert.match(sql, /friend_search_smoke_a_finds_b/);
  assert.match(sql, /planned_workout_fixture/);
  assert.match(sql, /planned_workout_steps/);
  assert.match(sql, /rls_enabled/);
  assert.doesNotMatch(sql, /^\\/m);
});

test("service-role secrets stay out of frontend and Vite-owned client code", () => {
  const appClientSources = listSourceFiles("app")
    .filter((file) => {
      const source = read(file);
      return source.startsWith("\"use client\"") || source.startsWith("'use client'");
    })
    .map(read);
  const frontendSources = [
    ...appClientSources,
    ...listSourceFiles("components").map(read),
    ...listSourceFiles("builder").map(read),
  ].join("\n");

  assert.doesNotMatch(frontendSources, /SUPABASE_SERVICE_ROLE_KEY/);
  assert.doesNotMatch(frontendSources, /createSupabaseAdminClient/);
  assert.doesNotMatch(frontendSources, /service_role/i);
});
