import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../src/errors.js';
import { validateVersionedPublication } from '../src/publication-recipient-routes.js';
const actor = '99999999-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555';
const view = () => ({
  publication_read_version: 2,
  publication_revision: 2,
  actor_id: actor,
  post_id: post,
  published_at: '2026-10-15T01:00:00.000Z',
  updated_at: '2026-10-15T02:00:00.000Z',
  audience: 'private',
  caption: 'Chosen edit',
  projection: {
    schema_version: 1,
    kind: 'routine_template',
    template_version: 1,
    exercises: [],
  },
  media: [],
});
function rejected(raw: unknown) {
  assert.throws(
    () => validateVersionedPublication(raw),
    (e: unknown) =>
      e instanceof ApiError &&
      e.statusCode === 502 &&
      !e.message.includes('PRIVATE'),
  );
}
void test('explicit v2 projection accepts current revisions and preserves version/time', () => {
  for (const publication_revision of [1, 2, 2147483647])
    assert.deepEqual(
      validateVersionedPublication({ ...view(), publication_revision }),
      { ...view(), publication_revision },
    );
});
void test('v2 projection refuses unknown versions, unbounded revision and noncanonical update time', () => {
  for (const delta of [
    { publication_read_version: 1 },
    { publication_read_version: 3 },
    { publication_revision: 0 },
    { publication_revision: 2147483648 },
    { publication_revision: 1.5 },
    { updated_at: null },
    { updated_at: '2026-02-30T00:00:00.000Z' },
    { updated_at: '2026-10-15T02:00:00Z' },
    { actor_id: post },
    { owner_id: 'PRIVATE' },
  ])
    rejected({ ...view(), ...delta });
  const missing: Partial<ReturnType<typeof view>> = view();
  delete missing.updated_at;
  rejected(missing);
});
void test('v2 reconstruction rejects private projection fields and media identity/slot confusion', () => {
  rejected({
    ...view(),
    projection: { ...view().projection, private_workout_id: 'PRIVATE' },
  });
  const media = {
    asset_id: '77777777-2222-4333-8444-555555555555',
    slot: 0,
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: 100,
    sha256: '0'.repeat(64),
  };
  for (const v of [
    [{ ...media, asset_id: actor }],
    [{ ...media, asset_id: post }],
    [{ ...media, slot: 1 }],
    [media, media],
    [{ ...media, storage_path: 'PRIVATE' }],
  ])
    rejected({ ...view(), media: v });
  const poisoned = Object.assign(
    Object.create({ toJSON: () => ({ private: 'PRIVATE' }) }),
    media,
  ) as unknown;
  assert(
    !JSON.stringify(
      validateVersionedPublication({ ...view(), media: [poisoned] }),
    ).includes('PRIVATE'),
  );
});

void test('v2 projection uses parsed manifest primitives after nested scalar toJSON', () => {
  let calls = 0;
  const media = {
    asset_id: '77777777-2222-4333-8444-555555555555',
    slot: 0,
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: 100,
    sha256: { toJSON: () => (++calls === 1 ? '0'.repeat(64) : 'PRIVATE') },
  };
  const result = validateVersionedPublication({ ...view(), media: [media] });
  assert(!JSON.stringify(result).includes('PRIVATE'));
  assert.deepEqual(result.media, [{ ...media, sha256: '0'.repeat(64) }]);
});
