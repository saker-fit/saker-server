import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { ApiError } from '../src/errors.js';
import { ValidatedActorCardReview } from '../src/actor-card-review.js';
const review = () => ({
  actor_card_version: 1,
  handle: 'chosen_handle',
  display_name: 'Chosen display name',
  biography: 'Chosen biography',
  avatar: null as unknown,
});
const parse = (value: unknown) =>
  ValidatedActorCardReview.parse(Buffer.from(JSON.stringify(value), 'utf8'));
void test('actor card freezes only explicit chosen values and exact original review bytes', () => {
  const value = review(),
    raw = JSON.stringify(value, null, 2),
    result = ValidatedActorCardReview.parse(Buffer.from(raw));
  assert.equal(result.text, raw);
  assert.equal(result.sha256, createHash('sha256').update(raw).digest('hex'));
  assert.deepEqual(result.value, value);
  assert(Object.isFrozen(result));
  assert(Object.isFrozen(result.value));
  assert.equal(
    parse({
      ...value,
      display_name: '😀'.repeat(80),
      biography: '😀'.repeat(500),
    }).value.display_name.length,
    160,
  );
  assert.equal(parse({ ...value, biography: '' }).value.biography, '');
});
void test('actor card rejects private identifiers, profile hydration, handles, controls and scalar overflow', () => {
  const bad: unknown[] = [
    { ...review(), owner_id: 'PRIVATE' },
    { ...review(), actor_id: 'PRIVATE' },
    { ...review(), email: 'PRIVATE' },
    { ...review(), avatar_url: 'https://example.invalid/private' },
    ...[
      'A_handle',
      'x',
      'user@example.invalid',
      'x.y',
      'https://x',
      ' chosen',
      'a'.repeat(31),
    ].map((handle) => ({ ...review(), handle })),
    ...[
      '',
      ' chosen',
      '😀'.repeat(81),
      'private\u0085',
      'hidden\u202e',
      '\ud800',
      'name\nline',
    ].map((display_name) => ({ ...review(), display_name })),
    ...['😀'.repeat(501), ' hidden', 'hidden\u0085', 'hidden\u2066'].map(
      (biography) => ({ ...review(), biography }),
    ),
    { ...review(), actor_card_version: 2 },
  ];
  for (const value of bad) assert.throws(() => parse(value), ApiError);
});
void test('actor avatars accept only a closed transformed PNG manifest, never a source URL or path', () => {
  const avatar = {
    mime_type: 'image/png',
    width: 2,
    height: 1,
    byte_length: 100,
    sha256: 'a'.repeat(64),
  };
  const result = parse({ ...review(), avatar });
  assert.deepEqual(result.value.avatar, avatar);
  assert(Object.isFrozen(result.value.avatar));
  for (const value of [
    { ...avatar, url: 'https://example.invalid/private' },
    { ...avatar, storage_path: 'PRIVATE' },
    { ...avatar, asset_id: 'caller-selected' },
    { ...avatar, mime_type: 'image/svg+xml' },
    { ...avatar, width: 0 },
    { ...avatar, height: 1201 },
    { ...avatar, byte_length: 8388609 },
    { ...avatar, sha256: 'A'.repeat(64) },
  ])
    assert.throws(() => parse({ ...review(), avatar: value }), ApiError);
});
void test('actor card refuses duplicate keys, invalid UTF8, BOM and oversized input before interpretation', () => {
  for (const raw of [
    Buffer.from('{"actor_card_version":1,"actor_card_version":1}'),
    Buffer.from([0xc3, 0x28]),
    Buffer.concat([
      Buffer.from([239, 187, 191]),
      Buffer.from(JSON.stringify(review())),
    ]),
    Buffer.alloc(8193, 32),
  ])
    assert.throws(() => ValidatedActorCardReview.parse(raw), ApiError);
});
