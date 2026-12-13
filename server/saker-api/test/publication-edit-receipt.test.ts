import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../src/errors.js';
import { parsePublicationEditInput } from '../src/publication-edit-input.js';
import { validatePublicationEditReceipt } from '../src/publication-edit-receipt.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
const principal = {
  subject: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  accessToken: 'synthetic-token',
} as AuthenticatedPrincipal;
const operation = '0199a600-0000-7000-8000-000000000001';
const post = '33333333-3333-4333-8333-333333333333';
const actor = '44444444-4444-4444-8444-444444444444';
const review = {
  publication_version: 1,
  caption: 'Chosen exact',
  audience: 'followers',
  projection: {
    schema_version: 1,
    kind: 'routine_template',
    template_version: 1,
    exercises: [],
  },
  media: [],
};
const input = () =>
  parsePublicationEditInput(
    Buffer.from(
      JSON.stringify({
        publication_edit_version: 1,
        post_id: post,
        expected_revision: 4,
        review_json: JSON.stringify(review),
      }),
    ),
  );
const prepared = () => ({
  publication_edit_version: 1,
  operation_id: operation,
  actor_id: actor,
  post_id: post,
  expected_revision: 4,
  publication_revision: null,
  review_sha256: input().reviewed.sha256,
  visibility: 'followers',
  state: 'prepared',
  committed_at: null,
  media: [],
});
const published = () => ({
  ...prepared(),
  state: 'published',
  publication_revision: 5,
  committed_at: '2026-10-15T10:00:00.000Z',
});
function reject(raw: unknown) {
  assert.throws(
    () => validatePublicationEditReceipt(raw, principal, operation, input()),
    (e: unknown) =>
      e instanceof ApiError &&
      e.statusCode === 502 &&
      !e.message.includes('PRIVATE'),
  );
}
void test('edit receipt matches exact operation, reviewed bytes and CAS while sanitizing serialization', () => {
  const raw = Object.assign(
    Object.create({ toJSON: () => ({ secret: 'PRIVATE' }) }),
    published(),
  ) as unknown;
  const v = validatePublicationEditReceipt(raw, principal, operation, input());
  assert.equal(v.publication_revision, 5);
  assert.equal(v.expected_revision, 4);
  assert.equal(v.post_id, post);
  assert(!JSON.stringify(v).includes('PRIVATE'));
  assert.deepEqual(
    validatePublicationEditReceipt(prepared(), principal, operation, input()),
    prepared(),
  );
});
void test('receipt refuses changed target/review/CAS and additional private fields', () => {
  for (const delta of [
    { post_id: principal.subject },
    { expected_revision: 3 },
    { review_sha256: '0'.repeat(64) },
    { visibility: 'public' },
    { owner_id: 'PRIVATE' },
    { operation_id: '0199a600-0000-7000-8000-000000000002' },
    { actor_id: post },
  ])
    reject({ ...published(), ...delta });
});
void test('prepared and published revisions/timestamps cannot masquerade as each other', () => {
  for (const delta of [
    { publication_revision: null },
    { publication_revision: 4 },
    { publication_revision: 6 },
    { committed_at: null },
    { committed_at: '2026-02-30T00:00:00.000Z' },
    { committed_at: '2026-10-15T10:00:00Z' },
  ])
    reject({ ...published(), ...delta });
  reject({ ...prepared(), publication_revision: 5 });
  reject({ ...prepared(), committed_at: '2026-10-15T10:00:00.000Z' });
});
void test('status bounds remain strict without a live review context', () => {
  for (const expected_revision of [0, 2147483647, 1.5, '4'])
    assert.throws(
      () =>
        validatePublicationEditReceipt(
          { ...prepared(), expected_revision },
          principal,
          operation,
        ),
      ApiError,
    );
  assert.deepEqual(
    validatePublicationEditReceipt(published(), principal, operation),
    published(),
  );
});

void test('status rejects duplicate or identity-colliding assets and incomplete published media', () => {
  const asset = {
    asset_id: '55555555-5555-4555-8555-555555555555',
    uploaded: true,
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: 100,
    sha256: '0'.repeat(64),
  };
  for (const media of [
    [asset, asset],
    [{ ...asset, asset_id: actor }],
    [{ ...asset, uploaded: false }],
    [{ ...asset, width: 1201 }],
    [{ ...asset, byte_length: 8388609 }],
    [{ ...asset, private_path: 'PRIVATE' }],
  ])
    assert.throws(
      () =>
        validatePublicationEditReceipt(
          { ...published(), media },
          principal,
          operation,
        ),
      ApiError,
    );
  assert.equal(
    validatePublicationEditReceipt(
      { ...prepared(), media: [{ ...asset, uploaded: false }] },
      principal,
      operation,
    ).media[0]?.uploaded,
    false,
  );
  // A valid status asset cannot bypass an exact review that has no such image.
  reject({ ...published(), media: [asset] });
  const boundary = {
    ...published(),
    expected_revision: 2147483646,
    publication_revision: 2147483647,
  };
  assert.equal(
    validatePublicationEditReceipt(boundary, principal, operation)
      .publication_revision,
    2147483647,
  );
});
