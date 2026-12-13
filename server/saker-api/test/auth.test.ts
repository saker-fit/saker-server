import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { exportJWK, generateKeyPair, SignJWT } from 'jose';

import {
  bearerTokenFromAuthorization,
  SupabaseAuthVerifier,
} from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { ApiError } from '../src/errors.js';

const subject = '11111111-2222-4333-8444-555555555555';
const issuer = 'https://project.supabase.co/auth/v1';
const config: SakerApiConfig = Object.freeze({
  apiBaseUri: new URL('https://api.saker.fit/api/v1'),
  authAudience: 'authenticated',
  authIssuer: new URL(issuer),
  canonicalOrigin: new URL('https://saker.fit'),
  host: '127.0.0.1',
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  port: 3000,
  supabasePublishableKey: 'sb_publishable_test_key',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
});

void describe('Supabase authentication boundary', () => {
  void test('strictly parses one Bearer token', () => {
    assert.equal(
      bearerTokenFromAuthorization('Bearer token-value'),
      'token-value',
    );
    assert.throws(() => bearerTokenFromAuthorization(undefined), ApiError);
    assert.throws(
      () => bearerTokenFromAuthorization('bearer token-value'),
      ApiError,
    );
    assert.throws(
      () => bearerTokenFromAuthorization('Bearer two tokens'),
      ApiError,
    );
  });

  void test('legacy HS256 tokens are accepted only after the Auth user endpoint validates them', async () => {
    const token = legacyToken({
      aud: 'authenticated',
      exp: 1_800_000_000,
      iss: issuer,
      sub: subject,
    });
    let observedAuthorization: string | null = null;
    const observedSignals: AbortSignal[] = [];
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: (_input, init) => {
        observedAuthorization = new Headers(init?.headers).get('authorization');
        if (init?.signal != null) observedSignals.push(init.signal);
        return Promise.resolve(
          Response.json({ id: subject, is_anonymous: false }),
        );
      },
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });

    const principal = await verifier.verifyBearerToken(token);

    assert.equal(principal.subject, subject);
    assert.equal(principal.accessToken, token);
    assert.equal(observedAuthorization, `Bearer ${token}`);
    assert.equal(observedSignals.length, 1);
    assert.equal(observedSignals[0]?.aborted, false);
  });

  void test('asymmetric tokens require a numeric future expiration', async () => {
    const fixture = await asymmetricFixture();
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => Promise.resolve(Response.json(fixture.jwks)),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });

    const principal = await verifier.verifyBearerToken(fixture.validToken);
    assert.equal(principal.subject, subject);
    await assert.rejects(
      verifier.verifyBearerToken(fixture.missingExpirationToken),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 401 &&
        error.code === 'invalid_token',
    );
    await assert.rejects(
      verifier.verifyBearerToken(fixture.expiredToken),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 401 &&
        error.code === 'token_expired',
    );
  });

  void test('asymmetric tokens enforce issuer, audience, subject, not-before, role, signature, and non-anonymous users', async () => {
    const fixture = await asymmetricFixture();
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => Promise.resolve(Response.json(fixture.jwks)),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });

    for (const token of [
      fixture.wrongIssuerToken,
      fixture.wrongAudienceToken,
      fixture.futureNotBeforeToken,
      fixture.missingRoleToken,
      fixture.wrongRoleToken,
      fixture.wrongSignatureToken,
    ]) {
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isInvalidTokenFailure,
      );
    }
    for (const token of [
      fixture.missingSubjectToken,
      fixture.malformedSubjectToken,
      fixture.anonymousToken,
    ]) {
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isInvalidSubjectFailure,
      );
    }
  });

  void test('unsupported JWT algorithms are rejected without contacting Auth or JWKS', async () => {
    let fetchCalled = false;
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => {
        fetchCalled = true;
        return Promise.reject(new Error('must not be called'));
      },
    });
    const token = rawToken(
      { alg: 'HS512', typ: 'JWT' },
      {
        aud: 'authenticated',
        exp: 1_800_000_000,
        iss: issuer,
        role: 'authenticated',
        sub: subject,
      },
    );

    await assert.rejects(
      verifier.verifyBearerToken(token),
      isInvalidTokenFailure,
    );
    assert.equal(fetchCalled, false);
  });

  void test('remote JWKS failures remain retryable instead of invalidating the session', async () => {
    const fixture = await asymmetricFixture();
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => Promise.reject(new TypeError('JWKS offline')),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });

    await assert.rejects(
      verifier.verifyBearerToken(fixture.validToken),
      isRetryableAuthDependencyFailure,
    );
  });

  void test('legacy token claims remain bounded after remote signature validation', async () => {
    const expired = legacyToken({
      aud: 'authenticated',
      exp: 1,
      iss: issuer,
      sub: subject,
    });
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () =>
        Promise.resolve(Response.json({ id: subject, is_anonymous: false })),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });

    await assert.rejects(
      verifier.verifyBearerToken(expired),
      (error: unknown) =>
        error instanceof ApiError && error.code === 'invalid_token',
    );
  });

  void test('legacy tokens enforce issuer, audience, subject, not-before, role, and anonymous status after Auth validation', async () => {
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () =>
        Promise.resolve(Response.json({ id: subject, is_anonymous: false })),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });
    const baseClaims = {
      aud: 'authenticated',
      exp: 1_800_000_000,
      iss: issuer,
      sub: subject,
    };
    const wrongSubject = '22222222-3333-4444-8555-666666666666';
    const invalidTokens = [
      legacyToken({ ...baseClaims, iss: 'https://other.supabase.co/auth/v1' }),
      legacyToken({ ...baseClaims, aud: 'other-audience' }),
      legacyToken({ ...baseClaims, sub: wrongSubject }),
      legacyToken({ ...baseClaims, nbf: 1_900_000_000 }),
      legacyToken({ ...baseClaims, nbf: 'not-a-number' }),
      rawLegacyToken(baseClaims),
      rawLegacyToken({ ...baseClaims, role: 'anon' }),
      rawLegacyToken({ ...baseClaims, role: 'service_role' }),
      legacyToken({ ...baseClaims, is_anonymous: true }),
    ];

    for (const token of invalidTokens) {
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isAuthenticationFailure,
      );
    }

    const anonymousUserVerifier = new SupabaseAuthVerifier(config, {
      fetch: () =>
        Promise.resolve(Response.json({ id: subject, is_anonymous: true })),
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });
    await assert.rejects(
      anonymousUserVerifier.verifyBearerToken(validLegacyToken()),
      isInvalidTokenFailure,
    );
  });

  void test('Auth dependency failures are retryable and do not accept decoded claims', async () => {
    const token = legacyToken({
      aud: 'authenticated',
      exp: 1_800_000_000,
      iss: issuer,
      sub: subject,
    });
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => Promise.reject(new Error('offline')),
    });

    await assert.rejects(
      verifier.verifyBearerToken(token),
      isRetryableAuthDependencyFailure,
    );
  });

  void test('legacy Auth rate limits and server failures remain retryable', async () => {
    const token = validLegacyToken();

    for (const status of [429, 500, 503]) {
      const verifier = new SupabaseAuthVerifier(config, {
        fetch: () => Promise.resolve(new Response(null, { status })),
      });
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isRetryableAuthDependencyFailure,
      );
    }
  });

  void test('malformed successful Auth responses remain retryable', async () => {
    const token = validLegacyToken();
    const responses = [
      new Response('{not-json', {
        headers: { 'content-type': 'application/json' },
        status: 200,
      }),
      Response.json({ id: subject }),
    ];

    for (const response of responses) {
      const verifier = new SupabaseAuthVerifier(config, {
        fetch: () => Promise.resolve(response),
      });
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isRetryableAuthDependencyFailure,
      );
    }
  });

  void test('junk legacy tokens never reach Auth, and a refused token is not re-sent (BE2-08)', async () => {
    let calls = 0;
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => {
        calls += 1;
        return Promise.resolve(new Response(null, { status: 403 }));
      },
      now: () => new Date('2026-08-26T00:00:00.000Z'),
    });
    const baseClaims = {
      aud: 'authenticated',
      exp: 1_800_000_000,
      iss: issuer,
      sub: subject,
    };
    for (const token of [
      legacyToken({ ...baseClaims, iss: 'https://other.supabase.co/auth/v1' }),
      legacyToken({ ...baseClaims, aud: 'other-audience' }),
      legacyToken({ ...baseClaims, exp: 1 }),
      legacyToken({ ...baseClaims, sub: 'not-a-uuid' }),
      rawLegacyToken({ ...baseClaims, role: 'anon' }),
      legacyToken({ ...baseClaims, is_anonymous: true }),
    ])
      await assert.rejects(
        verifier.verifyBearerToken(token),
        isInvalidTokenFailure,
      );
    assert.equal(calls, 0);
    const refused = validLegacyToken();
    for (let attempt = 0; attempt < 3; attempt += 1)
      await assert.rejects(
        verifier.verifyBearerToken(refused),
        isInvalidTokenFailure,
      );
    assert.equal(calls, 1);
  });

  void test('real legacy Auth 4xx responses remain invalid-token failures', async () => {
    const verifier = new SupabaseAuthVerifier(config, {
      fetch: () => Promise.resolve(new Response(null, { status: 401 })),
    });

    await assert.rejects(
      verifier.verifyBearerToken(validLegacyToken()),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 401 &&
        error.code === 'invalid_token',
    );
  });
});

function validLegacyToken(): string {
  return legacyToken({
    aud: 'authenticated',
    exp: 1_800_000_000,
    iss: issuer,
    sub: subject,
  });
}

async function asymmetricFixture(): Promise<{
  readonly anonymousToken: string;
  readonly expiredToken: string;
  readonly futureNotBeforeToken: string;
  readonly jwks: { readonly keys: readonly Record<string, unknown>[] };
  readonly malformedSubjectToken: string;
  readonly missingExpirationToken: string;
  readonly missingRoleToken: string;
  readonly missingSubjectToken: string;
  readonly validToken: string;
  readonly wrongAudienceToken: string;
  readonly wrongIssuerToken: string;
  readonly wrongRoleToken: string;
  readonly wrongSignatureToken: string;
}> {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const { privateKey: wrongPrivateKey } = await generateKeyPair('ES256');
  const publicJwk: Record<string, unknown> = {
    ...(await exportJWK(publicKey)),
    alg: 'ES256',
    kid: 'fixture-key',
    use: 'sig',
  };
  const token = (claims: Record<string, unknown> = {}) =>
    new SignJWT({
      is_anonymous: false,
      role: 'authenticated',
      ...claims,
    })
      .setProtectedHeader({ alg: 'ES256', kid: 'fixture-key', typ: 'JWT' })
      .setAudience('authenticated')
      .setIssuer(issuer);
  const subjectToken = (claims: Record<string, unknown> = {}) =>
    token(claims).setSubject(subject);
  return {
    anonymousToken: await subjectToken({ is_anonymous: true })
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    expiredToken: await subjectToken()
      .setExpirationTime(1_700_000_000)
      .sign(privateKey),
    futureNotBeforeToken: await subjectToken()
      .setNotBefore(1_900_000_000)
      .setExpirationTime(2_000_000_000)
      .sign(privateKey),
    jwks: { keys: [publicJwk] },
    malformedSubjectToken: await token()
      .setSubject('not-a-uuid')
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    missingExpirationToken: await subjectToken().sign(privateKey),
    missingRoleToken: await subjectToken({ role: undefined })
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    missingSubjectToken: await token()
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    validToken: await subjectToken()
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    wrongAudienceToken: await subjectToken()
      .setAudience('other-audience')
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    wrongIssuerToken: await subjectToken()
      .setIssuer('https://other.supabase.co/auth/v1')
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    wrongRoleToken: await subjectToken({ role: 'anon' })
      .setExpirationTime(1_800_000_000)
      .sign(privateKey),
    wrongSignatureToken: await subjectToken()
      .setExpirationTime(1_800_000_000)
      .sign(wrongPrivateKey),
  };
}

function isRetryableAuthDependencyFailure(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.statusCode === 503 &&
    error.code === 'auth_dependency_unavailable' &&
    error.failureKind === 'retryable_transport'
  );
}

function isAuthenticationFailure(error: unknown): boolean {
  return error instanceof ApiError && error.statusCode === 401;
}

function isInvalidTokenFailure(error: unknown): boolean {
  return (
    isAuthenticationFailure(error) &&
    error instanceof ApiError &&
    error.code === 'invalid_token'
  );
}

function isInvalidSubjectFailure(error: unknown): boolean {
  return (
    isAuthenticationFailure(error) &&
    error instanceof ApiError &&
    error.code === 'invalid_subject'
  );
}

function legacyToken(payload: Record<string, unknown>): string {
  return rawLegacyToken({ role: 'authenticated', ...payload });
}

function rawLegacyToken(payload: Record<string, unknown>): string {
  return rawToken({ alg: 'HS256', typ: 'JWT' }, payload);
}

function rawToken(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
): string {
  return [encode(header), encode(payload), encode('synthetic-signature')].join(
    '.',
  );
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
