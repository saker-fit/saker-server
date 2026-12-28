import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import {
  personalKeysWanted,
  personalSummaryPath,
  PgPersonalKeyStore,
  type PersonalKeyStore,
} from '../src/personal-keys.js';
import { UnavailableSyncStore } from '../src/store.js';

const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL('https://saker.test/auth/v1'),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
const key = `skr_${'aB3_-'.repeat(8)}xyz`;
const hash = createHash('sha256').update(key).digest('hex');

function app(personalKeys?: PersonalKeyStore) {
  return buildApp({
    authVerifier: {
      verifyBearerToken: () => Promise.reject(new Error('no sessions')),
    },
    config,
    store: new UnavailableSyncStore(),
    ...(personalKeys === undefined ? {} : { personalKeys }),
  });
}

void test('a key reads its summary, and nothing else opens it', async () => {
  const asked: string[] = [];
  const server = await app({
    summary: (value) => {
      asked.push(value);
      return Promise.resolve(value === hash ? { version: 1 } : null);
    },
  });
  try {
    const read = (authorization?: string) =>
      server.inject({
        method: 'GET',
        url: personalSummaryPath,
        headers: authorization === undefined ? {} : { authorization },
      });
    const good = await read(`Bearer ${key}`);
    assert.equal(good.statusCode, 200);
    assert.deepEqual(good.json(), { version: 1 });
    assert.equal(good.headers['cache-control'], 'private, no-store');
    assert.deepEqual(asked, [hash]);

    const other = `Bearer skr_${'x'.repeat(43)}`;
    for (const [authorization, reaches] of [
      [undefined, false],
      ['Bearer a.session.token', false],
      [`Bearer ${key}x`, false],
      [key, false],
      [other, true],
    ] as const) {
      asked.length = 0;
      const refused = await read(authorization);
      assert.equal(refused.statusCode, 401, authorization);
      assert.equal(asked.length > 0, reaches, authorization);
      assert.ok(!refused.body.includes('skr_'));
    }

    // A key is not a session.
    const session = await server.inject({
      method: 'POST',
      url: '/api/v1/sync/snapshot',
      headers: { authorization: `Bearer ${key}` },
      payload: {},
    });
    assert.ok(session.statusCode >= 400);

    const discovery = await server.inject('/.well-known/saker');
    assert.ok(
      discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('personal_keys_v1'),
    );
  } finally {
    await server.close();
  }
});

void test('without the database there is no route and no capability', async () => {
  const server = await app();
  try {
    assert.equal((await server.inject(personalSummaryPath)).statusCode, 404);
    assert.ok(
      !(await server.inject('/.well-known/saker')).body.includes(
        'personal_keys_v1',
      ),
    );
  } finally {
    await server.close();
  }
  assert.equal(personalKeysWanted({}), false);
  const database = { SAKER_SEMANTIC_DATABASE_URL: 'postgres://x' };
  assert.equal(personalKeysWanted(database), true);
  assert.equal(
    personalKeysWanted({ ...database, SAKER_PERSONAL_KEYS_ENABLED: 'false' }),
    false,
  );
  assert.throws(() => personalKeysWanted({ SAKER_PERSONAL_KEYS_ENABLED: 'x' }));
});

void test('a database error says nothing about the database or the key', async () => {
  const store = new PgPersonalKeyStore({
    query: () => Promise.reject(new Error(`secret ${hash}`)),
  });
  await assert.rejects(store.summary(hash), (error: Error) => {
    assert.ok(!error.message.includes('secret'));
    return true;
  });
});
