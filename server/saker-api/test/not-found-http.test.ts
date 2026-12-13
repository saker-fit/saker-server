import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';

import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';

void test(
  'malformed and overlong HTTP targets return safe errors and keep serving',
  { timeout: 30_000 },
  async () => {
    const config: SakerApiConfig = {
      apiBaseUri: new URL('https://synthetic.invalid/api/v1'),
      authAudience: 'authenticated',
      authIssuer: new URL('https://synthetic.invalid/auth/v1'),
      canonicalOrigin: new URL('https://synthetic.invalid'),
      host: '127.0.0.1',
      instanceId: '99999999-8888-4777-8666-555555555555',
      minimumClientVersion: 1,
      port: 3000,
      supabasePublishableKey: 'sb_publishable_synthetic',
      syncCanarySubjects: [],
      trustedProxyAddresses: false,
    };
    let authCalls = 0;
    const app = await buildApp({
      authVerifier: {
        verifyBearerToken: () => {
          authCalls++;
          return Promise.reject(
            new Error('Unknown routes must not authenticate.'),
          );
        },
      },
      config,
      store: new UnavailableSyncStore(),
    });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      assert(address !== null && typeof address !== 'string');
      for (const method of ['GET', 'POST', 'PATCH']) {
        for (const path of [
          '/api/v1/private/%ZZ',
          '/public/%E0%A4%A',
          '/api/v1/devices/%',
          `/api/v1/devices/${'a'.repeat(120)}`,
          '/ordinary-unknown-route',
        ]) {
          const response = await exchange(address.port, method, path);
          assert(
            response.status === 400 || response.status === 404,
            `${method} ${path}: ${String(response.status)}`,
          );
          if (response.status === 404) {
            const body = JSON.parse(response.body) as {
              error: { code: string; message: string; request_id: string };
            };
            assert.equal(body.error.code, 'route_not_found');
            assert.equal(typeof body.error.request_id, 'string');
            assert(!response.body.includes(path));
          } else {
            // The main router's existing native 400 path is separate from the
            // custom 404 handler; preserve that response contract as well.
            const body = JSON.parse(response.body) as {
              code: string;
              error: string;
              statusCode: number;
            };
            assert.equal(body.code, 'FST_ERR_BAD_URL');
            assert.equal(body.error, 'Bad Request');
            assert.equal(body.statusCode, 400);
          }
          assert(!response.body.includes('ApiError'));
          const healthy = await exchange(address.port, 'GET', '/healthz');
          assert.equal(healthy.status, 200);
          assert.deepEqual(JSON.parse(healthy.body), { status: 'ok' });
        }
      }
      assert.equal(authCalls, 0);
    } finally {
      await app.close();
    }
  },
);

function exchange(
  port: number,
  method: string,
  path: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: '127.0.0.1', method, path, port },
      (incoming) => {
        let body = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk: string) => {
          body += chunk;
        });
        incoming.on('error', reject);
        incoming.on('end', () => {
          resolve({ status: incoming.statusCode ?? 0, body });
        });
      },
    );
    outgoing.setTimeout(3_000, () => {
      outgoing.destroy(new Error('Local HTTP regression deadline exceeded.'));
    });
    outgoing.on('error', reject);
    outgoing.end();
  });
}
