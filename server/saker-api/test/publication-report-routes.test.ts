import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type {
  PublicationReportInput,
  PublicationReportStore,
  PublicationVersionedReportStore,
  PublicationVersionedReportInput,
} from '../src/publication-report-store.js';
import type { PublicationStore } from '../src/publication-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  comment = '77777777-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  report = '55555555-2222-4333-8444-555555555555',
  request = '0199a000-0000-7000-8000-000000000001';
const path = `/api/v1/social-publications/${post}/reports`,
  headers = {
    authorization: 'Bearer owner-token',
    'content-type': 'application/json',
  };
const input = () => ({
  request_id: request,
  comment_id: null as string | null,
  reason: 'spam',
  note: null as string | null,
});
const receipt = () => ({
  publication_report_version: 1,
  request_id: request,
  report_id: report,
  post_id: post,
  comment_id: null as string | null,
  status: 'open',
  created: true,
  already_reported: false,
  submitted_at: '2026-10-15T09:00:00.123Z',
});
class Reports implements PublicationReportStore {
  calls: unknown[] = [];
  value: unknown = receipt();
  submitPublicationReport(
    p: AuthenticatedPrincipal,
    postId: string,
    body: PublicationReportInput,
  ): Promise<unknown> {
    this.calls.push({ p, postId, body });
    return Promise.resolve(this.value);
  }
}
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://a.example/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://a.example/auth/v1'),
  canonicalOrigin: new URL('https://a.example'),
  host: '127.0.0.1',
  instanceId: report,
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'synthetic-public',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
async function makeApp(
  reports?: Reports,
  hasSession = true,
  current?: CurrentReports,
) {
  const unused = () =>
    Promise.reject(new Error('private/legacy adapter must not run'));
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    ...(reports === undefined ? {} : { reports }),
    ...(current === undefined ? {} : { versionedReports: current }),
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
void test('report intake stays dark without separate explicit capability', async () => {
  const app = await makeApp();
  try {
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path,
          headers,
          payload: input(),
        })
      ).statusCode,
      404,
    );
  } finally {
    await app.close();
  }
});
void test('post and comment reports preserve principal, immutable request and body-free receipt', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  try {
    let result = await app.inject({
      method: 'POST',
      url: path,
      headers,
      payload: input(),
    });
    assert.equal(result.statusCode, 200);
    assert.equal(result.headers['cache-control'], 'no-store');
    assert.deepEqual(result.json(), receipt());
    store.value = {
      ...receipt(),
      comment_id: comment,
      created: false,
      already_reported: true,
      status: 'under_review',
    };
    result = await app.inject({
      method: 'POST',
      url: path,
      headers,
      payload: {
        ...input(),
        comment_id: comment,
        note: 'Chosen private note 🏃',
      },
    });
    assert.equal(result.statusCode, 200);
    assert.deepEqual(store.calls, [
      {
        p: { subject: owner, accessToken: 'owner-token', sessionId: session },
        postId: post,
        body: {
          requestId: request,
          commentId: null,
          reason: 'spam',
          note: null,
        },
      },
      {
        p: { subject: owner, accessToken: 'owner-token', sessionId: session },
        postId: post,
        body: {
          requestId: request,
          commentId: comment,
          reason: 'spam',
          note: 'Chosen private note 🏃',
        },
      },
    ]);
    assert(!result.body.includes('Chosen private'));
    assert(!result.body.includes('owner-token'));
  } finally {
    await app.close();
  }
});
void test('report current bearer/session gate precedes body parsing or storage', async () => {
  for (const hasSession of [true, false]) {
    const store = new Reports(),
      app = await makeApp(store, hasSession);
    try {
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            ...(hasSession ? {} : { headers }),
            payload: {},
          })
        ).statusCode,
        401,
      );
      assert.equal(store.calls.length, 0);
    } finally {
      await app.close();
    }
  }
});
void test('report intake rejects ambiguous JSON and owner or legacy target authority', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  try {
    for (const payload of [
      Buffer.from([0xff]),
      Buffer.from([239, 187, 191, ...Buffer.from('{}')]),
      `{"request_id":"${request}","request_id":"${request}","comment_id":null,"reason":"spam","note":null}`,
      JSON.stringify({ ...input(), owner_id: owner }),
      JSON.stringify({ ...input(), post_id: post }),
      JSON.stringify({ ...input(), request_id: owner }),
      JSON.stringify({ ...input(), comment_id: post }),
      JSON.stringify({ ...input(), comment_id: 42 }),
      JSON.stringify({ ...input(), reason: ['spam'] }),
      JSON.stringify({ ...input(), reason: 'unknown' }),
      JSON.stringify({ request_id: request, comment_id: null, reason: 'spam' }),
    ]) {
      assert.equal(
        (await app.inject({ method: 'POST', url: path, headers, payload }))
          .statusCode,
        400,
      );
    }
    for (const url of [
      path + '?owner=' + owner,
      path + '?comment_id=' + comment,
      path.replace(post, '42'),
    ])
      assert.equal(
        (await app.inject({ method: 'POST', url, headers, payload: input() }))
          .statusCode,
        400,
      );
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('report notes preserve 1000 Unicode scalars and reject trimmed, oversized or dangerous text', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  try {
    for (const note of [
      '',
      ' padded',
      'padded\n',
      'a'.repeat(1001),
      '🏃'.repeat(1001),
      'line\u0000break',
      '\u202echosen',
      '\u2066chosen',
      'chosen\u0085',
      'chosen\ud800',
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers,
            payload: { ...input(), note },
          })
        ).statusCode,
        400,
      );
    assert.equal(store.calls.length, 0);
    for (const note of ['🏃'.repeat(1000), 'Chosen\nmultiline\tnote', null])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers,
            payload: { ...input(), note },
          })
        ).statusCode,
        200,
      );
    assert.equal(store.calls.length, 3);
  } finally {
    await app.close();
  }
});
void test('every existing reason is admitted without coercion', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  try {
    for (const reason of [
      'spam',
      'harassment',
      'hate',
      'nudity',
      'violence',
      'self_harm',
      'misinformation',
      'impersonation',
      'other',
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers,
            payload: { ...input(), reason },
          })
        ).statusCode,
        200,
      );
  } finally {
    await app.close();
  }
});
void test('upstream report receipt cannot substitute target, identity or add private evidence', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  try {
    for (const change of [
      { evidence: { note: 'PRIVATE' } },
      { reporter_note: 'PRIVATE' },
      { owner_id: owner },
      { report_id: owner },
      { report_id: post },
      { request_id: '0199a000-0000-7000-8000-000000000002' },
      { post_id: comment },
      { comment_id: comment },
      { publication_report_version: '1' },
      { status: ['open'] },
      { status: 'invalid' },
      { created: 1 },
      { already_reported: true },
      { submitted_at: '2026-02-30T00:00:00.000Z' },
      { submitted_at: '2026-10-15T09:00:00Z' },
    ]) {
      store.value = { ...receipt(), ...change };
      const result = await app.inject({
        method: 'POST',
        url: path,
        headers,
        payload: input(),
      });
      assert.equal(result.statusCode, 502);
      assert(!result.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});

class CurrentReports
  extends Reports
  implements PublicationVersionedReportStore
{
  submitPublicationReportV2(
    p: AuthenticatedPrincipal,
    postId: string,
    body: PublicationVersionedReportInput,
  ): Promise<unknown> {
    this.calls.push({ p, postId, body });
    return Promise.resolve(this.value);
  }
}
void test('legacy report receipt reconstructs validated fields before serialization', async () => {
  const store = new Reports(),
    app = await makeApp(store);
  store.value = Object.assign(
    Object.create({ toJSON: () => ({ private: 'PRIVATE' }) }) as object,
    receipt(),
  );
  try {
    const reply = await app.inject({
      method: 'POST',
      url: path,
      headers,
      payload: JSON.stringify(input()),
    });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), receipt());
    assert(!reply.body.includes('PRIVATE'));
  } finally {
    await app.close();
  }
});
void test('v2 report retains captured content revision and private exact note while ACK stays version1', async () => {
  const old = new Reports(),
    current = new CurrentReports(),
    app = await makeApp(old, true, current);
  try {
    const body = {
      ...input(),
      write_version: 2,
      publication_revision: 7,
      note: 'Chosen private note 🏃',
    };
    const reply = await app.inject({
      method: 'POST',
      url: path,
      headers,
      payload: JSON.stringify(body),
    });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), receipt());
    assert.deepEqual(current.calls, [
      {
        p: { subject: owner, accessToken: 'owner-token', sessionId: session },
        postId: post,
        body: {
          requestId: request,
          commentId: null,
          reason: 'spam',
          note: body.note,
          publicationRevision: 7,
        },
      },
    ]);
    assert.deepEqual(old.calls, []);
  } finally {
    await app.close();
  }
});
void test('v2 report rejects partial selectors, injected authority and absent capability without any lookup or downgrade', async () => {
  const old = new Reports(),
    current = new CurrentReports(),
    app = await makeApp(old, true, current),
    absent = await makeApp(old);
  try {
    const good = { ...input(), write_version: 2, publication_revision: 7 };
    assert.equal(
      (
        await absent.inject({
          method: 'POST',
          url: path,
          headers,
          payload: JSON.stringify(good),
        })
      ).statusCode,
      400,
    );
    for (const body of [
      { ...input(), write_version: 2 },
      { ...input(), publication_revision: 7 },
      ...['2', 1, null].map((write_version) => ({ ...good, write_version })),
      ...[0, -1, 1.5, '7', 2147483648].map((publication_revision) => ({
        ...good,
        publication_revision,
      })),
      { ...good, owner_id: 'PRIVATE' },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: path,
            headers,
            payload: JSON.stringify(body),
          })
        ).statusCode,
        400,
      );
    assert.deepEqual(old.calls, []);
    assert.deepEqual(current.calls, []);
  } finally {
    await app.close();
    await absent.close();
  }
});
