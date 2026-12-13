import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  createFederationPublicFetch,
  FederationPublicFetchError,
  isPublicFederationAddress,
  maximumFederationFetchBytes,
  permittedSyntheticOrigins,
  type FederationFetchConnection,
  type FederationFetchResponse,
  type FederationPublicFetchRefusal,
} from '../src/federation-public-fetch.js';

const activity = 'application/activity+json';
const accept = [activity, 'application/ld+json'];
const publicAddress = '203.0.113.9'.replace('203.0.113', '93.184.216'); // 93.184.216.9
const json = (value: unknown, type = activity): FederationFetchResponse => ({
  status: 200,
  headers: { 'content-type': `${type}; charset=utf-8` },
  body: Buffer.from(JSON.stringify(value)),
});
const redirect = (location: string, status = 302): FederationFetchResponse => ({
  status,
  headers: { location },
  body: Buffer.alloc(0),
});

function fetcher(
  responses: Record<
    string,
    FederationFetchResponse | (() => Promise<FederationFetchResponse>)
  >,
  lookup: Record<string, readonly string[]> = {},
  options: Parameters<typeof createFederationPublicFetch>[0] = {},
) {
  const connections: FederationFetchConnection[] = [];
  const resolved: string[] = [];
  const instance = createFederationPublicFetch({
    lookup: (hostname) => {
      resolved.push(hostname);
      const addresses = lookup[hostname];
      if (addresses === undefined)
        return Promise.reject(new Error('ENOTFOUND'));
      return Promise.resolve(addresses);
    },
    connect: (connection) => {
      connections.push(connection);
      const response = responses[connection.url.href];
      if (response === undefined)
        return Promise.reject(new Error('unexpected target'));
      return typeof response === 'function'
        ? response()
        : Promise.resolve(response);
    },
    ...options,
  });
  return { instance, connections, resolved };
}

async function refused(
  promise: Promise<unknown>,
  code: FederationPublicFetchRefusal,
): Promise<void> {
  await assert.rejects(
    promise,
    (error: unknown) =>
      error instanceof FederationPublicFetchError && error.code === code,
    `expected refusal ${code}`,
  );
}

void test('a public HTTPS target is resolved first and fetched at its resolved address with the hostname preserved', async () => {
  const { instance, connections, resolved } = fetcher(
    { 'https://alice.example.org/federation/actors/x': json({ id: 'x' }) },
    { 'alice.example.org': [publicAddress, '2606:4700::6810:1'] },
  );
  const result = await instance.get(
    'https://alice.example.org/federation/actors/x',
    accept,
  );
  assert.deepEqual(resolved, ['alice.example.org']);
  assert.equal(connections.length, 1);
  const first = connections[0];
  assert(first !== undefined);
  assert.equal(first.address, publicAddress);
  assert.equal(first.family, 4);
  assert.equal(first.headers.host, 'alice.example.org');
  assert.equal(first.headers.accept, accept.join(', '));
  assert.equal(first.headers['accept-encoding'], 'identity');
  assert.equal(first.maximumBytes, maximumFederationFetchBytes);
  assert.equal(result.url, 'https://alice.example.org/federation/actors/x');
  assert.deepEqual(result.addresses, [publicAddress]);
  assert.equal(result.mediaType, activity);
  assert.equal((JSON.parse(result.body.toString()) as { id: string }).id, 'x');
  assert.match(result.sha256, /^[0-9a-f]{64}$/);
});

void test('address classification refuses every non-public range and accepts global unicast', () => {
  const refusedAddresses = [
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.1.2.3',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.1',
    '198.51.100.7',
    '203.0.113.7',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
    '::10.0.0.1',
    '64:ff9b::a00:1',
    '64:ff9b::7f00:1',
    '64:ff9b:1::1',
    '2002:a00:1::1',
    '2002:7f00:1::1',
    '2001::1',
    '2001:db8::1',
    'fc00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '::ffff:0:0',
    'not-an-address',
    '1.2.3',
    '1.2.3.4.5',
    '01.2.3.4',
  ];
  for (const address of refusedAddresses)
    assert.equal(isPublicFederationAddress(address), false, address);
  for (const address of [
    '93.184.216.34',
    '8.8.8.8',
    '1.1.1.1',
    '2606:4700::6810:1',
    '2a00:1450:4001:80f::200e',
    '::ffff:8.8.8.8',
    '64:ff9b::808:808',
    '2002:808:808::1',
  ])
    assert.equal(isPublicFederationAddress(address), true, address);
});

void test('every refused address class blocks the fetch before any connection', async () => {
  const cases: [string, string][] = [
    ['private 10/8', '10.1.2.3'],
    ['private 172.16/12', '172.20.0.1'],
    ['private 192.168/16', '192.168.0.10'],
    ['loopback', '127.0.0.1'],
    ['loopback v6', '::1'],
    ['link-local', '169.254.1.1'],
    ['cloud metadata', '169.254.169.254'],
    ['metadata v6', 'fd00:ec2::254'],
    ['cgnat', '100.64.1.1'],
    ['unspecified', '0.0.0.0'],
    ['multicast', '224.0.0.251'],
    ['broadcast', '255.255.255.255'],
    ['v4-mapped loopback', '::ffff:127.0.0.1'],
    ['nat64 private', '64:ff9b::a00:1'],
    ['6to4 private', '2002:c0a8:1::1'],
    ['unique local', 'fd12::1'],
    ['link-local v6', 'fe80::1'],
    ['documentation', '2001:db8::1'],
  ];
  for (const [label, address] of cases) {
    const { instance, connections } = fetcher(
      { 'https://peer.example.org/federation/actors/x': json({}) },
      { 'peer.example.org': [address] },
    );
    await refused(
      instance.get('https://peer.example.org/federation/actors/x', accept),
      'address_refused',
    );
    assert.equal(connections.length, 0, label);
  }
  // One bad record among public ones refuses the whole name (rebinding/pinning).
  const mixed = fetcher(
    { 'https://peer.example.org/federation/actors/x': json({}) },
    { 'peer.example.org': [publicAddress, '10.0.0.5'] },
  );
  await refused(
    mixed.instance.get('https://peer.example.org/federation/actors/x', accept),
    'address_refused',
  );
  assert.equal(mixed.connections.length, 0);
  const empty = fetcher({}, { 'peer.example.org': [] });
  await refused(
    empty.instance.get('https://peer.example.org/federation/actors/x', accept),
    'resolution_failed',
  );
  const unknown = fetcher({}, {});
  await refused(
    unknown.instance.get(
      'https://peer.example.org/federation/actors/x',
      accept,
    ),
    'resolution_failed',
  );
});

void test('URL classes: scheme, port, credentials, fragment, non-canonical form, IP literals and local names are refused', async () => {
  const { instance, connections, resolved } = fetcher(
    {},
    { 'peer.example.org': [publicAddress] },
  );
  const expectations: [string, FederationPublicFetchRefusal][] = [
    ['http://peer.example.org/federation/actors/x', 'scheme_refused'],
    ['ftp://peer.example.org/x', 'scheme_refused'],
    ['https://peer.example.org:8443/federation/actors/x', 'port_refused'],
    [
      'https://user:pw@peer.example.org/federation/actors/x',
      'credentials_refused',
    ],
    [
      'https://user@peer.example.org/federation/actors/x',
      'credentials_refused',
    ],
    ['https://peer.example.org/federation/actors/x#frag', 'url_invalid'],
    ['https://Peer.Example.org/federation/actors/x', 'url_invalid'],
    ['https://peer.example.org/federation/actors/x y', 'url_invalid'],
    ['https://peer.example.org:443/federation/actors/x', 'url_invalid'],
    ['https://93.184.216.34/federation/actors/x', 'hostname_refused'],
    ['https://127.0.0.1/federation/actors/x', 'hostname_refused'],
    ['https://[2606:4700::6810:1]/federation/actors/x', 'hostname_refused'],
    ['https://[::1]/federation/actors/x', 'hostname_refused'],
    ['https://localhost/federation/actors/x', 'hostname_refused'],
    ['https://api.localhost/federation/actors/x', 'hostname_refused'],
    [
      'https://metadata.google.internal/computeMetadata/v1/',
      'hostname_refused',
    ],
    ['https://printer.local/federation/actors/x', 'hostname_refused'],
    ['https://peer.example.org./federation/actors/x', 'hostname_refused'],
    ['https://single/federation/actors/x', 'hostname_refused'],
    ['https://-bad.example.org/federation/actors/x', 'hostname_refused'],
    ['https://peer.example/federation/actors/x', 'hostname_refused'],
    ['not a url', 'url_invalid'],
  ];
  for (const [url, code] of expectations)
    await refused(instance.get(url, accept), code);

  assert.equal(connections.length, 0);
  assert.deepEqual(resolved, []);
});

void test('redirects are re-checked: private, scheme-downgraded, fixture-bound, headerless and excessive redirects are refused', async () => {
  const lookup = {
    'peer.example.org': [publicAddress],
    'other.example.org': ['93.184.216.40'],
    'evil.example.org': ['10.0.0.1'],
    'third.example.org': ['93.184.216.41'],
  };
  const ok = fetcher(
    {
      'https://peer.example.org/a': redirect(
        'https://other.example.org/b',
        301,
      ),
      'https://other.example.org/b': json({ id: 'b' }),
    },
    lookup,
  );
  const followed = await ok.instance.get('https://peer.example.org/a', accept);
  assert.equal(followed.url, 'https://other.example.org/b');
  assert.deepEqual(followed.redirects, ['https://other.example.org/b']);
  assert.deepEqual(followed.addresses, [publicAddress, '93.184.216.40']);
  assert.deepEqual(
    ok.connections.map((c) => c.address),
    [publicAddress, '93.184.216.40'],
  );

  const toPrivate = fetcher(
    { 'https://peer.example.org/a': redirect('https://evil.example.org/b') },
    lookup,
  );
  await refused(
    toPrivate.instance.get('https://peer.example.org/a', accept),
    'address_refused',
  );
  assert.equal(toPrivate.connections.length, 1);

  const toHttp = fetcher(
    { 'https://peer.example.org/a': redirect('http://other.example.org/b') },
    lookup,
  );
  await refused(
    toHttp.instance.get('https://peer.example.org/a', accept),
    'redirect_refused',
  );

  const toLiteral = fetcher(
    {
      'https://peer.example.org/a': redirect(
        'https://169.254.169.254/latest/meta-data/',
      ),
    },
    lookup,
  );
  await refused(
    toLiteral.instance.get('https://peer.example.org/a', accept),
    'redirect_refused',
  );

  const toFixture = fetcher(
    {
      'https://peer.example.org/a': redirect(
        'http://127.0.0.1:57001/federation/actors/x',
      ),
    },
    lookup,
    {
      syntheticOrigins: {
        origins: ['http://127.0.0.1:57001', 'http://127.0.0.1:57002'],
      },
    },
  );
  await refused(
    toFixture.instance.get('https://peer.example.org/a', accept),
    'redirect_refused',
  );

  const headerless = fetcher(
    {
      'https://peer.example.org/a': {
        status: 302,
        headers: {},
        body: Buffer.alloc(0),
      },
    },
    lookup,
  );
  await refused(
    headerless.instance.get('https://peer.example.org/a', accept),
    'redirect_refused',
  );

  const chain = fetcher(
    {
      'https://peer.example.org/a': redirect('https://other.example.org/b'),
      'https://other.example.org/b': redirect('https://third.example.org/c'),
      'https://third.example.org/c': redirect('https://peer.example.org/d'),
      'https://peer.example.org/d': json({}),
    },
    lookup,
  );
  await refused(
    chain.instance.get('https://peer.example.org/a', accept),
    'redirect_refused',
  );
  assert.equal(chain.connections.length, 3);
});

void test('response classes: status, media type, encoding, declared and streamed size, and time are capped', async () => {
  const lookup = { 'peer.example.org': [publicAddress] };
  const target = 'https://peer.example.org/federation/objects/x';
  const cases: [FederationFetchResponse, FederationPublicFetchRefusal][] = [
    [{ status: 500, headers: {}, body: Buffer.alloc(0) }, 'status_refused'],
    [{ status: 404, headers: {}, body: Buffer.alloc(0) }, 'status_refused'],
    [
      {
        status: 200,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from('<html>'),
      },
      'media_type_refused',
    ],
    [
      { status: 200, headers: {}, body: Buffer.from('{}') },
      'media_type_refused',
    ],
    [
      {
        status: 200,
        headers: { 'content-type': activity, 'content-encoding': 'gzip' },
        body: Buffer.from('{}'),
      },
      'encoding_refused',
    ],
    [
      {
        status: 200,
        headers: {
          'content-type': activity,
          'content-length': String(maximumFederationFetchBytes + 1),
        },
        body: Buffer.from('{}'),
      },
      'size_exceeded',
    ],
    [
      {
        status: 200,
        headers: { 'content-type': activity },
        body: Buffer.alloc(maximumFederationFetchBytes + 1, 0x20),
      },
      'size_exceeded',
    ],
  ];
  for (const [response, code] of cases) {
    const { instance } = fetcher({ [target]: response }, lookup);
    await refused(instance.get(target, accept), code);
  }
  const small = fetcher({ [target]: json({ id: 'x' }) }, lookup, {
    maximumBytes: 4,
  });
  await refused(small.instance.get(target, accept), 'size_exceeded');
  const slow = fetcher(
    { [target]: () => new Promise<FederationFetchResponse>(() => undefined) },
    lookup,
    { timeoutMilliseconds: 20 },
  );
  await refused(slow.instance.get(target, accept), 'timeout');

  // The deadline covers name resolution, and nothing connects after it.
  let connections = 0;
  const countingConnect = (): Promise<FederationFetchResponse> => {
    connections += 1;
    return Promise.resolve(json({ id: 'x' }));
  };
  const stalled = createFederationPublicFetch({
    lookup: () => new Promise<readonly string[]>(() => undefined),
    connect: countingConnect,
    timeoutMilliseconds: 20,
  });
  await refused(stalled.get(target, accept), 'timeout');
  const late = createFederationPublicFetch({
    lookup: () =>
      new Promise<readonly string[]>((resolve) => {
        setTimeout(() => {
          resolve([publicAddress]);
        }, 60);
      }),
    connect: countingConnect,
    timeoutMilliseconds: 20,
  });
  await refused(late.get(target, accept), 'timeout');
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(connections, 0);
  const lateFailure = createFederationPublicFetch({
    lookup: () =>
      new Promise<readonly string[]>((_, reject) => {
        setTimeout(() => {
          reject(new Error('resolver failed after the deadline'));
        }, 40);
      }),
    connect: countingConnect,
    timeoutMilliseconds: 10,
  });
  await refused(lateFailure.get(target, accept), 'timeout');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(slow.connections[0]?.signal.aborted, true);
  const failing = fetcher(
    { [target]: () => Promise.reject(new Error('ECONNRESET')) },
    lookup,
  );
  await refused(failing.instance.get(target, accept), 'transport_failed');
  const webfinger = fetcher(
    {
      'https://peer.example.org/.well-known/webfinger?resource=acct%3Aa%40peer.example.org':
        json({ subject: 'acct:a@peer.example.org' }, 'application/jrd+json'),
    },
    lookup,
  );
  const jrd = await webfinger.instance.get(
    'https://peer.example.org/.well-known/webfinger?resource=acct%3Aa%40peer.example.org',
    ['application/jrd+json', 'application/json'],
  );
  assert.equal(jrd.mediaType, 'application/jrd+json');
  assert.throws(
    () => createFederationPublicFetch({ maximumBytes: 0 }),
    RangeError,
  );
  await assert.rejects(webfinger.instance.get(target, []), RangeError);
});

void test('the loopback allowance covers exactly the two injected fixture origins and skips DNS for them', async () => {
  const origins = ['http://127.0.0.1:57001', 'http://127.0.0.1:57002'];
  const { instance, connections, resolved } = fetcher(
    { 'http://127.0.0.1:57001/federation/actors/x': json({ id: 'x' }) },
    {},
    { syntheticOrigins: { origins } },
  );
  const result = await instance.get(
    'http://127.0.0.1:57001/federation/actors/x',
    accept,
  );
  assert.deepEqual(resolved, []);
  const loopback = connections[0];
  assert(loopback !== undefined);
  assert.equal(loopback.address, '127.0.0.1');
  assert.equal(loopback.headers.host, '127.0.0.1:57001');
  assert.deepEqual(result.addresses, ['127.0.0.1']);
  await refused(
    instance.get('http://127.0.0.1:8080/federation/actors/x', accept),
    'scheme_refused',
  );
  await refused(
    instance.get('http://localhost:57001/federation/actors/x', accept),
    'scheme_refused',
  );
  await refused(
    instance.get('http://127.0.0.2:57001/federation/actors/x', accept),
    'scheme_refused',
  );
  const withoutPolicy = fetcher({
    'http://127.0.0.1:57001/federation/actors/x': json({}),
  });
  await refused(
    withoutPolicy.instance.get(
      'http://127.0.0.1:57001/federation/actors/x',
      accept,
    ),
    'scheme_refused',
  );
  for (const bad of [
    { origins: ['http://127.0.0.1:57001'] },
    { origins: ['http://127.0.0.1:57001', 'http://127.0.0.1:57001'] },
    { origins: ['http://127.0.0.1:57001', 'http://127.0.0.1:60000'] },
    { origins: ['http://127.0.0.1:57001', 'https://127.0.0.1:57002'] },
    { origins: ['http://127.0.0.1:57001', 'http://localhost:57002'] },
    { origins: ['http://127.0.0.1:57001', 'http://10.0.0.1:57002'] },
  ])
    assert.throws(
      () => permittedSyntheticOrigins(bad),
      FederationPublicFetchError,
    );
  assert.deepEqual(permittedSyntheticOrigins(undefined), []);
});

void test('the default node transport connects to the chosen address, caps bytes and aborts on time against a real loopback server', async () => {
  let mode: 'ok' | 'big' | 'slow' = 'ok';
  const server = createServer((req, res) => {
    if (mode === 'slow') return; // never answers
    res.setHeader('content-type', activity);
    if (mode === 'big') {
      res.end(Buffer.alloc(maximumFederationFetchBytes + 10, 0x20));
      return;
    }
    res.end(
      JSON.stringify({
        id: req.url,
        host: req.headers.host,
        ua: req.headers['user-agent'],
      }),
    );
  });
  // Bind inside the fixture port range so the loopback allowance applies.
  let port = 0;
  for (let candidate = 57900; candidate < 57990 && port === 0; candidate++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(candidate, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      port = (server.address() as AddressInfo).port;
    } catch {
      port = 0;
    }
  }
  assert.notEqual(port, 0, 'no loopback port available in the fixture range');
  const origin = `http://127.0.0.1:${String(port)}`;
  const other =
    port === 57989
      ? 'http://127.0.0.1:57988'
      : `http://127.0.0.1:${String(port + 1)}`;
  const instance = createFederationPublicFetch({
    syntheticOrigins: { origins: [origin, other] },
    timeoutMilliseconds: 300,
  });
  try {
    const result = await instance.get(`${origin}/federation/actors/x`, accept);
    const body = JSON.parse(result.body.toString()) as Record<string, string>;
    assert.equal(body.id, '/federation/actors/x');
    assert.equal(body.host, `127.0.0.1:${String(port)}`);
    assert.match(body.ua ?? '', /^Saker-Federation\//);
    mode = 'big';
    await refused(
      instance.get(`${origin}/federation/actors/x`, accept),
      'size_exceeded',
    );
    mode = 'slow';
    await refused(
      instance.get(`${origin}/federation/actors/x`, accept),
      'timeout',
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
