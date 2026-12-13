import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ownerReadWindow,
  validateFederationOwnerRead,
} from '../src/federation-owner-reads.js';
const home = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const id = '11111111-1111-4111-8111-111111111111',
  peerId = '22222222-2222-4222-8222-222222222222';
const context = {
  canonicalOrigin: home,
  instanceId: '33333333-3333-4333-8333-333333333333',
  ownerId: '44444444-4444-4444-8444-444444444444',
  origins: [home, remote],
};
const peer = `${remote}/federation/actors/${peerId}`,
  actor = `${home}/federation/actors/${id}`;
const card = {
  actor_uri: peer,
  canonical_origin: remote,
  instance_id: '55555555-5555-4555-8555-555555555555',
  key_epoch: 1,
  key_sha256: 'a'.repeat(64),
  discovery_sha256: 'b'.repeat(64),
  handle: 'remote_actor',
  display_name: 'Chosen remote name',
  biography: '',
};
const follow = {
  '@context': 'https://www.w3.org/ns/activitystreams',
  id: `${home}/federation/activities/${id}`,
  type: 'Follow',
  actor,
  object: peer,
  to: [peer],
};
const relationship = {
  follow_id: follow.id,
  original_follow: JSON.stringify(follow),
  peer_actor: peer,
  state: 'accepted',
  revision: 2,
  card,
};
const page = () => ({
  federation_owner_read_version: 1,
  actor_id: id,
  peers: [card],
  next_before: null,
});
const relationships = () => ({
  federation_owner_read_version: 1,
  actor_id: id,
  direction: 'outgoing',
  relationships: [relationship],
  next_before: null,
});
void test('owner queries are bounded, closed and qualified without remote fetch', () => {
  assert.deepEqual(
    ownerReadWindow('/api/v1/federation/peers', false, context.origins),
    { limit: 20, before: null },
  );
  assert.deepEqual(
    ownerReadWindow(
      `/api/v1/federation/relationships?direction=incoming&limit=50&before=${encodeURIComponent(follow.id)}`,
      true,
      context.origins,
    ),
    { direction: 'incoming', limit: 50, before: follow.id },
  );
  for (const query of [
    'limit=0',
    'limit=51',
    'limit=01',
    'limit=1&limit=2',
    'owner_id=private',
    'direction=incoming',
    'before=',
    'before=https%3A%2F%2Fevil.test%2Ffederation%2Factors%2F' + id,
  ])
    assert.throws(() =>
      ownerReadWindow(
        `/api/v1/federation/peers?${query}`,
        false,
        context.origins,
      ),
    );
  for (const query of [
    '',
    'direction=both',
    'direction=incoming&direction=outgoing',
  ])
    assert.throws(() =>
      ownerReadWindow(
        `/api/v1/federation/relationships?${query}`,
        true,
        context.origins,
      ),
    );
});
void test('chosen public peer projection rejects private expansion and identity substitution', () => {
  const window = { limit: 20, before: null };
  assert.deepEqual(
    validateFederationOwnerRead(page(), window, context),
    page(),
  );
  for (const delta of [
    { private_email: 'PRIVATE' },
    { actor_uri: actor },
    { canonical_origin: home },
    { instance_id: context.instanceId },
    { key_epoch: 0 },
    { key_sha256: 'bad' },
    { discovery_sha256: 'bad' },
    { display_name: '\u202eprivate' },
    { handle: 'BAD' },
    { avatar: { url: 'private' } },
  ])
    assert.throws(() =>
      validateFederationOwnerRead(
        { ...page(), peers: [{ ...card, ...delta }] },
        window,
        context,
      ),
    );
  for (const delta of [
    { actor_id: context.ownerId },
    { actor_id: 'bad' },
    { private_profile: 'PRIVATE' },
    { federation_owner_read_version: 2 },
    { next_before: peer },
  ])
    assert.throws(() =>
      validateFederationOwnerRead({ ...page(), ...delta }, window, context),
    );
});
void test('relationship records preserve closed original Follow and reject direction and peer substitution', () => {
  const window = { limit: 20, before: null, direction: 'outgoing' as const };
  assert.deepEqual(
    validateFederationOwnerRead(relationships(), window, context),
    relationships(),
  );
  assert.doesNotThrow(() =>
    validateFederationOwnerRead(
      {
        ...relationships(),
        relationships: [{ ...relationship, state: 'revoked', card: null }],
      },
      window,
      context,
    ),
  );
  for (const delta of [
    { follow_id: `${remote}/federation/activities/${id}` },
    { original_follow: follow },
    { original_follow: JSON.stringify({ ...follow, owner: 'PRIVATE' }) },
    {
      original_follow: JSON.stringify({
        ...follow,
        actor: peer,
        object: actor,
        to: [actor],
      }),
    },
    { peer_actor: actor },
    { state: 'unknown' },
    { revision: 0 },
    { card: { ...card, actor_uri: `${remote}/federation/actors/${id}` } },
  ])
    assert.throws(() =>
      validateFederationOwnerRead(
        { ...relationships(), relationships: [{ ...relationship, ...delta }] },
        window,
        context,
      ),
    );
  assert.throws(() =>
    validateFederationOwnerRead(
      { ...relationships(), direction: 'incoming' },
      window,
      context,
    ),
  );
});
void test('pagination enforces descending full identifiers, requested boundary, bounded size and exact continuation', () => {
  const window = { limit: 1, before: null };
  assert.doesNotThrow(() =>
    validateFederationOwnerRead(
      { ...page(), next_before: peer },
      window,
      context,
    ),
  );
  assert.throws(() =>
    validateFederationOwnerRead(
      { ...page(), peers: [card, card] },
      window,
      context,
    ),
  );
  assert.throws(() =>
    validateFederationOwnerRead(page(), { limit: 1, before: peer }, context),
  );
  assert.throws(() =>
    validateFederationOwnerRead(
      { ...page(), next_before: actor },
      window,
      context,
    ),
  );
  assert.throws(() =>
    validateFederationOwnerRead(
      { ...page(), peers: [], next_before: peer },
      window,
      context,
    ),
  );
});
