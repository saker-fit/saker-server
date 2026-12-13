import { assertEquals } from 'jsr:@std/assert@1';
import { ApnsSender } from './apns.ts';
import { base64UrlDecode, base64UrlEncode, buf, concatBytes, fromUtf8, utf8 } from './encoding.ts';
import { FcmSender, fcmServiceAccountFrom } from './fcm.ts';
import type { PushContent } from './types.ts';

const NOW = new Date('2026-12-12T12:00:00Z');
const CONTENT: PushContent = {
  title: 'Saker',
  body: 'Alex commented on your post',
  data: { saker_push: '1', saker_type: 'comment', saker_ref: 'p1' },
  collapseKey: 'n1',
  ttlSeconds: 3600,
};

async function pkcs8Pem(algorithm: EcKeyGenParams | RsaHashedKeyGenParams): Promise<{ pem: string; publicKey: CryptoKey }> {
  const usages: KeyUsage[] = ['sign', 'verify'];
  const pair = await crypto.subtle.generateKey(algorithm, true, usages) as CryptoKeyPair;
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  return { pem: `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey };
}

function jwtParts(jwt: string) {
  const [h, c, s] = jwt.split('.');
  return {
    header: JSON.parse(fromUtf8(base64UrlDecode(h))),
    claims: JSON.parse(fromUtf8(base64UrlDecode(c))),
    input: utf8(`${h}.${c}`),
    signature: base64UrlDecode(s),
  };
}

Deno.test('APNs: ES256 provider token, headers, payload and outcomes', async () => {
  const key = await pkcs8Pem({ name: 'ECDSA', namedCurve: 'P-256' });
  const calls: { url: string; init: RequestInit }[] = [];
  let reply = () => new Response('', { status: 200 });
  const apns = new ApnsSender(
    { keyP8: key.pem, keyId: 'KEY1234567', teamId: 'TEAM123456', bundleId: 'com.sakerpro.sakerPro' },
    async (input, init) => { calls.push({ url: String(input), init: init! }); return reply(); },
    () => NOW,
  );
  const token = 'ab'.repeat(32);
  assertEquals((await apns.send(token, 'production', CONTENT)).outcome, 'sent');
  assertEquals(calls[0].url, `https://api.push.apple.com/3/device/${token}`);
  const headers = calls[0].init.headers as Record<string, string>;
  assertEquals(headers['apns-topic'], 'com.sakerpro.sakerPro');
  assertEquals(headers['apns-push-type'], 'alert');
  assertEquals(headers['apns-collapse-id'], 'n1');
  const jwt = jwtParts(headers.authorization.replace('bearer ', ''));
  assertEquals(jwt.header, { alg: 'ES256', kid: 'KEY1234567' });
  assertEquals(jwt.claims, { iss: 'TEAM123456', iat: Math.floor(NOW.getTime() / 1000) });
  assertEquals(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key.publicKey, buf(jwt.signature), buf(jwt.input)), true);
  const body = JSON.parse(String(calls[0].init.body));
  assertEquals(body.aps.alert, { title: 'Saker', body: 'Alex commented on your post' });
  assertEquals(body.saker.saker_type, 'comment');

  await apns.send(token, 'sandbox', CONTENT);
  assertEquals(calls[1].url.startsWith('https://api.sandbox.push.apple.com/3/device/'), true);
  // The provider token is reused, not re-signed for every message.
  assertEquals((calls[1].init.headers as Record<string, string>).authorization, headers.authorization);

  const cases: [number, string, string][] = [
    [410, '{"reason":"Unregistered"}', 'gone'],
    [400, '{"reason":"BadDeviceToken"}', 'gone'],
    [400, '{"reason":"DeviceTokenNotForTopic"}', 'gone'],
    [400, '{"reason":"PayloadTooLarge"}', 'failed'],
    [403, '{"reason":"ExpiredProviderToken"}', 'retry'],
    [429, '{"reason":"TooManyRequests"}', 'retry'],
    [503, '', 'retry'],
  ];
  for (const [status, text, outcome] of cases) {
    reply = () => new Response(text, { status, headers: { 'retry-after': '120' } });
    const result = await apns.send(token, 'production', CONTENT);
    assertEquals(result.outcome, outcome, `${status} ${text}`);
  }
  reply = () => { throw new TypeError('connection reset'); };
  assertEquals((await apns.send(token, 'production', CONTENT)).outcome, 'retry');
  assertEquals((await apns.send('not-a-token', 'production', CONTENT)).outcome, 'gone');
});

Deno.test('FCM: service account assertion, cached access token, message and outcomes', async () => {
  const key = await pkcs8Pem({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' });
  const account = fcmServiceAccountFrom(JSON.stringify({
    type: 'service_account', project_id: 'saker-push', client_email: 'push@saker-push.iam.gserviceaccount.com',
    private_key: key.pem, token_uri: 'https://evil.example/token',
  }))!;
  assertEquals(account.tokenUri, 'https://oauth2.googleapis.com/token');
  assertEquals(fcmServiceAccountFrom(''), null);
  assertEquals(fcmServiceAccountFrom('{"project_id":"x"}'), null);

  const calls: { url: string; init: RequestInit }[] = [];
  let send = () => new Response('{"name":"projects/saker-push/messages/1"}', { status: 200 });
  const fcm = new FcmSender(account, async (input, init) => {
    calls.push({ url: String(input), init: init! });
    if (String(input).startsWith('https://oauth2.googleapis.com/')) {
      return new Response(JSON.stringify({ access_token: 'ya29.test', expires_in: 3599 }), { status: 200 });
    }
    return send();
  }, () => NOW);

  assertEquals((await fcm.send('fcm-token-1', CONTENT)).outcome, 'sent');
  assertEquals((await fcm.send('fcm-token-2', CONTENT)).outcome, 'sent');
  assertEquals(calls.filter((c) => c.url.includes('oauth2')).length, 1);
  const form = new URLSearchParams(String(calls[0].init.body));
  assertEquals(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const assertion = jwtParts(form.get('assertion')!);
  assertEquals(assertion.header.alg, 'RS256');
  assertEquals(assertion.claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assertEquals(assertion.claims.aud, 'https://oauth2.googleapis.com/token');
  assertEquals(await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key.publicKey, buf(assertion.signature), buf(assertion.input)), true);
  const message = JSON.parse(String(calls[1].init.body)).message;
  assertEquals(calls[1].url, 'https://fcm.googleapis.com/v1/projects/saker-push/messages:send');
  assertEquals((calls[1].init.headers as Record<string, string>).authorization, 'Bearer ya29.test');
  assertEquals(message.token, 'fcm-token-1');
  assertEquals(message.notification.title, 'Saker');
  assertEquals(message.android.notification.channel_id, 'saker_social');
  assertEquals(message.data.saker_ref, 'p1');

  const cases: [number, unknown, string][] = [
    [404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, 'gone'],
    [403, { error: { status: 'PERMISSION_DENIED', details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } }, 'gone'],
    [400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token', details: [{ errorCode: 'INVALID_ARGUMENT' }] } }, 'gone'],
    [400, { error: { status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload', details: [{ errorCode: 'INVALID_ARGUMENT' }] } }, 'failed'],
    [429, { error: { status: 'RESOURCE_EXHAUSTED', details: [{ errorCode: 'QUOTA_EXCEEDED' }] } }, 'retry'],
    [503, { error: { status: 'UNAVAILABLE', details: [{ errorCode: 'UNAVAILABLE' }] } }, 'retry'],
    [401, { error: { status: 'UNAUTHENTICATED' } }, 'retry'],
  ];
  for (const [status, json, outcome] of cases) {
    send = () => new Response(JSON.stringify(json), { status });
    assertEquals((await fcm.send('fcm-token-1', CONTENT)).outcome, outcome, `${status}`);
  }
});
