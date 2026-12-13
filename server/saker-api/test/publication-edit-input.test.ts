import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { ApiError } from '../src/errors.js';
import { maximumPublicationReviewBytes } from '../src/publication-review.js';
import {
  maximumPublicationEditRequestBytes,
  parsePublicationEditInput,
} from '../src/publication-edit-input.js';
const post = '88888888-aaaa-4333-8444-555555555555';
const review = () => ({
  publication_version: 1,
  caption: 'Chosen \u{1f3cb}',
  audience: 'private',
  projection: {
    schema_version: 1,
    kind: 'workout_summary',
    metrics_version: 'external-load-volume-v1',
    evidence_class: 'self_claimed',
  },
  media: [],
});
const input = () => ({
  publication_edit_version: 1,
  post_id: post,
  expected_revision: 1,
  review_json: JSON.stringify(review(), null, 2),
});
function parse(value: unknown) {
  return parsePublicationEditInput(Buffer.from(JSON.stringify(value)));
}
function rejected(value: unknown) {
  assert.throws(
    () => parse(value),
    (e: unknown) =>
      e instanceof ApiError &&
      e.statusCode === 400 &&
      !e.message.includes('PRIVATE'),
  );
}
void test('edit parser retains exact detached UTF8 review and immutable CAS selectors', () => {
  const v = input(),
    bytes = Buffer.from(JSON.stringify(v)),
    result = parsePublicationEditInput(bytes);
  bytes.fill(0);
  assert.equal(result.postId, post);
  assert.equal(result.expectedRevision, 1);
  assert.equal(result.reviewed.reviewJson, v.review_json);
  assert.equal(
    result.reviewed.sha256,
    createHash('sha256').update(v.review_json).digest('hex'),
  );
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.reviewed.review));
});
void test('edit selector revision and authority fields are closed and bounded', () => {
  for (const expected_revision of [
    0,
    -1,
    1.2,
    2147483647,
    Number.MAX_SAFE_INTEGER,
    '1',
    null,
  ])
    rejected({ ...input(), expected_revision });
  for (const post_id of [
    null,
    'https://private.example/record',
    post.toUpperCase(),
    'workout-id',
  ])
    rejected({ ...input(), post_id });
  for (const field of [
    'owner_id',
    'account_id',
    'private_workout',
    'source',
    'metadata',
    'verified',
  ])
    rejected({ ...input(), [field]: 'PRIVATE' });
  rejected({ ...input(), publication_edit_version: 2 });
  assert.equal(
    parse({ ...input(), expected_revision: 2147483646 }).expectedRevision,
    2147483646,
  );
});
void test('edit cannot bypass existing detached projection/media exclusion rules', () => {
  for (const field of [
    'gps',
    'hr_zone_data',
    'body_mass_kg',
    'workout_id',
    'owner_id',
    'verified',
  ]) {
    rejected({
      ...input(),
      review_json: JSON.stringify({ ...review(), [field]: 'PRIVATE' }),
    });
    rejected({
      ...input(),
      review_json: JSON.stringify({
        ...review(),
        projection: { ...review().projection, [field]: 'PRIVATE' },
      }),
    });
  }
});
void test('outer and nested duplicate members never enter frozen review storage', () => {
  const v = input(),
    outer = JSON.stringify(v);
  assert.throws(
    () =>
      parsePublicationEditInput(
        Buffer.from(
          outer.replace(
            '"expected_revision":1',
            '"expected_revision":1,"expected_revision":2',
          ),
        ),
      ),
    ApiError,
  );
  rejected({
    ...v,
    review_json: v.review_json.replace(
      '"caption":',
      '"caption":"PRIVATE","caption":',
    ),
  });
});
void test('edit rejects malformed UTF8, BOM, lone surrogate and bounded outer payload', () => {
  for (const b of [
    Buffer.alloc(0),
    Buffer.from([0xc0, 0x80]),
    Buffer.concat([
      Buffer.from([239, 187, 191]),
      Buffer.from(JSON.stringify(input())),
    ]),
    Buffer.alloc(maximumPublicationEditRequestBytes + 1, 32),
  ])
    assert.throws(() => parsePublicationEditInput(b), ApiError);
  rejected({
    ...input(),
    review_json: '{"caption":"' + String.fromCharCode(0xd800) + '"}',
  });
});

void test('valid maximally escaped outer envelope preserves a full bounded exact review', () => {
  const base = input(),
    compact = base.review_json;
  const exact =
    compact +
    ' '.repeat(maximumPublicationReviewBytes - Buffer.byteLength(compact));
  const encoded =
    '"' +
    exact
      .split('')
      .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      .join('') +
    '"';
  const outer = JSON.stringify({ ...base, review_json: '' }).replace(
    '"review_json":""',
    '"review_json":' + encoded,
  );
  const bytes = Buffer.from(outer);
  assert(bytes.length > 1024 * 1024);
  assert(bytes.length <= maximumPublicationEditRequestBytes);
  assert.equal(parsePublicationEditInput(bytes).reviewed.reviewJson, exact);
});
