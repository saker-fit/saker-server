import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { test } from 'node:test';

import {
  FederationSignatureError,
  FEDERATION_MAX_BODY_BYTES,
  signFederationRequest,
  verifyFederationRequest,
  type FederationHttpRequest,
} from '../src/federation-http-signatures.js';

const pair = generateKeyPairSync('ed25519');
const otherPair = generateKeyPairSync('ed25519');
const actorId = 'https://sender.example/federation/actors/alice';
const keyId = `${actorId}#key-1`;
const now = 1_800_000_000;
const admitted = {
  expectedActorId: actorId,
  actorId,
  keyOwner: actorId,
  keyId,
  publicKey: pair.publicKey,
};
const signing = {
  keyId,
  privateKey: pair.privateKey,
  created: now,
  expires: now + 300,
  nonce: 'fresh-transport-nonce-0001',
};
function unsigned(): FederationHttpRequest {
  return {
    method: 'POST',
    targetUri: 'https://receiver.example/inbox?x=1',
    authority: 'receiver.example',
    headers: [
      ['Content-Type', 'application/activity+json'],
      ['Host', 'receiver.example'],
    ],
    rawBody: Buffer.from(
      '{"actor":"https://sender.example/federation/actors/alice"}',
    ),
  };
}
function signed(request = unsigned()): FederationHttpRequest {
  return {
    ...request,
    headers: [
      ...request.headers,
      ...signFederationRequest(request, signing, now),
    ],
  };
}
function replace(
  request: FederationHttpRequest,
  name: string,
  change: (value: string) => string,
): FederationHttpRequest {
  return {
    ...request,
    headers: request.headers.map(
      ([key, value]) =>
        [key, key.toLowerCase() === name ? change(value) : value] as const,
    ),
  };
}
function fails(request: FederationHttpRequest): void {
  assert.throws(
    () => verifyFederationRequest(request, admitted, now),
    FederationSignatureError,
  );
}

void test('round trip produces frozen typed actor/key/nonce/hash receipt, with no replay-store claim', () => {
  const request = signed();
  const receipt = verifyFederationRequest(request, admitted, now);
  assert.equal(receipt.actorId, actorId);
  assert.equal(receipt.keyId, keyId);
  assert.equal(receipt.keyOwner, actorId);
  assert.equal(receipt.nonce, signing.nonce);
  assert.equal(
    receipt.bodySha256,
    createHash('sha256').update(request.rawBody).digest('base64'),
  );
  assert.equal(receipt.created, now);
  assert.equal(receipt.expires, now + 300);
  assert.equal(receipt.targetUri, request.targetUri);
  assert.equal(receipt.method, 'POST');
  assert.equal(receipt.authority, request.authority);
  assert.ok(Object.isFrozen(receipt));
  assert.deepEqual(verifyFederationRequest(request, admitted, now), receipt);
});

void test('independent RFC 9421 base and RFC 9530 digest, including reordered parameters', () => {
  const request = unsigned();
  // Construct the wire format and signature independently of the implementation.
  const digest = createHash('sha256').update(request.rawBody).digest('base64');
  const input =
    '("@method" "@target-uri" "@authority" "content-type" "content-digest")' +
    `;nonce="external-independent-nonce";alg="ed25519";expires=${String(now + 20)};keyid="${keyId}";created=${String(now)}`;
  const base = `"@method": POST\n"@target-uri": https://receiver.example/inbox?x=1\n"@authority": receiver.example\n"content-type": application/activity+json\n"content-digest": sha-256=:${digest}:\n"@signature-params": ${input}`;
  const signature = sign(null, Buffer.from(base), pair.privateKey).toString(
    'base64',
  );
  assert.equal(
    verifyFederationRequest(
      {
        ...request,
        headers: [
          ...request.headers,
          ['Content-Digest', `sha-256=:${digest}:`],
          ['Signature-Input', `sig1=${input}`],
          ['Signature', `sig1=:${signature}:`],
        ],
      },
      admitted,
      now,
    ).nonce,
    'external-independent-nonce',
  );
});

void test('outbound signature verifies against independently constructed base', () => {
  const request = unsigned();
  const fields = Object.fromEntries(
    signFederationRequest(request, signing, now),
  );
  const signatureField = fields.signature;
  const inputField = fields['signature-input'];
  const digestField = fields['content-digest'];
  assert.ok(signatureField && inputField && digestField);
  const base = `"@method": POST\n"@target-uri": ${request.targetUri}\n"@authority": ${request.authority}\n"content-type": application/activity+json\n"content-digest": ${digestField}\n"@signature-params": ${inputField.slice(5)}`;
  assert.ok(
    verify(
      null,
      Buffer.from(base),
      pair.publicKey,
      Buffer.from(signatureField.slice(6, -1), 'base64'),
    ),
  );
});

for (const [name, change] of [
  ['body byte', (r) => ({ ...r, rawBody: Buffer.from('different bytes') })],
  [
    'JSON whitespace',
    (r) => ({
      ...r,
      rawBody: Buffer.concat([Buffer.from(r.rawBody), Buffer.from('\n')]),
    }),
  ],
  ['method', (r) => ({ ...r, method: 'PUT' })],
  [
    'target query',
    (r) => ({ ...r, targetUri: 'https://receiver.example/inbox?x=2' }),
  ],
  [
    'target path',
    (r) => ({ ...r, targetUri: 'https://receiver.example/other?x=1' }),
  ],
  ['authority', (r) => ({ ...r, authority: 'evil.example' })],
  [
    'target plus authority',
    (r) => ({
      ...r,
      targetUri: 'https://evil.example/inbox?x=1',
      authority: 'evil.example',
      headers: r.headers.filter(([key]) => key !== 'Host'),
    }),
  ],
  ['content type', (r) => replace(r, 'content-type', () => 'application/json')],
  [
    'digest',
    (r) => replace(r, 'content-digest', (v) => v.replace('sha-256', 'sha-512')),
  ],
  [
    'signature bytes',
    (r) =>
      replace(r, 'signature', (v) =>
        v.replace(/=:[A-Za-z0-9+/]/, (prefix) =>
          prefix === '=:A' ? '=:B' : '=:A',
        ),
      ),
  ],
  [
    'created',
    (r) =>
      replace(r, 'signature-input', (v) =>
        v.replace(`created=${String(now)}`, `created=${String(now - 1)}`),
      ),
  ],
  [
    'nonce',
    (r) => replace(r, 'signature-input', (v) => v.replace('0001', '0002')),
  ],
] satisfies readonly (readonly [
  string,
  (r: FederationHttpRequest) => FederationHttpRequest,
])[]) {
  void test(`rejects changed ${name}`, () => fails(change(signed())));
}

for (const name of [
  'signature',
  'signature-input',
  'content-digest',
  'content-type',
  'host',
]) {
  void test(`rejects duplicate or missing ${name} field occurrences`, () => {
    const request = signed();
    const existing = request.headers.find(
      ([key]) => key.toLowerCase() === name,
    );
    assert.ok(existing);
    fails({
      ...request,
      headers: [...request.headers, [name.toUpperCase(), existing[1]]],
    });
    if (name !== 'host')
      fails({
        ...request,
        headers: request.headers.filter(([key]) => key.toLowerCase() !== name),
      });
  });
}

for (const [name, change] of [
  ['duplicate parameter', (v) => `${v};created=${String(now)}`],
  ['unknown parameter', (v) => `${v};tag="activitypub"`],
  ['duplicate dictionary member', (v) => `${v}, ${v}`],
  ['unsupported algorithm', (v) => v.replace('ed25519', 'hmac-sha256')],
  ['missing nonce', (v) => v.replace(/;nonce="[^"]+"/, '')],
  ['short nonce', (v) => v.replace(/;nonce="[^"]+"/, ';nonce="short"')],
  [
    'long nonce',
    (v) => v.replace(/;nonce="[^"]+"/, `;nonce="${'a'.repeat(129)}"`),
  ],
  ['escaped parameter', (v) => v.replace('0001', '\\"0001')],
  ['unquoted keyid', (v) => v.replace(`keyid="${keyId}"`, 'keyid=123')],
  [
    'quoted timestamp',
    (v) => v.replace(`created=${String(now)}`, `created="${String(now)}"`),
  ],
  [
    'negative timestamp',
    (v) => v.replace(`created=${String(now)}`, 'created=-1'),
  ],
  [
    'leading zero timestamp',
    (v) => v.replace(`created=${String(now)}`, `created=0${String(now)}`),
  ],
  [
    'fractional timestamp',
    (v) => v.replace(`created=${String(now)}`, `created=${String(now)}.5`),
  ],
  ['unsupported component', (v) => v.replace('"@method"', '"@path"')],
  ['duplicate component', (v) => v.replace('"@authority"', '"@method"')],
  [
    'component parameter',
    (v) => v.replace('"content-digest"', '"content-digest";sf'),
  ],
  ['alternate label', (v) => v.replace('sig1=', 'sig2=')],
] satisfies readonly (readonly [string, (value: string) => string])[]) {
  void test(`rejects ${name}`, () =>
    fails(replace(signed(), 'signature-input', change)));
}

void test('rejects malformed, coalesced, parameterized and noncanonical digest/signature values', () => {
  for (const value of [
    'sha-256=:AA==:',
    'sha-256=:AA==:;x=1',
    'sha-256=:AA==:, sha-256=:AA==:',
    'SHA-256=:AA==:',
  ]) {
    fails(replace(signed(), 'content-digest', () => value));
  }
  for (const value of [
    'sig1=:AA==:',
    'sig1=:bad:',
    'sig2=:AA==:',
    'sig1=:AA==:;x=1',
    'sig1=:AA==:, sig1=:AA==:',
  ]) {
    fails(replace(signed(), 'signature', () => value));
  }
  fails(replace(signed(), 'signature-input', (v) => `${v}\r\nInjected: value`));
  fails(replace(signed(), 'content-type', (v) => ` ${v}`));
  fails(replace(signed(), 'signature-input', () => 'x'.repeat(4097)));
});

void test('requires exact supplied actor, owner, key identifier and actual Ed25519 key', () => {
  const request = signed();
  for (const binding of [
    {
      ...admitted,
      expectedActorId: 'https://sender.example/federation/actors/bob',
    },
    { ...admitted, keyOwner: 'https://sender.example/federation/actors/bob' },
    { ...admitted, actorId: 'https://sender.example/federation/actors/bob' },
    { ...admitted, keyId: `${actorId}#other-key` },
    { ...admitted, publicKey: otherPair.publicKey },
    { ...admitted, publicKey: pair.privateKey },
    {
      ...admitted,
      publicKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        .publicKey,
    },
  ])
    assert.throws(
      () => verifyFederationRequest(request, binding, now),
      FederationSignatureError,
    );
});

void test('enforces five-minute lifetime and one-minute skew at exact boundaries', () => {
  const request = signed();
  verifyFederationRequest(request, admitted, now - 60);
  verifyFederationRequest(request, admitted, now + 360);
  for (const clock of [now - 61, now + 361, NaN, Infinity, now + 0.1, -1]) {
    assert.throws(
      () => verifyFederationRequest(request, admitted, clock),
      FederationSignatureError,
    );
  }
  for (const times of [
    { created: now, expires: now + 301 },
    { created: now, expires: now },
    { created: now + 1, expires: now },
    { created: now + 61, expires: now + 70 },
    { created: now - 500, expires: now - 61 },
    { created: NaN, expires: now + 2 },
  ])
    assert.throws(
      () => signFederationRequest(unsigned(), { ...signing, ...times }, now),
      FederationSignatureError,
    );
  // Verification checks limits itself, before cryptographic verification.
  fails(
    replace(request, 'signature-input', (v) =>
      v.replace(`expires=${String(now + 300)}`, `expires=${String(now + 301)}`),
    ),
  );
});

void test('bounds exact raw bytes including empty and maximum-sized bodies', () => {
  for (const length of [0, FEDERATION_MAX_BODY_BYTES]) {
    verifyFederationRequest(
      signed({ ...unsigned(), rawBody: Buffer.alloc(length, 255) }),
      admitted,
      now,
    );
  }
  const oversized = {
    ...unsigned(),
    rawBody: Buffer.alloc(FEDERATION_MAX_BODY_BYTES + 1),
  };
  assert.throws(
    () => signFederationRequest(oversized, signing, now),
    FederationSignatureError,
  );
  fails({ ...signed(), rawBody: oversized.rawBody });
});

void test('rejects compressed bodies, unsafe target reconstruction and noncanonical URL forms', () => {
  for (const targetUri of [
    'http://receiver.example/inbox',
    'https://user:pass@receiver.example/inbox',
    'https://receiver.example/inbox#fragment',
    'https://RECEIVER.example/inbox',
    'https://receiver.example:443/inbox',
    'https://receiver.example/a/../inbox',
    'https://receiver.example/inbox\n',
    'https://receiver.example\\inbox',
  ]) {
    assert.throws(
      () => signFederationRequest({ ...unsigned(), targetUri }, signing, now),
      FederationSignatureError,
    );
  }
  for (const method of ['post', 'POST\r\nX: y', '']) {
    assert.throws(
      () => signFederationRequest({ ...unsigned(), method }, signing, now),
      FederationSignatureError,
    );
  }
  fails({
    ...signed(),
    headers: [...signed().headers, ['Content-Encoding', 'gzip']],
  });
});

void test('signing rejects already signed input, non-Ed25519 private keys and invalid strings', () => {
  assert.throws(
    () => signFederationRequest(signed(), signing, now),
    FederationSignatureError,
  );
  for (const params of [
    { ...signing, nonce: 'with-a-quote-"-invalid' },
    { ...signing, nonce: 'with-a-backslash-\\-invalid' },
    { ...signing, nonce: 'with-unicode-☃-invalid' },
    { ...signing, keyId: 'http://sender.example/key' },
    { ...signing, privateKey: pair.publicKey },
  ])
    assert.throws(
      () => signFederationRequest(unsigned(), params, now),
      FederationSignatureError,
    );
});

void test('rejects timestamps outside Structured Fields integer range', () => {
  assert.throws(
    () =>
      signFederationRequest(
        unsigned(),
        {
          ...signing,
          created: 1_000_000_000_000_000,
          expires: 1_000_000_000_000_001,
        },
        1_000_000_000_000_000,
      ),
    FederationSignatureError,
  );
});

void test('matches RFC 9530 Appendix B digest examples including the final LF', () => {
  for (const [body, expected] of [
    [
      '{"hello": "world"}\n',
      'sha-256=:RK/0qy18MlBSVnWgjwz6lZEWjP/lF5HF9bvEF8FabDg=:',
    ],
    ['', 'sha-256=:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=:'],
  ]) {
    assert.ok(body !== undefined && expected !== undefined);
    const fields = signFederationRequest(
      { ...unsigned(), rawBody: Buffer.from(body) },
      signing,
      now,
    );
    assert.equal(
      fields.find(([name]) => name === 'content-digest')?.[1],
      expected,
    );
  }
});
