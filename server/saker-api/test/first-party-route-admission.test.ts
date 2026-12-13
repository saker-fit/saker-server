import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ActorCardStore } from '../src/actor-card-store.js';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import { registerFederationRoutes } from '../src/federation-routes.js';
import type { FederationStore } from '../src/federation-store.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import type { PublicationStore } from '../src/publication-store.js';
import type { RoutineTemplateStore } from '../src/routine-template-store.js';
import { UnavailableSyncStore } from '../src/store.js';

// Owner, publication, actor-card, routine-template and federation routes
// accept only first-party sessions. Delegated (website) and externally scoped
// tokens are refused exactly as on the sync routes: 403 insufficient_scope.
const owner = '11111111-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555',
  actor = '99999999-2222-4333-8444-555555555555',
  operation = '0199a172-0000-7000-8000-000000000401',
  local = 'http://127.0.0.1:57001',
  remote = 'http://127.0.0.1:57002';
const scoped: Record<string, AuthenticatedPrincipal> = {
  external: {
    subject: owner,
    accessToken: 'external-token',
    sessionId: session,
    external: { clientId: 'third_party_client', scopes: ['profile:read'] },
  },
  delegated: {
    subject: owner,
    accessToken: 'delegated-token',
    sessionId: session,
    delegation: {
      issuer: 'https://website.example',
      audience: 'https://a.example/api/v1',
      clientId: 'saker_website',
    },
  },
};
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://a.example/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL('https://a.example/auth/v1'),
  canonicalOrigin: new URL('https://a.example'),
  host: '127.0.0.1',
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'synthetic-public-key',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};

function untouchable(counter: { calls: number }): object {
  return new Proxy(
    {},
    {
      get: (_target, property) =>
        property === 'then'
          ? undefined
          : () => {
              counter.calls++;
              return Promise.reject(new Error('store must not run'));
            },
    },
  );
}

const verifier = {
  verifyBearerToken: (token: string) => {
    const principal = Object.values(scoped).find(
      (value) => value.accessToken === token,
    );
    if (principal === undefined) throw authenticationRequired();
    return Promise.resolve(principal);
  },
};

async function publicationApp(counter: { calls: number }) {
  const unused = () => {
    counter.calls++;
    return Promise.reject(new Error('store must not run'));
  };
  const publicationStore: PublicationStore = {
    prepare: unused,
    putImage: unused,
    commit: unused,
    status: unused,
    cards: untouchable(counter) as ActorCardStore,
    templates: untouchable(counter) as RoutineTemplateStore,
  };
  return buildApp({
    config,
    store: new UnavailableSyncStore(),
    publicationStore,
    authVerifier: verifier,
  });
}

async function federationApp(counter: { calls: number }) {
  const app = Fastify({ logger: false });
  registerFederationRoutes(
    app,
    untouchable(counter) as FederationStore,
    verifier,
    {
      canonicalOrigin: local,
      instanceId: '66666666-2222-4333-8444-555555555555',
      origins: [local, remote],
      nowSeconds: () => 1_800_000_000,
    },
  );
  await app.ready();
  return app;
}

async function assertRefused(
  app: FastifyInstance,
  request: {
    method: 'GET' | 'PUT' | 'POST';
    url: string;
    headers?: Record<string, string>;
    payload?: string;
  },
): Promise<void> {
  for (const [kind, principal] of Object.entries(scoped)) {
    const response = await app.inject({
      ...request,
      headers: {
        ...request.headers,
        authorization: 'Bearer ' + principal.accessToken,
      },
    });
    assert.equal(response.statusCode, 403, kind + ' ' + request.url);
    const body = response.json<{
      error: { code: string; failure_kind: string; request_id: string };
    }>();
    assert.equal(body.error.code, 'insufficient_scope', kind);
    assert.equal(body.error.failure_kind, 'permanent_request', kind);
    assert.equal(typeof body.error.request_id, 'string', kind);
  }
}

void test('publication, actor-card and routine-template routes refuse delegated and external tokens', async () => {
  const counter = { calls: 0 };
  const app = await publicationApp(counter);
  try {
    await assertRefused(app, {
      method: 'PUT',
      url: '/api/v1/publications/' + operation + '/review',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    await assertRefused(app, { method: 'GET', url: '/api/v1/actor-card' });
    await assertRefused(app, {
      method: 'GET',
      url: '/api/v1/actors/' + actor + '/routine-templates',
    });
    // The first-party sync routes keep the same refusal.
    await assertRefused(app, {
      method: 'GET',
      url:
        '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403' +
        '&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=10',
    });
    assert.equal(counter.calls, 0);
  } finally {
    await app.close();
  }
});

void test('federation owner and operator routes refuse delegated and external tokens', async () => {
  const counter = { calls: 0 };
  const app = await federationApp(counter);
  const host = { host: new URL(local).host };
  try {
    await assertRefused(app, {
      method: 'GET',
      url: '/api/v1/federation/blocks',
      headers: host,
    });
    await assertRefused(app, {
      method: 'GET',
      url: '/api/v1/operator/federation/reports',
      headers: host,
    });
    assert.equal(counter.calls, 0);
  } finally {
    await app.close();
  }
});
