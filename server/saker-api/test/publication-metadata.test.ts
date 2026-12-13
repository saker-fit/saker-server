import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import {
  createPostgrestPublicationStore,
  createPostgrestPublicationModerationStore,
} from '../src/postgrest-publication-store.js';
import type { PublicationStore } from '../src/publication-store.js';
import type { PublicationModerationStore } from '../src/publication-moderation-store.js';
import { UnavailableSyncStore } from '../src/store.js';

const config = loadConfig({
  SAKER_API_BASE_URI: 'https://a.example.test/api/v1',
  SAKER_AUTH_ISSUER: 'https://a.example.test/auth/v1',
  SAKER_CANONICAL_ORIGIN: 'https://a.example.test',
  SAKER_INSTANCE_ID: '99999999-8888-4777-8666-555555555555',
  SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  SAKER_TRUST_PROXY_CIDRS: 'none',
});
const executor = [
  'e30',
  Buffer.from(JSON.stringify({ role: 'saker_publication_executor' })).toString(
    'base64url',
  ),
  'synthetic',
].join('.');
let fetches = 0;
const options = {
  restUrl: 'https://a.example.test/rest/v1',
  publishableKey: 'sb_publishable_synthetic',
  executorToken: executor,
  fetch: () => {
    fetches++;
    return Promise.reject(
      new Error('Metadata must never call a private service'),
    );
  },
};
const full = createPostgrestPublicationStore(options),
  operators = createPostgrestPublicationModerationStore(options);
const core: PublicationStore = {
  prepare: full.prepare.bind(full),
  putImage: full.putImage.bind(full),
  commit: full.commit.bind(full),
  status: full.status.bind(full),
};
function required<T>(value: T | undefined): T {
  assert(
    value !== undefined,
    'The real adapter must compose this collaborator',
  );
  return value;
}
const legacy: PublicationStore = {
  ...core,
  cards: required(full.cards),
  reports: required(full.reports),
  comments: required(full.comments),
  reactions: required(full.reactions),
  notifications: required(full.notifications),
  templates: required(full.templates),
  recipients: required(full.recipients),
  withdrawals: required(full.withdrawals),
};
const versioned: PublicationStore = {
  ...legacy,
  versionedReports: required(full.versionedReports),
  versionedComments: required(full.versionedComments),
  versionedReactions: required(full.versionedReactions),
  versionedNotifications: required(full.versionedNotifications),
  versionedTemplates: required(full.versionedTemplates),
  versionedRecipients: required(full.versionedRecipients),
};
async function metadata(
  publications?: PublicationStore,
  moderation?: PublicationModerationStore,
) {
  let authorizations = 0;
  const before = fetches;
  const app = await buildApp({
    config,
    store: new UnavailableSyncStore(),
    authVerifier: {
      verifyBearerToken: () => {
        authorizations++;
        return Promise.reject(
          new Error('Public metadata requested authorization'),
        );
      },
    },
    ...(publications === undefined ? {} : { publicationStore: publications }),
    ...(moderation === undefined
      ? {}
      : { publicationModerationStore: moderation }),
  });
  try {
    const a = await app.inject({ method: 'GET', url: '/.well-known/saker' }),
      b = await app.inject({ method: 'GET', url: '/api/v1/instance' });
    assert.equal(a.statusCode, 200);
    assert.equal(b.statusCode, 200);
    const first = a.json<{ capabilities: string[] }>(),
      second = b.json<{ capabilities: string[] }>();
    assert.deepEqual(first.capabilities, second.capabilities);
    assert.equal(new Set(first.capabilities).size, first.capabilities.length);
    assert.equal(authorizations, 0);
    assert.equal(fetches, before);
    assert(!a.body.includes(executor));
    assert(!b.body.includes(executor));
    assert(!a.body.includes(options.publishableKey));
    assert(!b.body.includes(options.publishableKey));
    return first.capabilities.filter((value) =>
      value.startsWith('publication_'),
    );
  } finally {
    await app.close();
  }
}
void test('default-dark and partial publication composition preserve credential-free private metadata', async () => {
  assert.deepEqual(await metadata(), []);
  assert.deepEqual(await metadata(core), []);
});
void test('both public documents advertise exactly the complete consumed graph and optional edit contracts', async () => {
  assert.deepEqual(await metadata(legacy), ['publication_graph_v1']);
  assert.deepEqual(await metadata(versioned), [
    'publication_graph_v1',
    'publication_graph_v2',
  ]);
  assert.deepEqual(await metadata(full), [
    'publication_graph_v1',
    'publication_graph_v2',
    'publication_edits_v1',
  ]);
});
void test('each missing base collaborator and optional authoritative root prevents a full graph claim', async () => {
  for (const key of [
    'cards',
    'reports',
    'comments',
    'reactions',
    'notifications',
    'templates',
    'recipients',
    'withdrawals',
  ] as const) {
    const partial = Object.fromEntries(
      Object.entries(legacy).filter(([name]) => name !== key),
    ) as unknown as PublicationStore;
    assert.deepEqual(await metadata(partial), [], key);
  }
  const comments = required(full.comments);
  const noRoot: PublicationStore = {
    ...legacy,
    comments: {
      listPublicationComments: comments.listPublicationComments.bind(comments),
      createPublicationComment:
        comments.createPublicationComment.bind(comments),
      deletePublicationComment:
        comments.deletePublicationComment.bind(comments),
      readPublicationComment: comments.readPublicationComment.bind(comments),
    },
  };
  assert.deepEqual(await metadata(noRoot), []);
});
void test('partial v2 availability cannot advertise the v2 graph or edit routes as a coherent bundle', async () => {
  for (const key of [
    'versionedReports',
    'versionedComments',
    'versionedReactions',
    'versionedNotifications',
    'versionedTemplates',
    'versionedRecipients',
  ] as const) {
    const partial = Object.fromEntries(
      Object.entries(versioned).filter(([name]) => name !== key),
    ) as unknown as PublicationStore;
    assert.deepEqual(await metadata(partial), ['publication_graph_v1'], key);
  }
});
void test('operator availability is separate from publication and every metadata request remains unauthenticated', async () => {
  assert.deepEqual(await metadata(undefined, operators), [
    'publication_operator_v1',
    'publication_operator_v2',
  ]);
  const triage: PublicationModerationStore = {
    listPublicationReports: operators.listPublicationReports.bind(operators),
    readPublicationReport: operators.readPublicationReport.bind(operators),
    triagePublicationReport: operators.triagePublicationReport.bind(operators),
  };
  assert.deepEqual(await metadata(full, triage), [
    'publication_graph_v1',
    'publication_graph_v2',
    'publication_edits_v1',
  ]);
});
