import {
  appleAuthorizationCode,
  appleClientSecret,
  createAppleTokenRevoker,
} from './apple_sign_in.ts';
import { assert, assertEquals } from './test_support.ts';

async function testConfig() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', pair.privateKey),
  );
  const body = btoa(String.fromCharCode(...der));
  return {
    publicKey: pair.publicKey,
    config: {
      teamId: 'TEAM',
      keyId: 'KEY',
      // As a dashboard stores it, with escaped line breaks.
      privateKey: `-----BEGIN PRIVATE KEY-----\\n${body}\\n-----END PRIVATE KEY-----`,
      clientId: 'com.example.app',
    },
  };
}

function decode(segment: string): Uint8Array<ArrayBuffer> {
  const text = segment.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(
    atob(text + '='.repeat((4 - (text.length % 4)) % 4)),
    (char) => char.charCodeAt(0),
  );
}

Deno.test('the client secret is signed for Apple and short-lived', async () => {
  const { publicKey, config } = await testConfig();
  const [header, claims, signature] =
    (await appleClientSecret(config, 1000)).split('.');
  const json = (part: string) =>
    JSON.parse(new TextDecoder().decode(decode(part)));
  assertEquals(json(header), { alg: 'ES256', kid: 'KEY', typ: 'JWT' });
  assertEquals(json(claims), {
    iss: 'TEAM',
    iat: 1000,
    exp: 1300,
    aud: 'https://appleid.apple.com',
    sub: 'com.example.app',
  });
  assert(
    await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      decode(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    ),
  );
});

Deno.test('the code is exchanged, then the refresh token is revoked', async () => {
  const { config } = await testConfig();
  const calls: { url: string; form: URLSearchParams }[] = [];
  const revoker = createAppleTokenRevoker(config, (url, init) => {
    calls.push({ url, form: new URLSearchParams(String(init.body)) });
    return Promise.resolve(
      new Response(
        url.endsWith('/token') ? '{"refresh_token":"refresh-1"}' : '',
        { status: 200 },
      ),
    );
  })!;
  assertEquals(await revoker.revoke('code-1234'), 'revoked');
  assertEquals(calls.map((c) => c.url), [
    'https://appleid.apple.com/auth/token',
    'https://appleid.apple.com/auth/revoke',
  ]);
  assertEquals(calls[0].form.get('code'), 'code-1234');
  assertEquals(calls[1].form.get('token'), 'refresh-1');
  assertEquals(calls[1].form.get('token_type_hint'), 'refresh_token');
});

Deno.test('a refusal, a network error or a bad key is "failed", never a throw', async () => {
  const { config } = await testConfig();
  const refused = createAppleTokenRevoker(config, () =>
    Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 })))!;
  assertEquals(await refused.revoke('code-1234'), 'failed');
  const offline = createAppleTokenRevoker(config, () =>
    Promise.reject(new Error('offline')))!;
  assertEquals(await offline.revoke('code-1234'), 'failed');
  const badKey = createAppleTokenRevoker(
    { ...config, privateKey: 'not a key' },
    () => Promise.reject(new Error('must not be called')),
  )!;
  assertEquals(await badKey.revoke('code-1234'), 'failed');
});

Deno.test('missing configuration and malformed codes', async () => {
  const { config } = await testConfig();
  assertEquals(createAppleTokenRevoker({ ...config, keyId: '' }), null);
  assertEquals(appleAuthorizationCode('c1234567.0.abc-_'), 'c1234567.0.abc-_');
  assertEquals(appleAuthorizationCode('bad code&x=1'), null);
  assertEquals(appleAuthorizationCode(7), null);
});
