import { createRedisAiConnectionRetirer } from './ai_connections.ts';
import { assert, assertEquals } from './test_support.ts';

const OWNER = '11111111-1111-4111-8111-111111111111';
const REQUEST = '22222222-2222-4222-8222-222222222222';
const CONN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PREVIEW = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const IDENTITY = 'a'.repeat(64);
const URL_OK = 'https://store.example.upstash.io';

type Call = { url: string; auth: string | null; args: unknown[] };

function fakeStore(record: unknown, sscan: unknown[][] = [['0', []]]) {
  const calls: Call[] = [];
  let scan = 0;
  const fetchImpl = (input: string, init: RequestInit) => {
    const args = JSON.parse(String(init.body)) as unknown[];
    calls.push({
      url: input,
      auth: new Headers(init.headers).get('authorization'),
      args,
    });
    let result: unknown = 1;
    if (args[0] === 'GET') result = record === null ? null : JSON.stringify(record);
    if (args[0] === 'SSCAN') result = sscan[Math.min(scan++, sscan.length - 1)];
    return Promise.resolve(
      new Response(JSON.stringify({ result }), { status: 200 }),
    );
  };
  return { calls, fetchImpl };
}

Deno.test('retires the connection with the website script and keys', async () => {
  const { calls, fetchImpl } = fakeStore({ owner: OWNER, identity: IDENTITY });
  const retirer = createRedisAiConnectionRetirer(URL_OK, 'tok', fetchImpl);
  await retirer.retire(OWNER, REQUEST, CONN, [PREVIEW]);
  assertEquals(calls[0].args, ['GET', `saker-ai:v1:connection:${CONN}`]);
  assertEquals(calls[0].auth, 'Bearer tok');
  const evalArgs = calls[1].args;
  assertEquals(evalArgs[0], 'EVAL');
  assertEquals(evalArgs.slice(2, 9), [
    6,
    `saker-ai:v1:connection:${CONN}`,
    `saker-ai:v1:identity:${IDENTITY}`,
    `saker-ai:v1:content:${CONN}`,
    `saker-ai:v1:verified:${CONN}`,
    `saker-ai:v1:preview:${CONN}:${PREVIEW}`,
    `saker-ai:v1:approval:${CONN}:${PREVIEW}`,
  ]);
  assertEquals(evalArgs[9], OWNER);
  assert(/^[a-f0-9]{64}$/.test(String(evalArgs[10])));
  assert(/^[a-f0-9]{64}$/.test(String(evalArgs[11])));
  assertEquals(calls[2].args[0], 'SSCAN');
  assertEquals(calls.length, 3);
});

Deno.test('a missing connection record is already retired', async () => {
  const { calls, fetchImpl } = fakeStore(null);
  await createRedisAiConnectionRetirer(URL_OK, 'tok', fetchImpl)
    .retire(OWNER, REQUEST, CONN, []);
  assertEquals(calls.length, 1);
});

Deno.test('another owner\'s connection is refused', async () => {
  const other = '33333333-3333-4333-8333-333333333333';
  const { calls, fetchImpl } = fakeStore({ owner: other, identity: IDENTITY });
  let error = '';
  await createRedisAiConnectionRetirer(URL_OK, 'tok', fetchImpl)
    .retire(OWNER, REQUEST, CONN, [])
    .catch((e) => (error = e.message));
  assertEquals(error, 'ai_cleanup_failed:owner_mismatch');
  assertEquals(calls.length, 1);
});

Deno.test('indexed content outside this connection is refused', async () => {
  const { fetchImpl } = fakeStore(
    { owner: OWNER, identity: IDENTITY },
    [['0', ['saker-ai:v1:connection:someone-else']]],
  );
  let error = '';
  await createRedisAiConnectionRetirer(URL_OK, 'tok', fetchImpl)
    .retire(OWNER, REQUEST, CONN, [])
    .catch((e) => (error = e.message));
  assertEquals(error, 'ai_cleanup_failed:invalid_manifest');
});

Deno.test('store URLs must be plain https roots', () => {
  for (const bad of ['http://x.example', 'https://x.example/path', 'https://u:p@x.example', 'nope']) {
    let threw = false;
    try {
      createRedisAiConnectionRetirer(bad, 'tok');
    } catch (_) {
      threw = true;
    }
    assert(threw, bad);
  }
});

Deno.test('store errors never carry the token', async () => {
  const fetchImpl = () =>
    Promise.resolve(new Response('{"error":"WRONGPASS tok-secret"}', { status: 200 }));
  let error = '';
  await createRedisAiConnectionRetirer(URL_OK, 'tok-secret', fetchImpl)
    .retire(OWNER, REQUEST, CONN, [])
    .catch((e) => (error = e.message));
  assertEquals(error, 'ai_cleanup_failed:store_unavailable');
});
