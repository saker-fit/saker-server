import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildApp, requestTimeoutMilliseconds } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import {
  securityHeaders,
  strictTransportSecurity,
} from '../src/security-headers.js';
import { UnavailableSyncStore } from '../src/store.js';

function config(origin: string): SakerApiConfig {
  return {
    apiBaseUri: new URL(`${origin}/api/v1`),
    authAudience: 'authenticated',
    authIssuer: new URL(`${origin}/auth/v1`),
    canonicalOrigin: new URL(origin),
    host: '127.0.0.1',
    instanceId: '99999999-8888-4777-8666-555555555555',
    minimumClientVersion: 1,
    port: 3000,
    supabasePublishableKey: 'sb_publishable_synthetic',
    syncCanarySubjects: [],
    trustedProxyAddresses: false,
  };
}

async function app(origin: string) {
  return buildApp({
    authVerifier: {
      verifyBearerToken: () =>
        Promise.reject(new Error('These requests must not authenticate.')),
    },
    config: config(origin),
    store: new UnavailableSyncStore(),
  });
}

void test('every kind of response carries the security headers over HTTPS', async () => {
  const server = await app('https://synthetic.invalid');
  try {
    for (const [method, url, status] of [
      ['GET', '/healthz', 200],
      ['GET', '/.well-known/saker', 200],
      ['GET', '/readyz', 503],
      // Authentication runs before parameter validation on account routes.
      ['GET', '/api/v1/sync/pull', 401],
      ['GET', '/no-such-route', 404],
      ['PUT', `/api/v1/devices/${'d'.repeat(8)}`, 401],
    ] as const) {
      const response = await server.inject({ method, url });
      assert.equal(response.statusCode, status, `${method} ${url}`);
      for (const [name, value] of Object.entries(securityHeaders)) {
        assert.equal(response.headers[name], value, `${url} ${name}`);
      }
      assert.equal(
        response.headers['strict-transport-security'],
        strictTransportSecurity,
        url,
      );
      assert.equal(response.headers['cache-control'], 'no-store', url);
    }
  } finally {
    await server.close();
  }
});

void test('a route that sets its own cache policy keeps it', async () => {
  const server = await app('https://synthetic.invalid');
  server.get('/cacheable-probe', (_request, reply) =>
    reply.header('cache-control', 'public, max-age=60').send({ ok: true }),
  );
  try {
    const response = await server.inject({
      method: 'GET',
      url: '/cacheable-probe',
    });
    assert.equal(response.headers['cache-control'], 'public, max-age=60');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  } finally {
    await server.close();
  }
});

void test('loopback HTTP development gets no HSTS', async () => {
  const server = await app('http://127.0.0.1:3000');
  try {
    const response = await server.inject({ method: 'GET', url: '/healthz' });
    assert.equal(response.headers['strict-transport-security'], undefined);
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['cache-control'], 'no-store');
  } finally {
    await server.close();
  }
});

void test('requests that take too long to arrive are cut off', async () => {
  const server = await app('https://synthetic.invalid');
  try {
    assert.equal(requestTimeoutMilliseconds, 60_000);
    // Fastify passes it to Node's HTTP server, which enforces it.
    assert.equal(server.server.requestTimeout, requestTimeoutMilliseconds);
  } finally {
    await server.close();
  }
});
