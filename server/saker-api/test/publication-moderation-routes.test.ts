import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError, authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type {
  PublicationModerationStore,
  PublicationReportQueueInput,
  PublicationReportTriageInput,
  PublicationTargetModerationInput,
  PublicationVersionedModerationStore,
  PublicationVersionedTargetModerationInput,
} from '../src/publication-moderation-store.js';
import { UnavailableSyncStore } from '../src/store.js';
const owner = '11111111-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  post = '88888888-2222-4333-8444-555555555555',
  report = '55555555-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  comment = '77777777-2222-4333-8444-555555555555',
  request = '0199a000-0000-7000-8000-000000000001';
const path = '/api/v1/operator/publication-reports',
  auth = { authorization: 'Bearer operator-token' },
  headers = { ...auth, 'content-type': 'application/json' };
const summary = () => ({
  report_id: report,
  post_id: post,
  comment_id: null as string | null,
  reason: 'spam',
  status: 'open',
  revision: 1,
  resolution: null as string | null,
  created_at: '2026-10-15T09:00:00.123Z',
  updated_at: '2026-10-15T09:00:00.123Z',
});
const evidence = () => ({
  evidence_version: 1,
  kind: 'post',
  post_id: post,
  actor_id: actor,
  publication_revision: 1,
  projection_kind: 'routine_template',
  caption_excerpt: 'Chosen public excerpt',
  media: [],
  visible_sha256: 'a'.repeat(64),
});
const detail = () => ({
  ...summary(),
  operator_version: 1,
  reporter_note: 'Chosen private report note',
  reviewer_note: null as string | null,
  evidence: evidence() as unknown,
});
const queue = () => ({
  operator_version: 1,
  status: 'open',
  items: [summary()],
  next_before: null as unknown,
});
const input = () => ({
  request_id: request,
  expected_revision: 1,
  action: 'mark_under_review',
  note: 'Chosen reviewer note',
});
const receipt = () => ({
  operator_version: 1,
  request_id: request,
  report_id: report,
  revision: 2,
  status: 'under_review',
  resolution: null as string | null,
  action: 'mark_under_review',
  reviewed_at: '2026-10-15T10:00:00.123Z',
});
class Operator implements PublicationModerationStore {
  calls: unknown[] = [];
  queueValue: unknown = queue();
  detailValue: unknown = detail();
  receiptValue: unknown = receipt();
  error: ApiError | undefined;
  listPublicationReports(
    p: AuthenticatedPrincipal,
    input: PublicationReportQueueInput,
  ): Promise<unknown> {
    this.calls.push({ kind: 'queue', p, input });
    return this.error
      ? Promise.reject(this.error)
      : Promise.resolve(this.queueValue);
  }
  readPublicationReport(
    p: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'detail', p, id });
    return this.error
      ? Promise.reject(this.error)
      : Promise.resolve(this.detailValue);
  }
  triagePublicationReport(
    p: AuthenticatedPrincipal,
    id: string,
    input: PublicationReportTriageInput,
  ): Promise<unknown> {
    this.calls.push({ kind: 'triage', p, id, input });
    return this.error
      ? Promise.reject(this.error)
      : Promise.resolve(this.receiptValue);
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
async function makeApp(operator?: Operator, hasSession = true) {
  const unused = () =>
    Promise.reject(new Error('private/legacy store must not run'));
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore: {
      prepare: unused,
      putImage: unused,
      commit: unused,
      status: unused,
    },
    ...(operator === undefined ? {} : { publicationModerationStore: operator }),
    authVerifier: {
      verifyBearerToken: (token) => {
        if (token !== 'operator-token') throw authenticationRequired();
        return Promise.resolve({
          subject: owner,
          accessToken: token,
          ...(hasSession ? { sessionId: session } : {}),
        });
      },
    },
  });
}
void test('operator routes remain dark with ordinary publication composition', async () => {
  const app = await makeApp();
  try {
    for (const [method, url] of [
      ['GET', path],
      ['GET', `${path}/${report}`],
      ['POST', `${path}/${report}/actions`],
    ] as const)
      assert.equal(
        (
          await app.inject({
            method,
            url,
            headers,
            ...(method === 'POST' ? { payload: input() } : {}),
          })
        ).statusCode,
        404,
      );
  } finally {
    await app.close();
  }
});
void test('operator queue/detail/actions preserve original verified principal and selected private evidence', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const url of [path, `${path}/${report}`]) {
      const r = await app.inject({ method: 'GET', url, headers: auth });
      assert.equal(r.statusCode, 200, r.body);
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    let r = await app.inject({
      method: 'POST',
      url: `${path}/${report}/actions`,
      headers,
      payload: input(),
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), receipt());
    assert.deepEqual(store.calls, [
      {
        kind: 'queue',
        p: {
          subject: owner,
          sessionId: session,
          accessToken: 'operator-token',
        },
        input: { status: 'open', limit: 20, beforeTime: null, beforeId: null },
      },
      {
        kind: 'detail',
        p: {
          subject: owner,
          sessionId: session,
          accessToken: 'operator-token',
        },
        id: report,
      },
      {
        kind: 'triage',
        p: {
          subject: owner,
          sessionId: session,
          accessToken: 'operator-token',
        },
        id: report,
        input: {
          requestId: request,
          expectedRevision: 1,
          action: 'mark_under_review',
          note: 'Chosen reviewer note',
        },
      },
    ]);
    store.detailValue = {
      ...detail(),
      comment_id: comment,
      evidence: {
        evidence_version: 1,
        kind: 'comment',
        post_id: post,
        comment_id: comment,
        actor_id: actor,
        parent_comment_id: null,
        comment_read_version: 1,
        comment_state: 'visible',
        body_excerpt: 'Reported public text',
        visible_sha256: 'b'.repeat(64),
      },
    };
    r = await app.inject({
      method: 'GET',
      url: `${path}/${report}`,
      headers: auth,
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.json(), store.detailValue);
  } finally {
    await app.close();
  }
});
void test('all three operator actions retain exact revision and body-free outcome', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const action of ['mark_under_review', 'dismiss', 'no_action']) {
      store.receiptValue = {
        ...receipt(),
        action,
        status: action === 'mark_under_review' ? 'under_review' : 'resolved',
        resolution:
          action === 'mark_under_review'
            ? null
            : action === 'dismiss'
              ? 'dismissed'
              : 'no_action',
      };
      const r = await app.inject({
        method: 'POST',
        url: `${path}/${report}/actions`,
        headers,
        payload: { ...input(), action, note: '🏃'.repeat(1000) },
      });
      assert.equal(r.statusCode, 200, r.body);
      assert.deepEqual(r.json(), store.receiptValue);
      assert.equal(r.body.includes('🏃'), false);
    }
  } finally {
    await app.close();
  }
});
void test('operator missing auth/session and database capability refusal stay closed and body-free', async () => {
  const store = new Operator(),
    app = await makeApp(store),
    noSession = await makeApp(store, false);
  try {
    assert.equal(
      (await app.inject({ method: 'GET', url: path })).statusCode,
      401,
    );
    assert.equal(
      (await noSession.inject({ method: 'GET', url: path, headers: auth }))
        .statusCode,
      401,
    );
    assert.equal(store.calls.length, 0);
    store.error = new ApiError(
      403,
      'operator_access_refused',
      'permanent_request',
      'Operator access refused.',
    );
    const r = await app.inject({
      method: 'GET',
      url: `${path}/${report}`,
      headers: auth,
    });
    assert.equal(r.statusCode, 403);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal(r.body.includes('Chosen private'), false);
  } finally {
    await app.close();
    await noSession.close();
  }
});
void test('operator query cursor/status/limit and detail extras reject before store', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const tail of [
      '?owner_id=' + owner,
      '?status=anything',
      '?limit=0',
      '?limit=51',
      '?limit=1.5',
      '?limit=01',
      '?limit=1&limit=2',
      '?before_time=2026-10-15T09:00:00.123Z',
      '?before_id=' + report,
      '?before_time=bad&before_id=' + report,
    ])
      assert.equal(
        (await app.inject({ method: 'GET', url: path + tail, headers: auth }))
          .statusCode,
        400,
        tail,
      );
    for (const url of [`${path}/bad`, `${path}/${report}?owner_id=${owner}`])
      assert.equal(
        (await app.inject({ method: 'GET', url, headers: auth })).statusCode,
        400,
      );
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('operator closed commands refuse forged reviewer, bounds, controls and duplicate JSON before store', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const change of [
      { reviewer_id: owner },
      { operator_id: owner },
      { request_id: report },
      { expected_revision: 0 },
      { expected_revision: 1.5 },
      { expected_revision: 1000000 },
      { expected_revision: true },
      { action: 'hide' },
      { note: '' },
      { note: ' padded' },
      { note: 'x'.repeat(1001) },
      { note: 'bad\u0085' },
      { note: '\u202ehidden' },
      { note: '\ud800' },
      { note: { value: 'note' } },
    ]) {
      const r = await app.inject({
        method: 'POST',
        url: `${path}/${report}/actions`,
        headers,
        payload: { ...input(), ...change },
      });
      assert.equal(r.statusCode, 400, JSON.stringify(change));
    }
    for (const payload of [
      '{',
      JSON.stringify(input()).replace(
        '"expected_revision":1',
        '"expected_revision":1,"expected_revision":2',
      ),
      '\ufeff' + JSON.stringify(input()),
      Buffer.from([0xff]),
    ]) {
      const r = await app.inject({
        method: 'POST',
        url: `${path}/${report}/actions`,
        headers,
        payload,
      });
      assert.equal(r.statusCode, 400);
    }
    assert.equal(store.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('operator queues reject repeated/unordered/cross-cursor/oversized/bodyful replies', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const value of [
      { ...queue(), owner_id: owner },
      { ...queue(), items: [summary(), summary()] },
      { ...queue(), items: [{ ...summary(), reporter_note: 'PRIVATE' }] },
      { ...queue(), items: [{ ...summary(), status: 'resolved' }] },
      { ...queue(), next_before: { created_at: 'bad', report_id: report } },
      { ...queue(), items: Array.from({ length: 21 }, () => summary()) },
    ]) {
      store.queueValue = value;
      const r = await app.inject({ method: 'GET', url: path, headers: auth });
      assert.equal(r.statusCode, 502);
      assert.equal(r.body.includes('PRIVATE'), false);
    }
    store.queueValue = queue();
    const r = await app.inject({
      method: 'GET',
      url: `${path}?before_time=2026-10-15T09:00:00.123Z&before_id=${report}`,
      headers: auth,
    });
    assert.equal(r.statusCode, 502);
  } finally {
    await app.close();
  }
});
void test('operator detail rejects profile/URL/evidence injection and receipt identity/revision/resolution substitution', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    for (const value of [
      { ...detail(), reporter_id: owner },
      { ...detail(), report_id: actor },
      { ...detail(), evidence: { ...evidence(), gps: 'PRIVATE' } },
      {
        ...detail(),
        evidence: {
          ...evidence(),
          media: [{ url: 'https://private.example' }],
        },
      },
      { ...detail(), evidence: null },
      { ...detail(), reviewer_note: 'x'.repeat(1001) },
    ]) {
      store.detailValue = value;
      const r = await app.inject({
        method: 'GET',
        url: `${path}/${report}`,
        headers: auth,
      });
      assert.equal(r.statusCode, 502);
      assert.equal(r.body.includes('PRIVATE'), false);
      assert.equal(r.body.includes('private.example'), false);
    }
    for (const change of [
      { request_id: report },
      { report_id: actor },
      { revision: 3 },
      { status: 'resolved' },
      { resolution: 'no_action' },
      { action: 'dismiss' },
      { reviewed_at: 'bad' },
      { note: 'PRIVATE' },
    ]) {
      store.receiptValue = { ...receipt(), ...change };
      const r = await app.inject({
        method: 'POST',
        url: `${path}/${report}/actions`,
        headers,
        payload: input(),
      });
      assert.equal(r.statusCode, 502);
      assert.equal(r.body.includes('PRIVATE'), false);
    }
  } finally {
    await app.close();
  }
});

const capturedMedia = (count: number) =>
  Array.from({ length: count }, (_, slot) => ({
    asset_id: `aa000000-2222-4333-8444-${String(slot + 1).padStart(12, '0')}`,
    slot,
    mime_type: 'image/png',
    width: 2,
    height: 2,
    byte_length: 100,
    sha256: 'c'.repeat(64),
  }));
for (const count of [1, 5, 10])
  void test(`actual captured media manifest with ${String(count)} slot-qualified images remains readable`, async () => {
    const store = new Operator(),
      app = await makeApp(store);
    try {
      store.detailValue = {
        ...detail(),
        evidence: { ...evidence(), media: capturedMedia(count) },
      };
      const r = await app.inject({
        method: 'GET',
        url: `${path}/${report}`,
        headers: auth,
      });
      assert.equal(r.statusCode, 200, r.body);
      assert.deepEqual(r.json(), store.detailValue);
    } finally {
      await app.close();
    }
  });
void test('captured media slots are bounded, unique, ordered and closed', async () => {
  const store = new Operator(),
    app = await makeApp(store);
  try {
    const first = capturedMedia(1)[0];
    assert(first !== undefined);
    for (const media of [
      [{ ...first, slot: 10 }],
      [{ ...first, slot: 0.5 }],
      [{ ...first, slot: undefined }],
      capturedMedia(11),
      [...capturedMedia(2)].reverse(),
      [{ ...first }, { ...capturedMedia(2)[1], slot: 0 }],
      [{ ...first }, { ...first, slot: 1 }],
    ]) {
      store.detailValue = { ...detail(), evidence: { ...evidence(), media } };
      const r = await app.inject({
        method: 'GET',
        url: `${path}/${report}`,
        headers: auth,
      });
      assert.equal(r.statusCode, 502);
    }
  } finally {
    await app.close();
  }
});

const moderationPath = `${path}/${report}/moderation`;
const targetState = () => ({
  moderation_version: 1,
  report_id: report,
  report_revision: 3,
  post_id: post,
  comment_id: null as string | null,
  revision: 1,
  state: 'visible',
  can_hide: true,
  can_restore: false,
});
const moderationCommand = () => ({
  request_id: request,
  expected_report_revision: 3,
  expected_revision: 1,
  action: 'hide',
  note: 'Chosen moderation note',
});
const moderationAck = () => ({
  moderation_version: 1,
  request_id: request,
  report_id: report,
  report_revision: 3,
  post_id: post,
  comment_id: null as string | null,
  revision: 2,
  state: 'hidden',
  action: 'hide',
  moderated_at: '2026-10-15T11:00:00.123Z',
});
class TargetOperator extends Operator {
  stateValue: unknown = targetState();
  moderationAckValue: unknown = moderationAck();
  readonly targets = {
    readPublicationModeration: (
      p: AuthenticatedPrincipal,
      id: string,
    ): Promise<unknown> => {
      this.calls.push({ kind: 'moderation-read', p, id });
      return this.error
        ? Promise.reject(this.error)
        : Promise.resolve(this.stateValue);
    },
    moderatePublicationTarget: (
      p: AuthenticatedPrincipal,
      id: string,
      input: PublicationTargetModerationInput,
    ): Promise<unknown> => {
      this.calls.push({ kind: 'moderation', p, id, input });
      return this.error
        ? Promise.reject(this.error)
        : Promise.resolve(this.moderationAckValue);
    },
  };
}
void test('target moderation remains separately dark when absent from operator composition', async () => {
  for (const store of [undefined, new Operator()]) {
    const app = await makeApp(store);
    try {
      for (const method of ['GET', 'POST'] as const)
        assert.equal(
          (
            await app.inject({
              method,
              url: moderationPath,
              headers,
              ...(method === 'POST' ? { payload: moderationCommand() } : {}),
            })
          ).statusCode,
          404,
        );
    } finally {
      await app.close();
    }
  }
});
void test('target moderation captures original principal and both revisions for hide and restore', async () => {
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  try {
    const read = await app.inject({
      method: 'GET',
      url: moderationPath,
      headers: auth,
    });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), targetState());
    assert.equal(read.headers['cache-control'], 'no-store');
    for (const action of ['hide', 'restore'] as const) {
      operator.moderationAckValue = {
        ...moderationAck(),
        action,
        state: action === 'hide' ? 'hidden' : 'visible',
        comment_id: comment,
      };
      const response = await app.inject({
        method: 'POST',
        url: moderationPath,
        headers,
        payload: { ...moderationCommand(), action, note: '😀'.repeat(1000) },
      });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), operator.moderationAckValue);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(operator.calls.at(-1), {
        kind: 'moderation',
        p: {
          subject: owner,
          accessToken: 'operator-token',
          sessionId: session,
        },
        id: report,
        input: {
          requestId: request,
          expectedReportRevision: 3,
          expectedRevision: 1,
          action,
          note: '😀'.repeat(1000),
        },
      });
    }
  } finally {
    await app.close();
  }
});
void test('target moderation requires a verified current session and preserves capability denial', async () => {
  for (const hasSession of [true, false]) {
    const operator = new TargetOperator(),
      app = await makeApp(operator, hasSession);
    try {
      for (const method of ['GET', 'POST'] as const) {
        const response = await app.inject({
          method,
          url: moderationPath,
          headers: hasSession ? {} : headers,
          ...(method === 'POST' ? { payload: moderationCommand() } : {}),
        });
        assert.equal(response.statusCode, 401);
        assert.equal(response.headers['cache-control'], 'no-store');
      }
      assert.equal(operator.calls.length, 0);
    } finally {
      await app.close();
    }
  }
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  try {
    operator.error = new ApiError(
      403,
      'operator_access_refused',
      'permanent_request',
      'Operator capability is required.',
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: moderationPath,
          headers,
          payload: moderationCommand(),
        })
      ).statusCode,
      403,
    );
  } finally {
    await app.close();
  }
});
void test('target moderation rejects forged authority, stale-shaped revisions, notes and noncanonical JSON before store work', async () => {
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  try {
    const bad: unknown[] = [
      { ...moderationCommand(), reviewer_id: owner },
      { ...moderationCommand(), post_id: post },
      { ...moderationCommand(), expected_report_revision: 0 },
      { ...moderationCommand(), expected_report_revision: 1000001 },
      { ...moderationCommand(), expected_revision: 0 },
      { ...moderationCommand(), expected_revision: 1000000 },
      { ...moderationCommand(), action: 'withdraw' },
      { ...moderationCommand(), request_id: post },
      { ...moderationCommand(), note: '😀'.repeat(1001) },
      { ...moderationCommand(), note: ' chosen' },
      { ...moderationCommand(), note: 'hidden\u0085' },
      { ...moderationCommand(), note: '\u202Ehidden' },
      { ...moderationCommand(), note: '\ud800' },
      { ...moderationCommand(), note: '' },
      JSON.stringify(moderationCommand()).replace(
        '"action":"hide"',
        '"action":"hide","action":"restore"',
      ),
      Buffer.concat([
        Buffer.from([239, 187, 191]),
        Buffer.from(JSON.stringify(moderationCommand())),
      ]),
    ];
    for (const payload of bad)
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: moderationPath,
            headers,
            payload: payload as string,
          })
        ).statusCode,
        400,
      );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: moderationPath + '?owner=' + owner,
          headers,
          payload: moderationCommand(),
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await app.inject({
          method: 'GET',
          url: moderationPath + '?owner=' + owner,
          headers: auth,
        })
      ).statusCode,
      400,
    );
    assert.equal(operator.calls.length, 0);
  } finally {
    await app.close();
  }
});
void test('target status rejects private fields, invalid states, revision and action flag contradictions', async () => {
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  try {
    for (const value of [
      { ...targetState(), owner_id: owner },
      { ...targetState(), url: 'https://example.invalid/private' },
      { ...targetState(), report_id: post },
      { ...targetState(), post_id: report },
      { ...targetState(), comment_id: post },
      { ...targetState(), report_revision: 0 },
      { ...targetState(), revision: 1000001 },
      { ...targetState(), state: 'withdrawn' },
      { ...targetState(), can_restore: true },
      { ...targetState(), can_hide: 'true' },
    ]) {
      operator.stateValue = value;
      const reply = await app.inject({
        method: 'GET',
        url: moderationPath,
        headers: auth,
      });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('owner_id'));
      assert(!reply.body.includes('private'));
    }
    operator.stateValue = { ...targetState(), can_hide: false };
    assert.equal(
      (await app.inject({ method: 'GET', url: moderationPath, headers: auth }))
        .statusCode,
      200,
    );
  } finally {
    await app.close();
  }
});
void test('target moderation ACK requires exact chosen action, scope and both frozen revisions', async () => {
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  try {
    for (const value of [
      { ...moderationAck(), note: 'PRIVATE' },
      { ...moderationAck(), request_id: post },
      { ...moderationAck(), report_id: post },
      { ...moderationAck(), report_revision: 4 },
      { ...moderationAck(), revision: 3 },
      { ...moderationAck(), state: 'visible' },
      { ...moderationAck(), action: 'restore' },
      { ...moderationAck(), moderated_at: 'invalid' },
      { ...moderationAck(), comment_id: post },
    ]) {
      operator.moderationAckValue = value;
      const reply = await app.inject({
        method: 'POST',
        url: moderationPath,
        headers,
        payload: moderationCommand(),
      });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});

const poison = (value: object) =>
  Object.assign(
    Object.create({ toJSON: () => ({ private: 'PRIVATE' }) }) as object,
    value,
  );
void test('legacy operator queue, nested frozen evidence and all acknowledgments serialize checked reconstruction only', async () => {
  const operator = new TargetOperator(),
    app = await makeApp(operator);
  const media = capturedMedia(1),
    expectedDetail = { ...detail(), evidence: { ...evidence(), media } },
    expectedQueue = {
      ...queue(),
      next_before: { created_at: summary().created_at, report_id: report },
    };
  const poisonedMedia = media.map(poison);
  Object.defineProperty(poisonedMedia, 'toJSON', {
    value: () => ({ private: 'PRIVATE' }),
  });
  operator.detailValue = poison({
    ...expectedDetail,
    evidence: poison({ ...evidence(), media: poisonedMedia }),
  });
  operator.queueValue = poison({
    ...expectedQueue,
    items: [poison(summary())],
    next_before: poison(expectedQueue.next_before),
  });
  operator.receiptValue = poison(receipt());
  operator.stateValue = poison(targetState());
  operator.moderationAckValue = poison(moderationAck());
  try {
    for (const [url, value] of [
      [path + '?limit=1', expectedQueue],
      [path + '/' + report, expectedDetail],
      [moderationPath, targetState()],
    ] as const) {
      const reply = await app.inject({ url, headers: auth });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), value);
      assert(!reply.body.includes('PRIVATE'));
    }
    for (const [url, body, value] of [
      [path + '/' + report + '/actions', input(), receipt()],
      [moderationPath, moderationCommand(), moderationAck()],
    ] as const) {
      const reply = await app.inject({
        method: 'POST',
        url,
        headers,
        payload: JSON.stringify(body),
      });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), value);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
class CurrentOperator
  extends TargetOperator
  implements PublicationVersionedModerationStore
{
  readonly versioned: PublicationVersionedModerationStore = this;
  currentStateValue: unknown = {
    ...targetState(),
    moderation_version: 2,
    publication_revision: 7,
    revision: 5,
  };
  currentAckValue: unknown = {
    ...moderationAck(),
    moderation_version: 2,
    publication_revision: 7,
    revision: 6,
  };
  readPublicationReportV2(
    p: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'detail-v2', p, id });
    return Promise.resolve(this.detailValue);
  }
  readPublicationModerationV2(
    p: AuthenticatedPrincipal,
    id: string,
  ): Promise<unknown> {
    this.calls.push({ kind: 'moderation-read-v2', p, id });
    return Promise.resolve(this.currentStateValue);
  }
  moderatePublicationTargetV2(
    p: AuthenticatedPrincipal,
    id: string,
    input: PublicationVersionedTargetModerationInput,
  ): Promise<unknown> {
    this.calls.push({ kind: 'moderation-v2', p, id, input });
    return this.error
      ? Promise.reject(this.error)
      : Promise.resolve(this.currentAckValue);
  }
}
void test('operator v2 detail explicitly accepts frozen evidence1 or2 while legacy detail remains evidence1 only', async () => {
  const operator = new CurrentOperator(),
    app = await makeApp(operator),
    absent = new TargetOperator(),
    missing = await makeApp(absent);
  try {
    assert.equal(
      (
        await missing.inject({
          url: path + '/' + report + '?read_version=2',
          headers: auth,
        })
      ).statusCode,
      400,
    );
    assert.deepEqual(absent.calls, []);
    for (const version of [1, 2]) {
      operator.detailValue = {
        ...detail(),
        evidence: {
          ...evidence(),
          evidence_version: version,
          publication_revision: version === 1 ? 1 : 7,
        },
      };
      const reply = await app.inject({
        url: path + '/' + report + '?read_version=2',
        headers: auth,
      });
      assert.equal(reply.statusCode, 200);
      assert.equal(
        reply.json<{ operator_version: number }>().operator_version,
        1,
      );
      assert.deepEqual(reply.json(), operator.detailValue);
    }
    assert.equal(
      (await app.inject({ url: path + '/' + report, headers: auth }))
        .statusCode,
      502,
    );
    operator.detailValue = {
      ...detail(),
      comment_id: comment,
      evidence: {
        evidence_version: 2,
        kind: 'comment',
        post_id: post,
        comment_id: comment,
        actor_id: actor,
        parent_comment_id: null,
        comment_read_version: 2,
        publication_revision: 7,
        comment_state: 'visible',
        body_excerpt: 'Chosen frozen excerpt',
        visible_sha256: 'a'.repeat(64),
      },
    };
    assert.equal(
      (
        await app.inject({
          url: path + '/' + report + '?read_version=2',
          headers: auth,
        })
      ).statusCode,
      200,
    );
    const good = operator.detailValue as { evidence: Record<string, unknown> };
    for (const change of [
      { publication_revision: undefined },
      { publication_revision: 2147483648 },
      { comment_read_version: 1 },
      { evidence_version: 1 },
      { private: 'PRIVATE' },
    ]) {
      operator.detailValue = {
        ...good,
        evidence: { ...good.evidence, ...change },
      };
      const reply = await app.inject({
        url: path + '/' + report + '?read_version=2',
        headers: auth,
      });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
    await missing.close();
  }
});
void test('v2 target moderation binds distinct content, report and moderation revisions without current-head prelookup', async () => {
  const operator = new CurrentOperator(),
    app = await makeApp(operator),
    p = { subject: owner, sessionId: session, accessToken: 'operator-token' };
  try {
    const read = await app.inject({
      url: moderationPath + '?read_version=2',
      headers: auth,
    });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), operator.currentStateValue);
    const chosen = {
      ...moderationCommand(),
      expected_revision: 5,
      write_version: 2,
      expected_content_revision: 7,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await app.inject({
        method: 'POST',
        url: moderationPath,
        headers,
        payload: JSON.stringify(chosen),
      });
      assert.equal(reply.statusCode, 200);
      assert.deepEqual(reply.json(), operator.currentAckValue);
    }
    assert.deepEqual(operator.calls, [
      { kind: 'moderation-read-v2', p, id: report },
      ...Array.from({ length: 2 }, () => ({
        kind: 'moderation-v2',
        p,
        id: report,
        input: {
          requestId: request,
          expectedReportRevision: 3,
          expectedRevision: 5,
          expectedContentRevision: 7,
          action: 'hide',
          note: 'Chosen moderation note',
        },
      })),
    ]);
    const good = operator.currentAckValue as object;
    for (const change of [
      { publication_revision: 8 },
      { report_revision: 7 },
      { revision: 8 },
      { moderation_version: 1 },
      { private: 'PRIVATE' },
    ]) {
      operator.currentAckValue = { ...good, ...change };
      const reply = await app.inject({
        method: 'POST',
        url: moderationPath,
        headers,
        payload: JSON.stringify(chosen),
      });
      assert.equal(reply.statusCode, 502);
      assert(!reply.body.includes('PRIVATE'));
    }
  } finally {
    await app.close();
  }
});
void test('operator v2 selectors and command pairs fail before I/O and never alter case-only triage', async () => {
  const operator = new CurrentOperator(),
    app = await makeApp(operator),
    absent = new TargetOperator(),
    missing = await makeApp(absent);
  try {
    for (const url of [path + '/' + report, moderationPath])
      for (const query of [
        'read_version=1',
        'read_version=02',
        'read_version=2&read_version=2',
        'read_version=2&revision=7',
        'read_version=2&owner=x',
      ])
        assert.equal(
          (await app.inject({ url: url + '?' + query, headers: auth }))
            .statusCode,
          400,
        );
    const chosen = {
      ...moderationCommand(),
      expected_revision: 5,
      write_version: 2,
      expected_content_revision: 7,
    };
    assert.equal(
      (
        await missing.inject({
          method: 'POST',
          url: moderationPath,
          headers,
          payload: JSON.stringify(chosen),
        })
      ).statusCode,
      400,
    );
    for (const value of [
      { ...moderationCommand(), write_version: 2 },
      { ...moderationCommand(), expected_content_revision: 7 },
      ...['2', 1, null].map((write_version) => ({ ...chosen, write_version })),
      ...[0, -1, 1.5, '7', 2147483648].map((expected_content_revision) => ({
        ...chosen,
        expected_content_revision,
      })),
      { ...chosen, owner_id: 'PRIVATE' },
    ])
      assert.equal(
        (
          await app.inject({
            method: 'POST',
            url: moderationPath,
            headers,
            payload: JSON.stringify(value),
          })
        ).statusCode,
        400,
      );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: path + '/' + report + '/actions',
          headers,
          payload: JSON.stringify({
            ...input(),
            write_version: 2,
            expected_content_revision: 7,
          }),
        })
      ).statusCode,
      400,
    );
    assert.deepEqual(operator.calls, []);
    assert.deepEqual(absent.calls, []);
  } finally {
    await app.close();
    await missing.close();
  }
});

void test('explicit evidence-v2 reads can be composed while target mutation routes remain dark', async () => {
  const operator = new Operator(),
    unused = () =>
      Promise.reject(new Error('target collaborator must stay dark'));
  const versioned: PublicationVersionedModerationStore = {
    readPublicationReportV2: (p, id) => {
      operator.calls.push({ kind: 'detail-v2', p, id });
      return Promise.resolve(operator.detailValue);
    },
    readPublicationModerationV2: unused,
    moderatePublicationTargetV2: unused,
  };
  const composed = Object.assign(operator, { versioned }),
    app = await makeApp(composed);
  operator.detailValue = {
    ...detail(),
    evidence: { ...evidence(), evidence_version: 2, publication_revision: 7 },
  };
  try {
    const reply = await app.inject({
      url: path + '/' + report + '?read_version=2',
      headers: auth,
    });
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.json(), operator.detailValue);
    for (const method of ['GET', 'POST'] as const)
      assert.equal(
        (
          await app.inject({
            method,
            url: moderationPath + (method === 'GET' ? '?read_version=2' : ''),
            headers: method === 'GET' ? auth : headers,
            ...(method === 'POST'
              ? {
                  payload: JSON.stringify({
                    ...moderationCommand(),
                    write_version: 2,
                    expected_content_revision: 7,
                  }),
                }
              : {}),
          })
        ).statusCode,
        404,
      );
    assert.equal(operator.calls.length, 1);
  } finally {
    await app.close();
  }
});
