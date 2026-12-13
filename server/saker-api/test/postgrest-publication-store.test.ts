import { ValidatedActorCardReview } from '../src/actor-card-review.js';
import { ValidatedPublicationImage } from '../src/publication-media.js';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ApiError } from '../src/errors.js';
import {
  createPostgrestPublicationStore,
  createPostgrestPublicationModerationStore,
  PostgrestPublicationStore,
} from '../src/postgrest-publication-store.js';
import { parseWorkoutPublicationReview } from '../src/publication-review.js';
import { parsePublicationEditInput } from '../src/publication-edit-input.js';

const owner = '11111111-2222-4333-8444-555555555555';
const session = '66666666-2222-4333-8444-555555555555';
const operation = '0198b7f6-4d2a-7a8b-8c9d-001122334401';
const token = (claims: object) =>
  `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.AAA`;
const executor = token({ role: 'saker_publication_executor' });
const principal = {
  subject: owner,
  sessionId: session,
  accessToken: 'PRIVATE-user-bearer',
};
const review = parseWorkoutPublicationReview(
  Buffer.from(
    '{ "publication_version":1, "caption":"Chosen", "audience":"private", "projection":{"schema_version":1,"kind":"workout_summary","metrics_version":"external-load-volume-v1","evidence_class":"self_claimed"},"media":[] }',
  ),
);

void test('real RPC transport forwards only server-derived owner/session and exact review under the narrow executor', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({ publication_version: 1 }));
    },
  });
  await store.prepare(principal, operation, review);
  await store.commit(principal, operation, review);
  await store.status(principal, operation);
  assert.deepEqual(
    seen.map((row) => row.url),
    [
      'saker_publication_prepare',
      'saker_publication_commit',
      'saker_publication_status',
    ].map((name) => `https://a.example/rest/v1/rpc/${name}`),
  );
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      `Bearer ${executor}`,
    );
    assert.equal(row.init.redirect, 'error');
    const body = JSON.parse(row.init.body as string) as Record<string, unknown>;
    assert.equal(body.p_owner, owner);
    assert.equal(body.p_session, session);
    assert.equal(body.p_operation, operation);
    assert(!JSON.stringify(body).includes('PRIVATE'));
  }
  assert.equal(
    (JSON.parse(seen[0]?.init.body as string) as Record<string, unknown>)
      .p_review,
    review.reviewJson,
  );
});

void test('caller-scoped/service-role credentials and missing sensitive session are rejected by configuration/admission guards', () => {
  const rpc = {
    callAuthenticated: () => Promise.reject(new Error('must not call')),
    callAnonymous: () => Promise.reject(new Error('must not call')),
  };
  for (const credential of [
    token({ role: 'authenticated' }),
    token({ role: 'service_role' }),
    token({ role: 'saker_publication_executor', sub: owner }),
    'PRIVATE',
  ])
    assert.throws(
      () => new PostgrestPublicationStore(rpc, credential),
      /Invalid publication executor/,
    );
  const store = new PostgrestPublicationStore(rpc, executor);
  assert.throws(
    () => store.status({ subject: owner, accessToken: 'PRIVATE' }, operation),
    ApiError,
  );
});

void test('publication SQL states map to sanitized domain errors without changing default sync mapping', async () => {
  for (const [code, status, name] of [
    ['23505', 409, 'publication_conflict'],
    ['P4002', 409, 'actor_card_revision_conflict'],
    ['P0002', 404, 'publication_unavailable'],
    ['54000', 429, 'publication_quota_exceeded'],
    ['22023', 400, 'invalid_publication_request'],
    ['42501', 401, 'publication_session_unavailable'],
    ['40P01', 503, 'publication_transaction_retry'],
    ['40001', 503, 'publication_transaction_retry'],
  ] as const) {
    const store = createPostgrestPublicationStore({
      restUrl: 'https://a.example/rest/v1/',
      publishableKey: 'public-test',
      executorToken: executor,
      fetch: () =>
        Promise.resolve(
          Response.json(
            { code, message: 'PRIVATE', details: 'PRIVATE' },
            { status: 400 },
          ),
        ),
    });
    await assert.rejects(
      store.status(principal, operation),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === status &&
        error.code === name &&
        !error.message.includes('PRIVATE'),
    );
  }
});

void test('recipient template RPC forwards only authenticated recipient/session and opaque selectors under executor', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json([]));
    },
  });
  const actor = '99999999-2222-4333-8444-555555555555',
    post = '88888888-2222-4333-8444-555555555555';
  await store.templates?.listRoutineTemplates(principal, actor, 7, post);
  await store.templates?.readRoutineTemplate(principal, post);
  await store.templates?.resolveRoutineTemplateActor(principal, owner);
  assert.deepEqual(
    seen.map((row) => JSON.parse(row.init.body as string) as unknown),
    [
      {
        p_owner: owner,
        p_session: session,
        p_actor: actor,
        p_limit: 7,
        p_before: post,
      },
      { p_owner: owner, p_session: session, p_post: post },
      { p_owner: owner, p_session: session, p_profile: owner },
    ],
  );
  assert(seen[0]?.url.endsWith('/rpc/saker_routine_templates'));
  assert(seen[1]?.url.endsWith('/rpc/saker_routine_template'));
  assert(seen[2]?.url.endsWith('/rpc/saker_routine_template_actor'));
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(row.init.redirect, 'error');
    assert(!JSON.stringify(row.init).includes('PRIVATE-user-bearer'));
  }
  assert.throws(
    () =>
      store.templates?.readRoutineTemplate(
        { subject: owner, accessToken: 'PRIVATE' },
        post,
      ),
    ApiError,
  );
});

void test('general recipient RPCs retain server principal and media alone has its explicit base64 byte bound', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  let large = false;
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(
        Response.json(
          large ? { image_base64: 'A'.repeat(2 * 1024 * 1024) } : {},
        ),
      );
    },
  });
  const post = '88888888-2222-4333-8444-555555555555',
    asset = '77777777-2222-4333-8444-555555555555';
  const recipients = store.recipients;
  assert(recipients !== undefined);
  await recipients.listProfilePublications(principal, owner, 7, post);
  await recipients.readPublication(principal, post);
  await recipients.readPublicationAsset(principal, post, asset);
  assert.deepEqual(
    seen.map((row) => JSON.parse(row.init.body as string) as unknown),
    [
      {
        p_owner: owner,
        p_session: session,
        p_profile: owner,
        p_limit: 7,
        p_before: post,
      },
      { p_owner: owner, p_session: session, p_post: post },
      { p_owner: owner, p_session: session, p_post: post, p_asset: asset },
    ],
  );
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      `Bearer ${executor}`,
    );
    assert(!(row.init.body as string).includes('PRIVATE'));
    assert.equal(row.init.redirect, 'error');
  }
  large = true;
  await recipients.readPublicationAsset(principal, post, asset);
  await assert.rejects(recipients.readPublication(principal, post));
});

void test('withdrawal executor RPC forwards only original authenticated owner/session and opaque target', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const withdrawals = store.withdrawals;
  assert(withdrawals !== undefined);
  const post = '88888888-2222-4333-8444-555555555555';
  await withdrawals.withdraw(principal, post);
  await withdrawals.withdrawalStatus(principal, post);
  assert(store.versionedWithdrawals);
  await store.versionedWithdrawals.withdrawV2(principal, post);
  await store.versionedWithdrawals.withdrawalStatusV2(principal, post);
  assert.deepEqual(
    seen.map((row) => row.url),
    [
      'saker_publication_withdraw',
      'saker_publication_withdrawal_status',
      'saker_publication_withdraw_v2',
      'saker_publication_withdrawal_status_v2',
    ].map((name) => 'https://a.example/rest/v1/rpc/' + name),
  );
  for (const row of seen) {
    assert.deepEqual(JSON.parse(row.init.body as string), {
      p_owner: owner,
      p_session: session,
      p_post: post,
    });
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(row.init.redirect, 'error');
    assert(!(row.init.body as string).includes('PRIVATE'));
  }
  assert.throws(
    () =>
      withdrawals.withdraw({ subject: owner, accessToken: 'PRIVATE' }, post),
    ApiError,
  );
});

void test('comment executor forwards authenticated principal and exact authored payload in the separate namespace', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const comments = store.comments;
  assert(comments !== undefined);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555',
    request = '0199a000-0000-7000-8000-000000000001';
  await comments.createPublicationComment(principal, post, {
    requestId: request,
    body: 'Chosen comment',
    parentCommentId: comment,
  });
  await comments.deletePublicationComment(principal, post, comment);
  await comments.readPublicationComment(principal, post, comment);
  await comments.listPublicationComments(principal, post, 7, comment);
  assert.deepEqual(
    seen.map((r) => r.url),
    [
      'saker_publication_comment_create',
      'saker_publication_comment_delete',
      'saker_publication_comment_read',
      'saker_publication_comments',
    ].map((name) => 'https://a.example/rest/v1/rpc/' + name),
  );
  assert.deepEqual(
    seen.map((r) => JSON.parse(r.init.body as string) as unknown),
    [
      {
        p_owner: owner,
        p_session: session,
        p_post: post,
        p_request: request,
        p_body: 'Chosen comment',
        p_parent: comment,
      },
      { p_owner: owner, p_session: session, p_post: post, p_comment: comment },
      { p_owner: owner, p_session: session, p_post: post, p_comment: comment },
      {
        p_owner: owner,
        p_session: session,
        p_post: post,
        p_limit: 7,
        p_before: comment,
      },
    ],
  );
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(row.init.redirect, 'error');
    assert(!(row.init.body as string).includes('PRIVATE-user-bearer'));
  }
  assert.throws(
    () =>
      comments.readPublicationComment(
        { subject: owner, accessToken: 'PRIVATE' },
        post,
        comment,
      ),
    ApiError,
  );
});

void test('engagement executor never forwards user bearer or accepts owner overrides', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const reactions = store.reactions,
    notifications = store.notifications;
  assert(reactions !== undefined && notifications !== undefined);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555';
  await reactions.likePublication(principal, post, operation, comment);
  await reactions.unlikePublication(principal, post, comment);
  await reactions.readPublicationEngagement(principal, post, null);
  await notifications.listPublicationNotifications(principal, 7, comment);
  await notifications.countPublicationNotifications(principal);
  await notifications.markPublicationNotificationRead(principal, comment);
  assert.deepEqual(
    seen.map((v) => v.url),
    [
      'saker_publication_like',
      'saker_publication_unlike',
      'saker_publication_engagement',
      'saker_publication_notifications',
      'saker_publication_notification_count',
      'saker_publication_notification_read',
    ].map((v) => 'https://a.example/rest/v1/rpc/' + v),
  );
  assert.deepEqual(
    seen.map((v) => JSON.parse(v.init.body as string) as unknown),
    [
      {
        p_owner: owner,
        p_session: session,
        p_post: post,
        p_request: operation,
        p_comment: comment,
      },
      { p_owner: owner, p_session: session, p_post: post, p_reaction: comment },
      { p_owner: owner, p_session: session, p_post: post, p_comment: null },
      { p_owner: owner, p_session: session, p_limit: 7, p_before: comment },
      { p_owner: owner, p_session: session },
      { p_owner: owner, p_session: session, p_notification: comment },
    ],
  );
  for (const v of seen) {
    assert.equal(
      new Headers(v.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(v.init.redirect, 'error');
    assert(!(v.init.body as string).includes('PRIVATE'));
  }
  assert.throws(
    () =>
      reactions.likePublication(
        { subject: owner, accessToken: 'PRIVATE' },
        post,
        operation,
        null,
      ),
    ApiError,
  );
  assert.throws(
    () =>
      notifications.countPublicationNotifications({
        subject: owner,
        accessToken: 'PRIVATE',
      }),
    ApiError,
  );
});

void test('root executor forwards only the original authenticated owner/session and qualified source', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const comments = store.comments;
  assert(comments !== undefined);
  assert(comments.readPublicationCommentRoot !== undefined);
  const root = comments.readPublicationCommentRoot.bind(comments);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555';
  await root(principal, post, comment);
  assert.equal(seen.length, 1);
  const call = seen[0];
  assert(call !== undefined);
  assert.equal(
    call.url,
    'https://a.example/rest/v1/rpc/saker_publication_comment_root',
  );
  assert.deepEqual(JSON.parse(call.init.body as string), {
    p_owner: owner,
    p_session: session,
    p_post: post,
    p_comment: comment,
  });
  assert.equal(
    new Headers(call.init.headers).get('authorization'),
    'Bearer ' + executor,
  );
  assert.equal(call.init.redirect, 'error');
  assert(!(call.init.body as string).includes('PRIVATE'));
  assert.throws(
    () => root({ subject: owner, accessToken: 'PRIVATE' }, post, comment),
    ApiError,
  );
});

void test('private publication report RPC uses only server principal and explicit target/input', async () => {
  const calls: unknown[] = [];
  const store = new PostgrestPublicationStore(
    {
      callAuthenticated: <T>(
        name: string,
        credential: string,
        args: Readonly<Record<string, unknown>>,
      ) => {
        calls.push({ name, credential, args });
        return Promise.resolve({ publication_report_version: 1 } as T);
      },
      callAnonymous: () =>
        Promise.reject(new Error('anonymous report forbidden')),
    },
    executor,
  );
  const input = {
    requestId: operation,
    commentId: null,
    reason: 'spam',
    note: 'Chosen private note',
  };
  assert.equal(store.reports, store);
  await store.submitPublicationReport(principal, owner, input);
  assert.deepEqual(calls, [
    {
      name: 'saker_publication_report',
      credential: executor,
      args: {
        p_owner: owner,
        p_session: session,
        p_post: owner,
        p_request: operation,
        p_comment: null,
        p_reason: 'spam',
        p_note: 'Chosen private note',
      },
    },
  ]);
  assert.throws(
    () =>
      store.submitPublicationReport(
        { subject: owner, accessToken: 'PRIVATE' },
        owner,
        input,
      ),
    ApiError,
  );
  assert.equal(calls.length, 1);
});

void test('operator RPC transport derives original subject/session and never sends user bearer as executor', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationModerationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const report = '55555555-2222-4333-8444-555555555555',
    queue = {
      status: 'open' as const,
      limit: 20,
      beforeTime: null,
      beforeId: null,
    },
    action = {
      requestId: operation,
      expectedRevision: 1,
      action: 'mark_under_review' as const,
      note: 'Chosen reviewer note',
    };
  await store.listPublicationReports(principal, queue);
  await store.readPublicationReport(principal, report);
  await store.triagePublicationReport(principal, report, action);
  assert.deepEqual(
    seen.map((row) => ({
      url: row.url,
      args: JSON.parse(row.init.body as string) as unknown,
    })),
    [
      {
        url: 'https://a.example/rest/v1/rpc/saker_publication_report_queue',
        args: {
          p_owner: owner,
          p_session: session,
          p_status: 'open',
          p_limit: 20,
          p_before_time: null,
          p_before_id: null,
        },
      },
      {
        url: 'https://a.example/rest/v1/rpc/saker_publication_report_detail',
        args: { p_owner: owner, p_session: session, p_report: report },
      },
      {
        url: 'https://a.example/rest/v1/rpc/saker_publication_report_triage',
        args: {
          p_owner: owner,
          p_session: session,
          p_report: report,
          p_request: operation,
          p_expected_revision: 1,
          p_action: 'mark_under_review',
          p_note: 'Chosen reviewer note',
        },
      },
    ],
  );
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(row.init.redirect, 'error');
    assert(!(row.init.body as string).includes('PRIVATE-user-bearer'));
  }
  const missing = { subject: owner, accessToken: 'PRIVATE' };
  assert.throws(() => store.listPublicationReports(missing, queue), ApiError);
  assert.throws(() => store.readPublicationReport(missing, report), ApiError);
  assert.throws(
    () => store.triagePublicationReport(missing, report, action),
    ApiError,
  );
  assert.equal(seen.length, 3);
});
void test('operator capability and CAS states have sanitized permanent 403/409 meanings', async () => {
  for (const [code, status, name] of [
    ['P4001', 409, 'operator_revision_conflict'],
    ['P4003', 403, 'operator_access_refused'],
  ] as const) {
    const store = createPostgrestPublicationModerationStore({
      restUrl: 'https://a.example/rest/v1/',
      publishableKey: 'public-test',
      executorToken: executor,
      fetch: () =>
        Promise.resolve(
          Response.json(
            { code, message: 'PRIVATE SQL note', details: 'PRIVATE' },
            { status: 400 },
          ),
        ),
    });
    await assert.rejects(
      store.triagePublicationReport(principal, owner, {
        requestId: operation,
        expectedRevision: 1,
        action: 'mark_under_review',
        note: null,
      }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === status &&
        error.code === name &&
        error.failureKind === 'permanent_request' &&
        !error.message.includes('PRIVATE'),
    );
  }
});

void test('report-scoped target moderation RPCs retain server principal, original session and both chosen revisions', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationModerationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const targets = store.targets;
  assert(targets !== undefined);
  const report = '55555555-2222-4333-8444-555555555555',
    command = {
      requestId: operation,
      expectedReportRevision: 3,
      expectedRevision: 2,
      action: 'restore' as const,
      note: 'Chosen restoration note',
    };
  await targets.readPublicationModeration(principal, report);
  await targets.moderatePublicationTarget(principal, report, command);
  assert.deepEqual(
    seen.map((row) => ({
      url: row.url,
      args: JSON.parse(row.init.body as string) as unknown,
    })),
    [
      {
        url: 'https://a.example/rest/v1/rpc/saker_publication_report_moderation',
        args: { p_owner: owner, p_session: session, p_report: report },
      },
      {
        url: 'https://a.example/rest/v1/rpc/saker_publication_report_moderate',
        args: {
          p_owner: owner,
          p_session: session,
          p_report: report,
          p_request: operation,
          p_expected_report_revision: 3,
          p_expected_revision: 2,
          p_action: 'restore',
          p_note: 'Chosen restoration note',
        },
      },
    ],
  );
  for (const row of seen) {
    assert.equal(
      new Headers(row.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(row.init.redirect, 'error');
    assert(!(row.init.body as string).includes('PRIVATE-user-bearer'));
  }
  const missing = { subject: owner, accessToken: 'PRIVATE' };
  assert.throws(
    () => targets.readPublicationModeration(missing, report),
    ApiError,
  );
  assert.throws(
    () => targets.moderatePublicationTarget(missing, report, command),
    ApiError,
  );
  assert.equal(seen.length, 2);
});

void test('actor-card transport binds all operations to original server-derived owner/session and its separate avatar RPC', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({ actor_card_version: 1 }));
    },
  });
  const cards = store.cards;
  assert(cards !== undefined);
  const raw =
      '{ "actor_card_version":1, "handle":"chosen_handle", "display_name":"Chosen", "biography":"", "avatar":null }',
    chosen = ValidatedActorCardReview.parse(Buffer.from(raw)),
    input = { expectedRevision: 0, review: chosen };
  const fixture = JSON.parse(
    readFileSync(
      new URL('./fixtures/publication-client-media.json', import.meta.url),
      'utf8',
    ),
  ) as { base64: string };
  const image = ValidatedPublicationImage.parse(
      Buffer.from(fixture.base64, 'base64'),
    ),
    actor = '99999999-2222-4333-8444-555555555555',
    asset = '77777777-2222-4333-8444-555555555555';
  await cards.currentActorCard(principal);
  await cards.prepareActorCard(principal, operation, input);
  await cards.commitActorCard(principal, operation, input);
  await cards.actorCardStatus(principal, operation);
  await cards.putActorCardImage(principal, operation, image);
  await cards.withdrawActorCard(principal, {
    requestId: operation,
    expectedRevision: 1,
    expectedOperationId: operation,
  });
  await cards.readActorCard(principal, actor);
  await cards.readActorCardAsset(principal, actor, 1, asset);
  assert.deepEqual(
    seen.map((call) => call.url),
    [
      'current',
      'prepare',
      'commit',
      'status',
      'put_image',
      'withdraw',
      'read',
      'asset_read',
    ].map((name) => 'https://a.example/rest/v1/rpc/saker_actor_card_' + name),
  );
  const extra = [
    {},
    { p_operation: operation, p_expected_revision: 0, p_review: raw },
    { p_operation: operation, p_expected_revision: 0, p_review: raw },
    { p_operation: operation },
    { p_operation: operation, p_image_hex: image.bytes.toString('hex') },
    {
      p_request: operation,
      p_expected_revision: 1,
      p_expected_operation: operation,
    },
    { p_actor: actor },
    { p_actor: actor, p_revision: 1, p_asset: asset },
  ];
  for (const [index, call] of seen.entries()) {
    assert.equal(
      new Headers(call.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(call.init.redirect, 'error');
    assert.deepEqual(JSON.parse(call.init.body as string), {
      p_owner: owner,
      p_session: session,
      ...extra[index],
    });
    assert(!(call.init.body as string).includes('PRIVATE'));
  }
  const noSession = { subject: owner, accessToken: 'PRIVATE' };
  for (const invoke of [
    () => cards.currentActorCard(noSession),
    () => cards.prepareActorCard(noSession, operation, input),
    () => cards.commitActorCard(noSession, operation, input),
    () => cards.actorCardStatus(noSession, operation),
    () => cards.putActorCardImage(noSession, operation, image),
    () =>
      cards.withdrawActorCard(noSession, {
        requestId: operation,
        expectedRevision: 1,
        expectedOperationId: operation,
      }),
    () => cards.readActorCard(noSession, actor),
    () => cards.readActorCardAsset(noSession, actor, 1, asset),
  ])
    assert.throws(invoke, ApiError);
  assert.equal(seen.length, 8);
});

void test('edit RPC transport retains exact review/CAS and original server principal under executor', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  assert(store.edits);
  const post = '88888888-2222-4333-8444-555555555555';
  const input = parsePublicationEditInput(
    Buffer.from(
      JSON.stringify({
        publication_edit_version: 1,
        post_id: post,
        expected_revision: 4,
        review_json: review.reviewJson,
      }),
    ),
  );
  const media = JSON.parse(
    readFileSync(
      new URL('./fixtures/publication-client-media.json', import.meta.url),
      'utf8',
    ),
  ) as { base64: string };
  const image = ValidatedPublicationImage.parse(
    Buffer.from(media.base64, 'base64'),
  );
  await store.edits.currentPublicationHead(principal, post);
  await store.edits.preparePublicationEdit(principal, operation, input);
  await store.edits.putPublicationEditImage(principal, operation, 0, image);
  await store.edits.commitPublicationEdit(principal, operation, input);
  await store.edits.publicationEditStatus(principal, operation);
  assert.deepEqual(
    seen.map((r) => r.url.split('/').at(-1)),
    [
      'saker_publication_edit_head',
      'saker_publication_edit_prepare',
      'saker_publication_edit_put_image',
      'saker_publication_edit_commit',
      'saker_publication_edit_status',
    ],
  );
  const extras = [
    { p_post: post },
    {
      p_operation: operation,
      p_post: post,
      p_expected: 4,
      p_review: review.reviewJson,
    },
    {
      p_operation: operation,
      p_index: 0,
      p_image_hex: image.bytes.toString('hex'),
    },
    {
      p_operation: operation,
      p_post: post,
      p_expected: 4,
      p_review: review.reviewJson,
    },
    { p_operation: operation },
  ];
  for (const [i, r] of seen.entries()) {
    assert(typeof r.init.body === 'string');
    assert.deepEqual(JSON.parse(r.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[i],
    });
    assert.equal(
      new Headers(r.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(r.init.redirect, 'error');
    assert(!r.init.body.includes('PRIVATE'));
  }
});
void test('edit conflicts are distinct while quota/auth/retry errors retain sanitized meanings', async () => {
  const post = '88888888-2222-4333-8444-555555555555',
    input = parsePublicationEditInput(
      Buffer.from(
        JSON.stringify({
          publication_edit_version: 1,
          post_id: post,
          expected_revision: 1,
          review_json: review.reviewJson,
        }),
      ),
    );
  for (const [code, name, status] of [
    ['23505', 'publication_edit_conflict', 409],
    ['54000', 'publication_quota_exceeded', 429],
    ['42501', 'publication_session_unavailable', 401],
    ['40001', 'publication_transaction_retry', 503],
  ] as const) {
    const store = createPostgrestPublicationStore({
      restUrl: 'https://a.example/rest/v1/',
      publishableKey: 'public-test',
      executorToken: executor,
      fetch: () =>
        Promise.resolve(
          Response.json({ code, message: 'PRIVATE' }, { status: 400 }),
        ),
    });
    assert(store.edits);
    await assert.rejects(
      store.edits.preparePublicationEdit(principal, operation, input),
      (e: unknown) =>
        e instanceof ApiError &&
        e.code === name &&
        e.statusCode === status &&
        !e.message.includes('PRIVATE'),
    );
  }
  let calls = 0;
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: () => {
      calls++;
      return Promise.resolve(Response.json({}));
    },
  });
  assert(store.edits);
  await assert.rejects(
    store.edits.currentPublicationHead(
      { subject: owner, accessToken: 'PRIVATE' },
      post,
    ),
    ApiError,
  );
  assert.equal(calls, 0);
});

void test('v2 recipient transport forwards current-head and exact media revision without user credentials', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  assert(store.versionedRecipients);
  const profile = '22222222-2222-4333-8444-555555555555',
    post = '88888888-2222-4333-8444-555555555555',
    asset = '77777777-2222-4333-8444-555555555555';
  await store.versionedRecipients.listProfilePublicationsV2(
    principal,
    profile,
    7,
    post,
  );
  await store.versionedRecipients.readPublicationV2(principal, post);
  await store.versionedRecipients.readPublicationAssetV2(
    principal,
    post,
    9,
    asset,
  );
  assert.deepEqual(
    seen.map((r) => r.url.split('/').at(-1)),
    [
      'saker_profile_publications_v2',
      'saker_publication_read_v2',
      'saker_publication_asset_read_v2',
    ],
  );
  const extras = [
    { p_profile: profile, p_limit: 7, p_before: post },
    { p_post: post },
    { p_post: post, p_revision: 9, p_asset: asset },
  ];
  for (const [i, r] of seen.entries()) {
    assert(typeof r.init.body === 'string');
    assert.deepEqual(JSON.parse(r.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[i],
    });
    assert.equal(
      new Headers(r.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert(!r.init.body.includes('PRIVATE'));
  }
});

void test('v2 template adapter selects exact RPCs with captured owner/session and opaque cursor', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const templates = store.versionedTemplates;
  assert(templates);
  const profile = '22222222-2222-4333-8444-555555555555',
    actor = '99999999-2222-4333-8444-555555555555',
    post = '88888888-2222-4333-8444-555555555555';
  await templates.resolveRoutineTemplateActorV2(principal, profile);
  await templates.listRoutineTemplatesV2(principal, actor, 7, post);
  await templates.listRoutineTemplatesV2(principal, actor, 20);
  await templates.readRoutineTemplateV2(principal, post);
  assert.deepEqual(
    seen.map((call) => call.url.split('/').at(-1)),
    [
      'saker_routine_template_actor_v2',
      'saker_routine_templates_v2',
      'saker_routine_templates_v2',
      'saker_routine_template_v2',
    ],
  );
  const extras = [
    { p_profile: profile },
    { p_actor: actor, p_limit: 7, p_before: post },
    { p_actor: actor, p_limit: 20, p_before: null },
    { p_post: post },
  ];
  for (const [index, call] of seen.entries()) {
    assert.equal(call.init.redirect, 'error');
    assert.equal(
      new Headers(call.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert(typeof call.init.body === 'string');
    assert.deepEqual(JSON.parse(call.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[index],
    });
    assert(!call.init.body.includes('PRIVATE'));
  }
  const noSession = { subject: owner, accessToken: 'PRIVATE' };
  for (const invoke of [
    () => templates.resolveRoutineTemplateActorV2(noSession, profile),
    () => templates.listRoutineTemplatesV2(noSession, actor, 7, post),
    () => templates.readRoutineTemplateV2(noSession, post),
  ])
    assert.throws(invoke, ApiError);
  assert.equal(seen.length, 4);
});

void test('v2 comment adapter binds creation CAS and read head without preliminary lookup or user credentials', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const comments = store.versionedComments;
  assert(comments);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555',
    cursor = '66666666-2222-4333-8444-555555555555',
    body = '\ufeffExact chosen body';
  await comments.createPublicationCommentV2(principal, post, {
    requestId: operation,
    body,
    parentCommentId: null,
    publicationRevision: 7,
  });
  await comments.readPublicationCommentV2(principal, post, 7, comment);
  await comments.readPublicationCommentRootV2(principal, post, 7, comment);
  await comments.listPublicationCommentsV2(principal, post, 7, 9, cursor);
  await comments.listPublicationCommentsV2(principal, post, 7, 20);
  assert.deepEqual(
    seen.map((call) => call.url.split('/').at(-1)),
    [
      'saker_publication_comment_create_v2',
      'saker_publication_comment_read_v2',
      'saker_publication_comment_root_v2',
      'saker_publication_comments_v2',
      'saker_publication_comments_v2',
    ],
  );
  const extras = [
    {
      p_post: post,
      p_expected: 7,
      p_request: operation,
      p_body: body,
      p_parent: null,
    },
    { p_post: post, p_revision: 7, p_comment: comment },
    { p_post: post, p_revision: 7, p_comment: comment },
    { p_post: post, p_revision: 7, p_limit: 9, p_before: cursor },
    { p_post: post, p_revision: 7, p_limit: 20, p_before: null },
  ];
  for (const [index, call] of seen.entries()) {
    assert.equal(call.init.redirect, 'error');
    assert.equal(
      new Headers(call.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert(typeof call.init.body === 'string');
    assert.deepEqual(JSON.parse(call.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[index],
    });
    assert(!call.init.body.includes('PRIVATE'));
  }
  const noSession = { subject: owner, accessToken: 'PRIVATE' };
  for (const invoke of [
    () =>
      comments.createPublicationCommentV2(noSession, post, {
        requestId: operation,
        body,
        parentCommentId: null,
        publicationRevision: 7,
      }),
    () => comments.readPublicationCommentV2(noSession, post, 7, comment),
    () => comments.readPublicationCommentRootV2(noSession, post, 7, comment),
    () => comments.listPublicationCommentsV2(noSession, post, 7, 20),
  ])
    assert.throws(invoke, ApiError);
  assert.equal(seen.length, 5);
});

void test('v2 engagement and notification adapters retain captured CAS, exact read head and pointer-only selectors', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
    restUrl: 'https://a.example/rest/v1/',
    publishableKey: 'public-test',
    executorToken: executor,
    fetch: (url, init) => {
      seen.push({ url: url.toString(), init });
      return Promise.resolve(Response.json({}));
    },
  });
  const reactions = store.versionedReactions,
    notifications = store.versionedNotifications;
  assert(reactions);
  assert(notifications);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555',
    notice = '44444444-2222-4333-8444-555555555555';
  await reactions.likePublicationV2(principal, post, 7, operation, comment);
  await reactions.readPublicationEngagementV2(principal, post, 7, comment);
  await notifications.listPublicationNotificationsV2(principal, 9, notice);
  await notifications.listPublicationNotificationsV2(principal, 20);
  await notifications.countPublicationNotificationsV2(principal);
  await notifications.markPublicationNotificationReadV2(principal, notice);
  assert.deepEqual(
    seen.map((call) => call.url.split('/').at(-1)),
    [
      'saker_publication_like_v2',
      'saker_publication_engagement_v2',
      'saker_publication_notifications_v2',
      'saker_publication_notifications_v2',
      'saker_publication_notification_count_v2',
      'saker_publication_notification_read_v2',
    ],
  );
  const extras = [
    { p_post: post, p_expected: 7, p_request: operation, p_comment: comment },
    { p_post: post, p_revision: 7, p_comment: comment },
    { p_limit: 9, p_before: notice },
    { p_limit: 20, p_before: null },
    {},
    { p_notification: notice },
  ];
  for (const [index, call] of seen.entries()) {
    assert.equal(call.init.redirect, 'error');
    assert.equal(
      new Headers(call.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert(typeof call.init.body === 'string');
    assert.deepEqual(JSON.parse(call.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[index],
    });
    assert(!call.init.body.includes('PRIVATE'));
  }
  const noSession = { subject: owner, accessToken: 'PRIVATE' };
  for (const invoke of [
    () => reactions.likePublicationV2(noSession, post, 7, operation, comment),
    () => reactions.readPublicationEngagementV2(noSession, post, 7, comment),
    () => notifications.listPublicationNotificationsV2(noSession, 9),
    () => notifications.countPublicationNotificationsV2(noSession),
    () => notifications.markPublicationNotificationReadV2(noSession, notice),
  ])
    assert.throws(invoke, ApiError);
  assert.equal(seen.length, 6);
});

void test('v2 report executor binds exact captured content revision and private input without a preliminary read', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationStore({
      restUrl: 'https://a.example/rest/v1/',
      publishableKey: 'public-test',
      executorToken: executor,
      fetch: (url, init) => {
        seen.push({ url: url.toString(), init });
        return Promise.resolve(Response.json({}));
      },
    }),
    reports = store.versionedReports;
  assert(reports);
  const post = '88888888-2222-4333-8444-555555555555',
    comment = '77777777-2222-4333-8444-555555555555',
    input = {
      requestId: operation,
      commentId: comment,
      publicationRevision: 7,
      reason: 'spam',
      note: 'Chosen private note 🏃',
    };
  await reports.submitPublicationReportV2(principal, post, input);
  assert.equal(seen.length, 1);
  const call = seen[0];
  assert(call);
  assert.equal(
    call.url,
    'https://a.example/rest/v1/rpc/saker_publication_report_v2',
  );
  assert.equal(
    new Headers(call.init.headers).get('authorization'),
    'Bearer ' + executor,
  );
  assert.equal(call.init.redirect, 'error');
  assert(typeof call.init.body === 'string');
  assert.deepEqual(JSON.parse(call.init.body), {
    p_owner: owner,
    p_session: session,
    p_post: post,
    p_expected: 7,
    p_request: operation,
    p_comment: comment,
    p_reason: 'spam',
    p_note: input.note,
  });
  assert(!call.init.body.includes('PRIVATE'));
  assert.throws(
    () =>
      reports.submitPublicationReportV2(
        { subject: owner, accessToken: 'PRIVATE' },
        post,
        input,
      ),
    ApiError,
  );
  assert.equal(seen.length, 1);
});
void test('operator v2 executor keeps existing frozen-detail RPC and three independent captured revisions', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const store = createPostgrestPublicationModerationStore({
      restUrl: 'https://a.example/rest/v1/',
      publishableKey: 'public-test',
      executorToken: executor,
      fetch: (url, init) => {
        seen.push({ url: url.toString(), init });
        return Promise.resolve(Response.json({}));
      },
    }),
    current = store.versioned;
  assert(current);
  const report = '55555555-2222-4333-8444-555555555555',
    input = {
      requestId: operation,
      expectedReportRevision: 3,
      expectedRevision: 5,
      expectedContentRevision: 7,
      action: 'hide' as const,
      note: 'Chosen reviewer note',
    };
  await current.readPublicationReportV2(principal, report);
  await current.readPublicationModerationV2(principal, report);
  await current.moderatePublicationTargetV2(principal, report, input);
  assert.deepEqual(
    seen.map((call) => call.url.split('/').at(-1)),
    [
      'saker_publication_report_detail',
      'saker_publication_report_moderation_v2',
      'saker_publication_report_moderate_v2',
    ],
  );
  const extras = [
    { p_report: report },
    { p_report: report },
    {
      p_report: report,
      p_request: operation,
      p_expected_report_revision: 3,
      p_expected_revision: 5,
      p_expected_content_revision: 7,
      p_action: 'hide',
      p_note: input.note,
    },
  ];
  for (const [index, call] of seen.entries()) {
    assert.equal(
      new Headers(call.init.headers).get('authorization'),
      'Bearer ' + executor,
    );
    assert.equal(call.init.redirect, 'error');
    assert(typeof call.init.body === 'string');
    assert.deepEqual(JSON.parse(call.init.body), {
      p_owner: owner,
      p_session: session,
      ...extras[index],
    });
    assert(!call.init.body.includes('PRIVATE'));
  }
  const noSession = { subject: owner, accessToken: 'PRIVATE' };
  for (const invoke of [
    () => current.readPublicationReportV2(noSession, report),
    () => current.readPublicationModerationV2(noSession, report),
    () => current.moderatePublicationTargetV2(noSession, report, input),
  ])
    assert.throws(invoke, ApiError);
  assert.equal(seen.length, 3);
});
