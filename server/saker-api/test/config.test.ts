import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  discoveryDocument,
  instanceDocument,
  loadConfig,
} from '../src/config.js';

const validEnvironment: NodeJS.ProcessEnv = {
  SAKER_API_BASE_URI: 'https://api.saker.fit/api/v1',
  SAKER_AUTH_ISSUER: 'https://project.supabase.co/auth/v1',
  SAKER_CANONICAL_ORIGIN: 'https://saker.fit',
  SAKER_INSTANCE_ID: '99999999-8888-4777-8666-555555555555',
  SAKER_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
  SAKER_TRUST_PROXY_CIDRS: '10.0.0.0/8,fd00::/8',
};

void describe('Saker API configuration', () => {
  void test('loads an explicit secure deployment configuration', () => {
    const config = loadConfig(validEnvironment);
    const discovery = discoveryDocument(config);

    assert.equal(config.port, 3000);
    assert.deepEqual(config.syncStore, { kind: 'unavailable' });
    assert.deepEqual(config.syncCanarySubjects, []);
    assert.deepEqual(config.trustedProxyAddresses, ['10.0.0.0/8', 'fd00::/8']);
    assert.equal(discovery.canonical_origin, 'https://saker.fit');
    assert.equal(discovery.api_base_uri, 'https://api.saker.fit/api/v1');
    assert.equal(
      JSON.stringify(discovery).includes('sb_publishable_test_key'),
      false,
    );
  });

  void test('announces invite-only sign-ups only when the operator turns them on', () => {
    assert.ok(
      !discoveryDocument(loadConfig(validEnvironment)).capabilities.includes(
        'signup_invite_v1',
      ),
    );
    const invited = loadConfig({
      ...validEnvironment,
      SAKER_SIGNUP_INVITE_ONLY: 'true',
    });
    assert.ok(
      discoveryDocument(invited).capabilities.includes('signup_invite_v1'),
    );
    assert.ok(
      instanceDocument(
        invited,
        new Date('2026-12-23T00:00:00Z'),
      ).capabilities.includes('signup_invite_v1'),
    );
    assert.ok(
      !discoveryDocument(
        loadConfig({ ...validEnvironment, SAKER_SIGNUP_INVITE_ONLY: 'false' }),
      ).capabilities.includes('signup_invite_v1'),
    );
    assert.throws(
      () =>
        loadConfig({ ...validEnvironment, SAKER_SIGNUP_INVITE_ONLY: 'yes' }),
      /SAKER_SIGNUP_INVITE_ONLY must be true or false/,
    );
  });

  void test('publishes matching public setup metadata only after explicit operator opt-in', () => {
    const metadata = {
      SAKER_ACCOUNT_SETUP_ENABLED: 'true',
      SAKER_OPERATOR_NAME: 'Synthetic operator',
      SAKER_PRIVACY_NOTICE:
        'Your private history is stored on this home server.',
      SAKER_SUPPORT_CONTACT: 'Synthetic support only',
    };
    const configured = loadConfig({ ...validEnvironment, ...metadata });
    const first = discoveryDocument(configured);
    const second = instanceDocument(
      configured,
      new Date('2026-10-17T00:00:00Z'),
    );
    assert.deepEqual(first.account_setup, {
      schema_version: 1,
      auth_public_key: validEnvironment.SAKER_SUPABASE_PUBLISHABLE_KEY,
      operator_name: metadata.SAKER_OPERATOR_NAME,
      privacy_notice: metadata.SAKER_PRIVACY_NOTICE,
      support_contact: metadata.SAKER_SUPPORT_CONTACT,
    });
    assert.deepEqual(first.account_setup, second.account_setup);
    assert.ok(first.capabilities.includes('account_setup_v1'));
    assert.equal(
      discoveryDocument(
        loadConfig({
          ...validEnvironment,
          ...metadata,
          SAKER_ACCOUNT_SETUP_ENABLED: 'false',
        }),
      ).account_setup,
      undefined,
    );
    for (const change of [
      { SAKER_ACCOUNT_SETUP_ENABLED: 'yes' },
      { SAKER_OPERATOR_NAME: undefined },
      { SAKER_PRIVACY_NOTICE: 'x'.repeat(4097) },
      { SAKER_OPERATOR_NAME: '\u202eSpoofed' },
      { SAKER_SUPPORT_CONTACT: 'x\u0000hidden' },
      { SAKER_OPERATOR_NAME: 'é'.repeat(61) },
    ]) {
      assert.throws(() =>
        loadConfig({ ...validEnvironment, ...metadata, ...change }),
      );
    }
    for (const key of [
      'sb_secret_SYNTHETIC_FORBIDDEN',
      legacyApiKey('service_role'),
    ]) {
      assert.throws(
        () => discoveryDocument({ ...configured, supabasePublishableKey: key }),
        (error: unknown) =>
          error instanceof Error && !error.message.includes(key),
      );
    }
  });

  void test('keeps the sync canary default-deny and strictly parses explicit subjects', () => {
    const first = '11111111-2222-4333-8444-555555555555';
    const second = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const configured = loadConfig({
      ...validEnvironment,
      SAKER_SYNC_CANARY_SUBJECTS: ` ${first},${second} `,
    });

    assert.deepEqual(configured.syncCanarySubjects, [first, second]);
    assert.equal(Object.isFrozen(configured.syncCanarySubjects), true);

    for (const invalid of [
      '*',
      `${first},`,
      `${first},${first}`,
      second.toUpperCase(),
      'not-a-subject',
    ]) {
      assert.throws(() =>
        loadConfig({
          ...validEnvironment,
          SAKER_SYNC_CANARY_SUBJECTS: invalid,
        }),
      );
    }

    const tooMany = Array.from(
      { length: 101 },
      (_, index) =>
        `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    ).join(',');
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_SYNC_CANARY_SUBJECTS: tooMany,
      }),
    );
  });

  void test('enables PostgREST only with an explicit canonical Data API URL', () => {
    const config = loadConfig({
      ...validEnvironment,
      SAKER_SUPABASE_REST_URL: 'https://project.supabase.co/rest/v1',
      SAKER_SYNC_STORE: 'supabase_postgrest',
    });

    if (config.syncStore.kind !== 'supabase_postgrest') {
      assert.fail('Expected a PostgREST sync-store configuration.');
    }
    assert.equal(
      config.syncStore.restUrl.toString(),
      'https://project.supabase.co/rest/v1/',
    );
    const discoveryJson = JSON.stringify(discoveryDocument(config));
    assert.equal(discoveryJson.includes('project.supabase.co/rest/v1'), false);
    assert.equal(discoveryJson.includes(config.supabasePublishableKey), false);
  });

  void test('requires a recognized store kind and its URL only when enabled', () => {
    assert.equal(
      loadConfig({
        ...validEnvironment,
        SAKER_SUPABASE_REST_URL: undefined,
        SAKER_SYNC_STORE: undefined,
      }).syncStore.kind,
      'unavailable',
    );
    assert.throws(() =>
      loadConfig({ ...validEnvironment, SAKER_SYNC_STORE: 'postgres' }),
    );
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_SUPABASE_REST_URL: undefined,
        SAKER_SYNC_STORE: 'supabase_postgrest',
      }),
    );
  });

  void test('rejects ambiguous or insecure PostgREST URLs', () => {
    const rejectedUrls = [
      'http://project.supabase.co/rest/v1',
      'https://user:secret@project.supabase.co/rest/v1',
      'https://project.supabase.co/rest/v1?schema=public',
      'https://project.supabase.co/rest/v1#fragment',
      'https://project.supabase.co',
      'https://project.supabase.co/rest/v1/rpc',
      'https://other.supabase.co/rest/v1',
    ];
    for (const restUrl of rejectedUrls) {
      assert.throws(() =>
        loadConfig({
          ...validEnvironment,
          SAKER_SUPABASE_REST_URL: restUrl,
          SAKER_SYNC_STORE: 'supabase_postgrest',
        }),
      );
    }

    const loopback = loadConfig({
      ...validEnvironment,
      SAKER_AUTH_ISSUER: 'http://127.0.0.1:54321/auth/v1',
      SAKER_SUPABASE_REST_URL: 'http://127.0.0.1:54321/rest/v1',
      SAKER_SYNC_STORE: 'supabase_postgrest',
    });
    assert.equal(loopback.syncStore.kind, 'supabase_postgrest');

    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_AUTH_ISSUER: 'http://127.0.0.1:54321/auth/v1',
        SAKER_SUPABASE_REST_URL: 'http://127.0.0.1:54322/rest/v1',
        SAKER_SYNC_STORE: 'supabase_postgrest',
      }),
    );
  });

  void test('binds PostgREST to the normalized Auth issuer origin', () => {
    const customDomain = loadConfig({
      ...validEnvironment,
      SAKER_AUTH_ISSUER: 'https://API.SAKER.EXAMPLE:443/auth/v1',
      SAKER_SUPABASE_REST_URL: 'https://api.saker.example/rest/v1',
      SAKER_SYNC_STORE: 'supabase_postgrest',
    });
    if (customDomain.syncStore.kind !== 'supabase_postgrest') {
      assert.fail('Expected a PostgREST sync-store configuration.');
    }
    assert.equal(
      customDomain.syncStore.restUrl.toString(),
      'https://api.saker.example/rest/v1/',
    );

    for (const mismatch of [
      {
        issuer: 'https://api.saker.example/auth/v1',
        rest: 'https://project.supabase.co/rest/v1',
      },
      {
        issuer: 'http://localhost:54321/auth/v1',
        rest: 'http://127.0.0.1:54321/rest/v1',
      },
      {
        issuer: 'https://localhost:54321/auth/v1',
        rest: 'http://localhost:54321/rest/v1',
      },
    ]) {
      assert.throws(() =>
        loadConfig({
          ...validEnvironment,
          SAKER_AUTH_ISSUER: mismatch.issuer,
          SAKER_SUPABASE_REST_URL: mismatch.rest,
          SAKER_SYNC_STORE: 'supabase_postgrest',
        }),
      );
    }
  });

  void test('accepts only low-privilege Supabase API key forms', () => {
    const legacyAnonKey = legacyApiKey('anon');
    assert.equal(
      loadConfig({
        ...validEnvironment,
        SAKER_SUPABASE_PUBLISHABLE_KEY: legacyAnonKey,
      }).supabasePublishableKey,
      legacyAnonKey,
    );
    assert.equal(
      loadConfig(validEnvironment).supabasePublishableKey,
      'sb_publishable_test_key',
    );

    const sensitiveRejectedKeys = [
      'sb_secret_never_accept_this',
      legacyApiKey('service_role'),
      legacyApiKey('authenticated'),
      legacyApiKey(undefined),
    ];
    for (const key of sensitiveRejectedKeys) {
      assert.throws(
        () =>
          loadConfig({
            ...validEnvironment,
            SAKER_SUPABASE_PUBLISHABLE_KEY: key,
          }),
        (error: unknown) =>
          error instanceof Error && !error.message.includes(key),
      );
    }
    const malformedKeys = [
      'not-a-supabase-key',
      'sb_publishable_',
      `sb_publishable_${'a'.repeat(4096)}`,
    ];
    for (const key of malformedKeys) {
      assert.throws(() =>
        loadConfig({
          ...validEnvironment,
          SAKER_SUPABASE_PUBLISHABLE_KEY: key,
        }),
      );
    }
  });

  void test('rejects credentials and non-loopback plaintext URLs', () => {
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_CANONICAL_ORIGIN: 'http://saker.fit',
      }),
    );
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_API_BASE_URI: 'https://user:secret@api.saker.fit/api/v1',
      }),
    );
  });

  void test('permits loopback HTTP for disposable local development only', () => {
    const config = loadConfig({
      ...validEnvironment,
      SAKER_API_BASE_URI: 'http://127.0.0.1:3000/api/v1',
      SAKER_AUTH_ISSUER: 'http://localhost:54321/auth/v1',
      SAKER_CANONICAL_ORIGIN: 'http://localhost:3000',
    });

    assert.equal(config.canonicalOrigin.origin, 'http://localhost:3000');
  });

  void test('requires an explicit bounded trusted-proxy topology', () => {
    assert.throws(() =>
      loadConfig({ ...validEnvironment, SAKER_TRUST_PROXY_CIDRS: undefined }),
    );
    assert.throws(() =>
      loadConfig({ ...validEnvironment, SAKER_TRUST_PROXY_CIDRS: '0.0.0.0/0' }),
    );
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_TRUST_PROXY_CIDRS: 'proxy.local',
      }),
    );
    assert.throws(() =>
      loadConfig({
        ...validEnvironment,
        SAKER_TRUST_PROXY_CIDRS: '10.0.0.0/1e1',
      }),
    );

    const direct = loadConfig({
      ...validEnvironment,
      SAKER_TRUST_PROXY_CIDRS: 'none',
    });
    assert.equal(direct.trustedProxyAddresses, false);
  });
});

function legacyApiKey(role: string | undefined): string {
  const payload: Record<string, unknown> = {
    exp: 4_102_444_800,
    iss: 'supabase',
  };
  if (role !== undefined) payload.role = role;
  return [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode(payload),
    encode('synthetic-signature'),
  ].join('.');
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

void test('delegation single-use jti is on unless explicitly turned off (B7-07)', () => {
  const delegated = {
    ...validEnvironment,
    SAKER_DELEGATION_ENABLED: 'true',
    SAKER_DELEGATION_ISSUER: 'https://saker.example/connect-ai',
    SAKER_DELEGATION_JWKS_URL: 'https://saker.example/connect-ai/jwks',
    SAKER_SEMANTIC_DATABASE_URL:
      'postgres://saker_semantic@db.invalid/postgres',
  };
  assert.equal(loadConfig(delegated).delegation?.singleUseJti, true);
  assert.equal(
    loadConfig({ ...delegated, SAKER_DELEGATION_SINGLE_USE_JTI: 'true' })
      .delegation?.singleUseJti,
    true,
  );
  assert.equal(
    loadConfig({ ...delegated, SAKER_DELEGATION_SINGLE_USE_JTI: 'false' })
      .delegation?.singleUseJti,
    undefined,
  );
  assert.throws(
    () => loadConfig({ ...delegated, SAKER_DELEGATION_SINGLE_USE_JTI: '1' }),
    /single-use/,
  );
});
