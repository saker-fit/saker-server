import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const migrationPath = new URL(
  '../../supabase/migrations/202603050004_planned_workout_exercise_source_xor.sql',
  import.meta.url,
);

const packageJsonPath = new URL('../../package.json', import.meta.url);

test('planned workout exercise migration replaces the old loose checks with an XOR source constraint', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');

  assert.match(sql, /drop constraint if exists chk_exercise_ref/i);
  assert.match(sql, /drop constraint if exists chk_planned_exercise_ref/i);
  assert.match(sql, /add constraint chk_planned_workout_exercise_source_xor/i);
  assert.match(sql, /check \(num_nonnulls\(exercise_id, user_exercise_id\) = 1\)/i);
});

test('package scripts include the builder test entrypoint and aggregate test command', () => {
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
    scripts?: Record<string, string>;
  };

  assert.equal(
    packageJson.scripts?.['test:builder'],
    'node --experimental-transform-types --test tests/builder/*.test.ts',
  );
  assert.equal(
    packageJson.scripts?.test,
    'npm run test:builder && npm run test:hevy && npm run test:badges && npm run test:security && npm run test:imports',
  );
});
