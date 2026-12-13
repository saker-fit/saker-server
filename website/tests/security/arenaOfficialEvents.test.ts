import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const migrationPath =
  "supabase/migrations/20260525155151_arena_official_event_contract_v1.sql";

function read(pathname: string) {
  return readFileSync(pathname, "utf8");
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

test("Arena official event creation is ops-only and server-gated", () => {
  const page = read("app/ops/arena/events/page.tsx");
  const actions = read("app/ops/arena/events/actions.ts");
  const platformSources = listSourceFiles("app/(platform)")
    .map(read)
    .join("\n");

  assert.match(page, /requireAdminPage\("\/ops\/arena\/events"\)/);
  assert.match(actions, /runAdminMutation/);
  assert.doesNotMatch(platformSources, /createArenaOfficialEventAction/);
  assert.doesNotMatch(platformSources, /arena_events/);
});

test("Arena official event RLS hides drafts and allows public listed reads", () => {
  const migration = read(migrationPath);
  const publicSelectPolicy =
    migration.match(/create policy arena_events_select_public[\s\S]*?;/)?.[0] ?? "";

  assert.match(migration, /create policy arena_events_select_public/);
  assert.match(publicSelectPolicy, /visibility = 'public_listed'/);
  assert.match(publicSelectPolicy, /'registration_open'/);
  assert.match(publicSelectPolicy, /'lobby_open'/);
  assert.doesNotMatch(publicSelectPolicy, /draft/);
  assert.doesNotMatch(publicSelectPolicy, /cancelled/);
});

test("Ops publish moves drafts to public registration_open", () => {
  const actions = read("app/ops/arena/events/actions.ts");

  assert.match(actions, /publishArenaOfficialEventAction/);
  assert.match(actions, /status:\s*"registration_open"/);
  assert.match(actions, /visibility:\s*"public_listed"/);
});

test("normal clients cannot write Arena event metadata or results", () => {
  const migration = read(migrationPath);

  assert.match(migration, /grant select on table public\.arena_events to anon, authenticated/);
  assert.doesNotMatch(migration, /grant .*insert.*arena_events.*authenticated/i);
  assert.doesNotMatch(migration, /grant .*update.*arena_events.*authenticated/i);
  assert.doesNotMatch(migration, /grant .*delete.*arena_events.*authenticated/i);
  assert.match(migration, /grant select on table public\.arena_event_results to anon, authenticated/);
  assert.doesNotMatch(migration, /grant .*insert.*arena_event_results.*authenticated/i);
  assert.match(migration, /server-owned result write required/);
  assert.match(migration, /to service_role/);
});

test("canonical Arena event migration uses route_projection and device-role vocabulary", () => {
  const migration = read(migrationPath);

  assert.match(migration, /route_projection jsonb not null/);
  assert.match(migration, /supported_device_roles text\[\]/);
  assert.match(migration, /array\['bike', 'treadmill', 'spectator'\]/);
  assert.match(migration, /distance_meters = coalesce/);
  assert.match(migration, /target_duration_seconds = coalesce/);
  assert.doesNotMatch(migration, /NEXT_PUBLIC_[A-Z0-9_]*SERVICE_ROLE/i);
});

test("service-role keys are not exposed to client components", () => {
  const sourceFiles = [
    ...listSourceFiles("app"),
    ...listSourceFiles("components"),
    ...listSourceFiles("lib"),
  ];
  const allSource = sourceFiles.map(read).join("\n");

  assert.doesNotMatch(allSource, /NEXT_PUBLIC_[A-Z0-9_]*SERVICE_ROLE/i);

  for (const file of sourceFiles) {
    const source = read(file);
    if (!source.startsWith("\"use client\"") && !source.startsWith("'use client'")) {
      continue;
    }

    assert.doesNotMatch(source, /SUPABASE_SERVICE_ROLE_KEY/, `${file} references service key`);
    assert.doesNotMatch(source, /createSupabaseAdminClient/, `${file} imports admin client`);
    assert.doesNotMatch(source, /lib\/supabase\/admin/, `${file} imports admin module`);
  }
});
