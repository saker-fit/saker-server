import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildNormalizedTitleCollisionMap,
  buildProofIndex,
  normalizeTitle,
} from '../../lib/hevy/proofIndex.ts';
import { createHevyCatalogModel } from '../../lib/hevy/runtime.ts';
import type { ExerciseCandidate } from '../../lib/hevy/types.ts';

function readJsonFixture<T>(relativePath: string): T {
  return JSON.parse(
    fs.readFileSync(new URL(`./fixtures/${relativePath}`, import.meta.url), 'utf8'),
  ) as T;
}

test('normalizeTitle applies the shared normalization contract', () => {
  assert.equal(normalizeTitle('  Bench\u00A0Press   '), 'bench press');
  assert.equal(normalizeTitle('Skull\u2011Crusher'), 'skull-crusher');
  assert.equal(normalizeTitle('“Face Pull”'), '"face pull"');
  assert.equal(normalizeTitle('Single\u2019Arm Raise'), "single'arm raise");
});

test('proof-index builder is stable and matches runtime model stats', async () => {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');

  const proofIndex = buildProofIndex(catalog);
  const runtimeModel = await createHevyCatalogModel(catalog);

  assert.equal(runtimeModel.proofIndex.size, proofIndex.size);
  assert.deepEqual(
    Array.from(runtimeModel.equipmentAllowlist).sort(),
    Array.from(new Set(catalog.map((exercise) => exercise.equipment))).sort(),
  );

  for (const [normalizedTitle, candidates] of proofIndex.entries()) {
    const runtimeCandidateIds = (runtimeModel.proofIndex.get(normalizedTitle) ?? [])
      .map((candidate) => candidate.id)
      .sort();
    assert.deepEqual(
      runtimeCandidateIds,
      candidates.map((candidate) => candidate.id).sort(),
    );
  }
});

test('fixture collision stats come from the committed snapshot baseline', () => {
  const hevyTemplates = readJsonFixture<Array<{ title: string }>>('hevyExercises.json');
  const snapshot = readJsonFixture<{
    normalizedCollisionCount: number;
  }>('hevyAuditSnapshot.json');

  const collisions = buildNormalizedTitleCollisionMap(
    hevyTemplates.map((template) => template.title),
  );

  assert.equal(collisions.size, snapshot.normalizedCollisionCount);
});
