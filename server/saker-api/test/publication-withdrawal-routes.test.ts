import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { PublicationStore } from '../src/publication-store.js';
import type {
  PublicationWithdrawalStore,
  PublicationVersionedWithdrawalStore,
} from '../src/publication-withdrawal-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  withdrawal = '77777777-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555';
const path = `/api/v1/social-publications/${post}`,
  headers = { authorization: 'Bearer owner-token' };
const receipt = () => ({
  withdrawal_version: 1,
  publication_revision: 2,
  actor_id: actor,
  post_id: post,
  withdrawal_id: withdrawal,
  withdrawn_at: '2026-10-15T07:00:00.000Z',
});
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://a.example/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://a.example/auth/v1'),
  canonicalOrigin: new URL('https://a.example'),
  host: '127.0.0.1',
  instanceId: actor,
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'synthetic-public-key',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};

class RecordingWithdrawals implements PublicationWithdrawalStore {
  calls: unknown[] = [];
  value: unknown = receipt();
  withdraw(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'withdraw', principal, postId });
    return Promise.resolve(this.value);
  }
  withdrawalStatus(
    principal: AuthenticatedPrincipal,
    postId: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'status', principal, postId });
    return Promise.resolve(this.value);
  }
}
async function makeApp(
  withdrawals?: PublicationWithdrawalStore,
  hasSession = true,
  versionedWithdrawals?: PublicationVersionedWithdrawalStore,
) {
  const unused = () => Promise.reject(new Error('writer must not run'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(withdrawals === undefined ? {} : { withdrawals }),
    ...(versionedWithdrawals === undefined ? {} : { versionedWithdrawals }),
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token !== 'owner-token') throw authenticationRequired();
        return Promise.resolve({
          subject: owner,
          accessToken: token,
          ...(hasSession ? { sessionId: session } : {}),
        });
      },
    },
  });
}
void test('withdrawal routes remain dark without explicit owned composition', async () => {
  const app = await makeApp();
  try {
    assert.equal(
      (await app.inject({ method: 'DELETE', url: path, headers })).statusCode,
      404,
    );
    assert.equal(
      (await app.inject({ url: path + '/withdrawal', headers })).statusCode,
      404,
    );
  } finally {
    await app.close();
  }
});
void test('withdrawal and repair return the same separate revision2 acknowledgment with server principal only', async () => {
  const store = new RecordingWithdrawals(),
    app = await makeApp(store);
  try {
    for (const request of [
      { method: 'DELETE' as const, url: path },
      { method: 'DELETE' as const, url: path },
      { method: 'GET' as const, url: path + '/withdrawal' },
    ]) {
      const reply = await app.inject({ ...request, headers });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), receipt());
      assert.equal(reply.headers['cache-control'], 'no-store');
    }
    assert.deepEqual(store.calls, [
      {
        kind: 'withdraw',
        principal: {
          subject: owner,
          sessionId: session,
          accessToken: 'owner-token',
        },
        postId: post,
      },
      {
        kind: 'withdraw',
        principal: {
          subject: owner,
          sessionId: session,
          accessToken: 'owner-token',
        },
        postId: post,
      },
      {
        kind: 'status',
        principal: {
          subject: owner,
          sessionId: session,
          accessToken: 'owner-token',
        },
        postId: post,
      },
    ]);
  } finally {
    await app.close();
  }
});
void test('missing subject session and owner-injected selectors never enter withdrawal store', async () => {
  const store = new RecordingWithdrawals(),
    app = await makeApp(store),
    noSession = await makeApp(store, false);
  try {
    assert.equal(
      (await app.inject({ method: 'DELETE', url: path })).statusCode,
      401,
    );
    assert.equal(
      (await noSession.inject({ method: 'DELETE', url: path, headers }))
        .statusCode,
      401,
    );
    for (const request of [
      { method: 'DELETE' as const, url: path + '?owner=' + owner },
      {
        method: 'DELETE' as const,
        url: path,
        headers: { ...headers, 'content-type': 'application/json' },
        payload: JSON.stringify({ owner_id: owner }),
      },
      {
        method: 'DELETE' as const,
        url: '/api/v1/social-publications/not-an-id',
      },
      { method: 'GET' as const, url: path + '/withdrawal?post=' + post },
    ]) {
      assert.equal((await app.inject({ headers, ...request })).statusCode, 400);
    }
    assert.deepEqual(store.calls, []);
  } finally {
    await app.close();
    await noSession.close();
  }
});
void test('malformed, private-field, wrong-target and forged withdrawal acknowledgments fail closed', async () => {
  const store = new RecordingWithdrawals(),
    app = await makeApp(store);
  try {
    for (const value of [
      null,
      [],
      {},
      { ...receipt(), owner_id: 'PRIVATE' },
      { ...receipt(), operation_id: 'PRIVATE' },
      { ...receipt(), publication_revision: 1 },
      { ...receipt(), withdrawal_version: 2 },
      { ...receipt(), post_id: withdrawal },
      { ...receipt(), actor_id: owner },
      { ...receipt(), withdrawal_id: actor },
      { ...receipt(), withdrawn_at: '2026-02-31T07:00:00.000Z' },
    ]) {
      store.value = value;
      const reply = await app.inject({ method: 'DELETE', url: path, headers });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
      assert.equal(reply.headers['cache-control'], 'no-store');
    }
  } finally {
    await app.close();
  }
});

void test('withdrawal status rejects ignored GET payload framing before store access', async () => {
  const store = new RecordingWithdrawals(),
    app = await makeApp(store);
  try {
    for (const framing of [
      { 'content-length': '7' },
      { 'transfer-encoding': 'chunked' },
    ]) {
      const reply = await app.inject({
        url: path + '/withdrawal',
        headers: { ...headers, ...framing },
        payload: 'PRIVATE',
      });
      assert.equal(reply.statusCode, 400);
    }
    assert.deepEqual(store.calls, []);
    assert.equal(
      (
        await app.inject({
          url: path + '/withdrawal',
          headers: { ...headers, 'content-length': '0' },
        })
      ).statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
void test('withdrawal receipt serializes reconstructed checked fields only', async () => {
  const store = new RecordingWithdrawals(),
    app = await makeApp(store);
  try {
    const value: unknown = Object.assign(
      Object.create({ toJSON: () => ({ secret: 'PRIVATE' }) }) as object,
      receipt(),
    );
    store.value = value;
    const reply = await app.inject({ method: 'DELETE', url: path, headers });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), receipt());
    assert(!reply.body.includes('PRIVATE'));
  } finally {
    await app.close();
  }
});

void test('explicit v2 withdrawal and recovery expose true terminal revision through separate installed collaborator', async () => {
  const old = new RecordingWithdrawals(),
    seen: unknown[] = [];
  const value = {
    ...receipt(),
    withdrawal_version: 2,
    publication_revision: 8,
  };
  const v2: PublicationVersionedWithdrawalStore = {
    withdrawV2(principal, postId) {
      seen.push({ kind: 'withdraw', principal, postId });
      return Promise.resolve(value);
    },
    withdrawalStatusV2(principal, postId) {
      seen.push({ kind: 'status', principal, postId });
      return Promise.resolve(value);
    },
  };
  const app = await makeApp(old, true, v2),
    absent = await makeApp(old);
  try {
    for (const method of ['DELETE', 'GET'] as const) {
      const url = path + (method === 'GET' ? '/withdrawal' : '');
      assert.equal(
        (
          await absent.inject({
            method,
            url: url + '?withdrawal_version=2',
            headers,
          })
        ).statusCode,
        400,
      );
      for (const suffix of [
        '?withdrawal_version=1',
        '?withdrawal_version=02',
        '?withdrawal_version=2&owner=x',
        '?withdrawal_version=2&withdrawal_version=2',
      ]) {
        assert.equal(
          (await app.inject({ method, url: url + suffix, headers })).statusCode,
          400,
        );
      }
      assert.deepEqual(old.calls, []);
      assert.deepEqual(
        seen,
        method === 'DELETE'
          ? []
          : [
              {
                kind: 'withdraw',
                principal: {
                  subject: owner,
                  sessionId: session,
                  accessToken: 'owner-token',
                },
                postId: post,
              },
            ],
      );
      const reply = await app.inject({
        method,
        url: url + '?withdrawal_version=2',
        headers,
      });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), value);
      assert.equal(reply.headers['cache-control'], 'no-store');
    }
    assert.deepEqual(
      seen,
      ['withdraw', 'status'].map((kind) => ({
        kind,
        principal: {
          subject: owner,
          sessionId: session,
          accessToken: 'owner-token',
        },
        postId: post,
      })),
    );
    const legacy = await app.inject({ method: 'DELETE', url: path, headers });
    assert.deepEqual(legacy.json(), receipt());
  } finally {
    await app.close();
    await absent.close();
  }
});
void test('v2 withdrawal rejects old wire shape, invalid terminal revisions and body framing before transport', async () => {
  const old = new RecordingWithdrawals();
  let calls = 0;
  let value: unknown = receipt();
  const v2: PublicationVersionedWithdrawalStore = {
    withdrawV2() {
      calls++;
      return Promise.resolve(value);
    },
    withdrawalStatusV2() {
      calls++;
      return Promise.resolve(value);
    },
  };
  const app = await makeApp(old, true, v2),
    noSession = await makeApp(old, false, v2);
  try {
    for (const method of ['DELETE', 'GET'] as const) {
      const url =
        path +
        (method === 'GET' ? '/withdrawal' : '') +
        '?withdrawal_version=2';
      assert.equal(
        (await noSession.inject({ method, url, headers })).statusCode,
        401,
      );
      for (const framing of [
        { 'content-length': '7' },
        { 'transfer-encoding': 'chunked' },
      ]) {
        assert.equal(
          (
            await app.inject({
              method,
              url,
              headers: { ...headers, 'content-type': 'text/plain', ...framing },
              payload: 'PRIVATE',
            })
          ).statusCode,
          400,
        );
      }
      assert.equal(calls, 0);
    }
    const url = path + '/withdrawal?withdrawal_version=2';
    for (const invalid of [
      receipt(),
      ...[null, 1, 2.5, '3', 2147483649].map((publication_revision) => ({
        ...receipt(),
        withdrawal_version: 2,
        publication_revision,
      })),
      {
        ...receipt(),
        withdrawal_version: 2,
        publication_revision: 3,
        owner_id: 'PRIVATE',
      },
    ]) {
      value = invalid;
      const reply = await app.inject({ url, headers });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
    for (const revision of [2, 2147483648]) {
      value = {
        ...receipt(),
        withdrawal_version: 2,
        publication_revision: revision,
      };
      assert.equal((await app.inject({ url, headers })).statusCode, 200);
    }
    assert.deepEqual(old.calls, []);
  } finally {
    await app.close();
    await noSession.close();
  }
});
