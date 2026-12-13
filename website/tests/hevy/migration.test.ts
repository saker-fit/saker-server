import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationPath = new URL(
  '../../supabase/migrations/202603050002_hevy_import_hardening.sql',
  import.meta.url,
);

const packageJsonPath = new URL('../../package.json', import.meta.url);

test('migration encodes the Hevy idempotency, auth, and RPC contract', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(sql, /external_source text not null default 'manual'/);
  assert.match(sql, /create unique index if not exists workouts_user_external_id_uniq/i);
  assert.match(sql, /create unique index if not exists workouts_user_external_fingerprint_uniq/i);
  assert.match(sql, /create unique index user_exercises_hevy_unresolved_uniq/i);
  assert.match(sql, /create or replace function public\.import_hevy_workout\(payload jsonb\)/i);
  assert.match(sql, /v_user_id uuid := auth\.uid\(\)/i);
  assert.match(sql, /raise exception 'Authentication required'/i);
  assert.match(sql, /external_source,\s+external_id,\s+external_fingerprint/i);
  assert.match(sql, /'hevy'/i);
  assert.match(sql, /on conflict do nothing/i);
  assert.match(sql, /where source = 'hevy_unresolved'/i);
  assert.ok(!/security definer/i.test(sql));
});

test('package scripts include artifact generation and Hevy test entrypoints', () => {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>;
  };

  assert.equal(
    packageJson.scripts?.['generate:hevy'],
    'node --experimental-transform-types scripts/generate-hevy-artifacts.ts',
  );
  assert.equal(
    packageJson.scripts?.['test:hevy'],
    'node --experimental-transform-types --test tests/hevy/*.test.ts',
  );
});
