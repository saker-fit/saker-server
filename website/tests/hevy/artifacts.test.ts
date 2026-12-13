import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditHevyMappings } from '../../lib/hevy/audit.ts';
import {
  HEVY_EXERCISE_CATALOG_SHA256,
  HEVY_EXERCISE_RESOLUTION_MAP,
  HEVY_EXERCISE_SENTINEL_UUIDS,
  HEVY_EXERCISE_TITLE_BUCKET_COUNTS,
} from '../../builder/hevyExerciseMap.ts';
import type { ExerciseCandidate, HevyExerciseMeta } from '../../lib/hevy/types.ts';

function readJsonFixture<T>(relativePath: string): T {
  return JSON.parse(
    fs.readFileSync(new URL(`./fixtures/${relativePath}`, import.meta.url), 'utf8'),
  ) as T;
}

function buildAudit() {
  const catalog = readJsonFixture<ExerciseCandidate[]>('catalogExercises.json');
  const hevyTemplates = readJsonFixture<Array<{ title: string; meta: HevyExerciseMeta }>>(
    'hevyExercises.json',
  );
  const snapshot = readJsonFixture<{
    generatedAt: string;
    hevyTitleCount: number;
    bucketCounts: typeof HEVY_EXERCISE_TITLE_BUCKET_COUNTS;
    currentMapRegressionCount: number;
  }>('hevyAuditSnapshot.json');

  return {
    snapshot,
    audit: auditHevyMappings({
      templates: hevyTemplates,
      catalogExercises: catalog,
      currentResolutionMap: HEVY_EXERCISE_RESOLUTION_MAP,
      catalogSha256: HEVY_EXERCISE_CATALOG_SHA256,
      generatedAt: snapshot.generatedAt,
    }),
  };
}

test('generated audit stays aligned with the committed snapshot baseline', () => {
  const { snapshot, audit } = buildAudit();
  assert.deepEqual(audit.snapshot, snapshot);
  assert.deepEqual(HEVY_EXERCISE_TITLE_BUCKET_COUNTS, snapshot.bucketCounts);
});

test('bucket totals and sentinel manifest match the generated map', () => {
  const { snapshot, audit } = buildAudit();
  const titleTotal = Object.values(snapshot.bucketCounts).reduce((sum, count) => sum + count, 0);

  assert.equal(titleTotal, snapshot.hevyTitleCount);
  assert.deepEqual(
    [...HEVY_EXERCISE_SENTINEL_UUIDS].sort(),
    [...audit.sentinelIds].sort(),
  );
});

test('no unique-proof match remains unmapped and no map entry escapes its proof candidate set', () => {
  const { audit } = buildAudit();

  for (const reviewRow of audit.reviewRows) {
    const mappedValue = HEVY_EXERCISE_RESOLUTION_MAP[reviewRow.title] ?? null;

    if (reviewRow.bucket === 'unique_direct_match') {
      assert.ok(mappedValue, `Expected unique proof match to stay mapped: ${reviewRow.title}`);
      assert.equal(mappedValue, reviewRow.newMappedValue);
    }

    if (mappedValue) {
      assert.equal(
        reviewRow.bucket,
        'unique_direct_match',
        `Mapped entry should only exist for unique proof matches: ${reviewRow.title}`,
      );
      assert.ok(
        reviewRow.candidateIds.includes(mappedValue),
        `Mapped entry resolved outside proof candidates: ${reviewRow.title}`,
      );
    }
  }
});
