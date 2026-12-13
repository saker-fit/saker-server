import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { DelegatingAuthVerifier } from '../src/delegation.js';
import { ApiError, authenticationRequired } from '../src/errors.js';
import { requireFirstParty } from '../src/permissions.js';
import {
  validatePlanRequest,
  planResultDecoder,
} from '../client/src/planner.js';

const issuer = 'https://saker.fit/mcp',
  audience = 'https://api.saker.fit/api/v1';
const subject = '11111111-2222-4333-8444-555555555555';
void test('website assertions require independent signature, fixed context, bounded lifetime and no primary credentials', async () => {
  const pair = await generateKeyPair('ES256'),
    wrong = await generateKeyPair('ES256');
  let primaryCalls = 0;
  const now = 1800000000;
  const verifier = new DelegatingAuthVerifier(
    {
      verifyBearerToken: () => {
        primaryCalls++;
        throw authenticationRequired();
      },
    },
    { issuer, audience, jwksUrl: new URL(issuer + '/jwks.json') },
    'https://primary.test/auth/v1',
    async () =>
      Response.json({
        keys: [
          { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256' },
        ],
      }),
    () => new Date(now * 1000),
  );
  const claims = {
    iss: issuer,
    aud: audience,
    sub: subject,
    iat: now,
    nbf: now,
    exp: now + 60,
    jti: 'synthetic_unique_assertion',
    client_id: 'saker_website',
    purpose: 'semantic_api',
  };
  const sign = (
    overrides: Record<string, unknown> = {},
    key = pair.privateKey,
    typ = 'saker-delegation+jwt',
  ) =>
    new SignJWT({ ...claims, ...overrides })
      .setProtectedHeader({ alg: 'ES256', kid: 'test', typ })
      .sign(key);
  const principal = await verifier.verifyBearerToken(await sign());
  assert.equal(principal.accessToken, '');
  assert.equal(principal.subject, subject);
  assert.equal(principal.delegation?.issuer, issuer);
  assert.throws(() => requireFirstParty(principal), ApiError);
  for (const changes of [
    { aud: 'authenticated' },
    { aud: [audience, 'authenticated'] },
    { client_id: 'other' },
    { client_id: undefined },
    { purpose: undefined },
    { exp: now + 61 },
    { iat: now + 1 },
    { iat: undefined },
    { nbf: now + 1 },
    { exp: now },
    { sub: 'not-a-connection' },
    { jti: 'short' },
    { role: 'authenticated' },
    { saker_user_id: subject },
    { saker_scopes: ['planner:write'] },
    { user_metadata: { role: 'admin' } },
    { approved_preview_id: 'bad' },
    { approved_preview_id: '-'.repeat(36) },
  ])
    await assert.rejects(
      verifier.verifyBearerToken(await sign(changes)),
      (e: unknown) => e instanceof ApiError && e.statusCode === 401,
    );
  await assert.rejects(
    verifier.verifyBearerToken(await sign({}, wrong.privateKey)),
  );
  await assert.rejects(
    verifier.verifyBearerToken(await sign({}, pair.privateKey, 'JWT')),
  );
  assert.equal(primaryCalls, 0, 'Invalid assertions fell back to primary auth');
  await assert.rejects(
    verifier.verifyBearerToken(await sign({ iss: 'https://unknown.test' })),
  );
  assert.equal(primaryCalls, 0);
  await assert.rejects(
    verifier.verifyBearerToken(
      await sign({ iss: 'https://primary.test/auth/v1' }),
    ),
  );
  assert.equal(primaryCalls, 1);
});
void test('plan intent rejects owner fields, unknown patches and invalid civil dates', () => {
  const action = {
    action: 'move',
    id: subject,
    expected_version: 2,
    scheduled_date: '2026-11-01',
  };
  const valid = { request_id: subject, actions: [action] };
  validatePlanRequest('preview', valid);
  for (const invalid of [
    { ...valid, user_id: subject },
    { ...valid, actions: [{ ...action, owner: subject }] },
    { ...valid, actions: [{ ...action, scheduled_date: '2026-02-30' }] },
    { ...valid, actions: [{ ...action, expected_version: 0 }] },
    { ...valid, actions: [action, action] },
    { ...valid, actions: [] },
    {
      ...valid,
      actions: [
        {
          action: 'update',
          id: subject,
          expected_version: 1,
          workout: { is_completed: true },
        },
      ],
    },
  ])
    assert.throws(() => validatePlanRequest('preview', invalid));
  assert.throws(() =>
    validatePlanRequest('apply', { preview_id: subject, actions: [action] }),
  );
  assert.deepEqual(
    planResultDecoder({
      status: 'applied',
      preview_id: subject,
      duplicate: true,
      effects: [{ id: subject, version: 3, deleted: false, user_id: subject }],
      user_id: subject,
    }),
    {
      status: 'applied',
      preview_id: subject,
      duplicate: true,
      effects: [{ id: subject, version: 3, deleted: false }],
    },
  );
});

void test('website signing-key outages remain retryable and never fall back to primary auth', async () => {
  const pair = await generateKeyPair('ES256');
  const token = await new SignJWT({
    client_id: 'saker_website',
    purpose: 'semantic_api',
  })
    .setProtectedHeader({
      alg: 'ES256',
      kid: 'test',
      typ: 'saker-delegation+jwt',
    })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setNotBefore('0s')
    .setExpirationTime('60s')
    .setJti('synthetic_unique_assertion')
    .sign(pair.privateKey);
  for (const fetch of [
    () => Promise.reject(new TypeError('synthetic network failure')),
    () => Promise.reject(new DOMException('synthetic timeout', 'TimeoutError')),
    () => Promise.resolve(new Response('', { status: 503 })),
    () => Promise.resolve(Response.json({ not_keys: [] })),
  ]) {
    const verifier = new DelegatingAuthVerifier(
      {
        verifyBearerToken: () => {
          throw new Error('Primary fallback');
        },
      },
      { issuer, audience, jwksUrl: new URL(issuer + '/jwks.json') },
      'https://primary.test/auth/v1',
      fetch,
    );
    await assert.rejects(
      verifier.verifyBearerToken(token),
      (e: unknown) =>
        e instanceof ApiError &&
        e.statusCode === 503 &&
        e.failureKind === 'retryable_transport',
    );
  }
});

void test('with single-use enabled a delegation token id is accepted once', async () => {
  const pair = await generateKeyPair('ES256');
  const now = 1800000000;
  const keys = async () =>
    Response.json({
      keys: [
        { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'ES256' },
      ],
    });
  const primary = {
    verifyBearerToken: () => {
      throw authenticationRequired();
    },
  };
  const sign = (jti: string) =>
    new SignJWT({
      iss: issuer,
      aud: audience,
      sub: subject,
      iat: now,
      nbf: now,
      exp: now + 55,
      jti,
      client_id: 'saker_website',
      purpose: 'semantic_api',
    })
      .setProtectedHeader({
        alg: 'ES256',
        kid: 'test',
        typ: 'saker-delegation+jwt',
      })
      .sign(pair.privateKey);
  const single = new DelegatingAuthVerifier(
    primary,
    {
      issuer,
      audience,
      jwksUrl: new URL(issuer + '/jwks.json'),
      singleUseJti: true,
    },
    'https://primary.test/auth/v1',
    keys,
    () => new Date(now * 1000),
  );
  const token = await sign('replay_test_assertion_1');
  assert.equal((await single.verifyBearerToken(token)).subject, subject);
  await assert.rejects(
    single.verifyBearerToken(token),
    (e: unknown) => e instanceof ApiError && e.statusCode === 401,
  );
  assert.equal(
    (await single.verifyBearerToken(await sign('replay_test_assertion_2')))
      .subject,
    subject,
  );
  // Default (off): the website's current reuse within one MCP request keeps working.
  const reusable = new DelegatingAuthVerifier(
    primary,
    { issuer, audience, jwksUrl: new URL(issuer + '/jwks.json') },
    'https://primary.test/auth/v1',
    keys,
    () => new Date(now * 1000),
  );
  await reusable.verifyBearerToken(token);
  await reusable.verifyBearerToken(token);
});
