import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import type { SakerApiConfig } from '../src/config.js';
import { authenticationRequired } from '../src/errors.js';
import type { AuthenticatedPrincipal } from '../src/protocol.js';
import { UnavailableSyncStore } from '../src/store.js';

// The sync routes accept only first-party sessions. Delegated (website) and
// externally scoped tokens are refused: 403 insufficient_scope.
const owner = '11111111-2222-4333-8444-555555555555',
  session = '66666666-2222-4333-8444-555555555555';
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

const verifier = {
  verifyBearerToken: (token: string) => {
    const principal = Object.values(scoped).find(
      (value) => value.accessToken === token,
    );
    if (principal === undefined) throw authenticationRequired();
    return Promise.resolve(principal);
  },
};

void test('sync routes refuse delegated and external tokens', async () => {
  const app = await buildApp({
    config,
    store: new UnavailableSyncStore(),
    authVerifier: verifier,
  });
  try {
    for (const [kind, principal] of Object.entries(scoped)) {
      const response = await app.inject({
        method: 'GET',
        url:
          '/api/v1/sync/pull?device_id=0198b7f6-4d2a-7a8b-9c9d-001122334403' +
          '&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=10',
        headers: { authorization: 'Bearer ' + principal.accessToken },
      });
      assert.equal(response.statusCode, 403, kind);
      const body = response.json<{
        error: { code: string; failure_kind: string; request_id: string };
      }>();
      assert.equal(body.error.code, 'insufficient_scope', kind);
      assert.equal(body.error.failure_kind, 'permanent_request', kind);
      assert.equal(typeof body.error.request_id, 'string', kind);
    }
  } finally {
    await app.close();
  }
});
