// AI on a self-hosted server, paid with its operator's own Anthropic key
// (SAKER_OPERATOR_AI_ENABLED): no Saker Pro check, no ledger database, a daily budget only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { UnavailableSyncStore } from '../src/store.js';
import {
  OperatorKeyAiStore,
  createHostedAiRuntime,
  hostedAiAllowancePath,
  hostedAiMessagesPath,
  loadHostedAiSettings,
  type HostedAiFetch,
} from '../src/hosted-ai.js';

const owner = '11111111-2222-4333-8444-555555555555';
const issuer = 'https://fit.example.com/auth/v1';
const anthropicKey = 'sk-ant-test-' + 'k'.repeat(40);
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://fit.example.com/api/v1'),
  canonicalOrigin: new URL('https://fit.example.com'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [],
  trustedProxyAddresses: false,
};
const pair = await generateKeyPair('ES256');
const jwk = await exportJWK(pair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...jwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function bearer(): Promise<string> {
  const jwt = await new SignJWT({ role: 'authenticated', is_anonymous: false })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(owner)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(pair.privateKey);
  return 'Bearer ' + jwt;
}

const reply = JSON.stringify({
  id: 'msg_01',
  type: 'message',
  role: 'assistant',
  model: 'claude-haiku-5-5',
  content: [{ type: 'text', text: 'hello', citations: null }],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage: { input_tokens: 1200, output_tokens: 300 },
});

function fakeAnthropic() {
  const keys: (string | null)[] = [];
  const fetch: HostedAiFetch = (input, init) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    // The SDK sends the key as x-api-key or as a bearer credential, by version.
    const headers = new Headers(init?.headers);
    keys.push(headers.get('x-api-key') ?? headers.get('authorization'));
    if (url.pathname === '/v1/messages/count_tokens')
      return Promise.resolve(Response.json({ input_tokens: 1200 }));
    return Promise.resolve(
      new Response(reply, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { keys, fetch };
}

const operatorEnv = {
  SAKER_OPERATOR_AI_ENABLED: 'true',
  ANTHROPIC_API_KEY: anthropicKey,
  SAKER_AI_DAILY_BUDGET_USD: '5',
};
const body = {
  model: 'claude-haiku-5-5',
  max_tokens: 256,
  messages: [{ role: 'user', content: 'hi' }],
};

void test('operator AI settings need a key and a budget, and exclude Saker Pro mode', () => {
  const settings = loadHostedAiSettings(operatorEnv);
  assert.equal(settings.enabled, true);
  assert.equal(settings.operatorKey, true);
  assert.equal(settings.dailyBudgetMicroUsd, 5_000_000);
  assert.equal(loadHostedAiSettings({}).enabled, false);
  assert.equal(
    loadHostedAiSettings({ SAKER_OPERATOR_AI_ENABLED: 'false' }).enabled,
    false,
  );
  assert.throws(
    () => loadHostedAiSettings({ SAKER_OPERATOR_AI_ENABLED: 'true' }),
    /ANTHROPIC_API_KEY/,
  );
  assert.throws(
    () => loadHostedAiSettings({ SAKER_OPERATOR_AI_ENABLED: 'yes' }),
    /SAKER_OPERATOR_AI_ENABLED/,
  );
  assert.throws(
    () =>
      loadHostedAiSettings({ ...operatorEnv, SAKER_HOSTED_AI_ENABLED: 'true' }),
    /not both/,
  );
  // The Saker Cloud mode is unchanged and never marked as operator-key.
  assert.equal(
    loadHostedAiSettings({
      SAKER_HOSTED_AI_ENABLED: 'true',
      ANTHROPIC_API_KEY: anthropicKey,
      SAKER_AI_DAILY_BUDGET_USD: '5',
    }).operatorKey,
    undefined,
  );
});

void test('the operator ledger enforces only the daily budget and resets each UTC day', async () => {
  let now = new Date('2026-12-08T10:00:00Z');
  const store = new OperatorKeyAiStore(() => now);
  const budget = 1_000_000;
  assert.equal(
    (await store.precheck(owner, 'claude-haiku-5-5', budget)).status,
    'ok',
  );
  const first = await store.reserve(owner, 'claude-haiku-5-5', 600_000, budget);
  assert.equal(first.status, 'reserved');
  assert.equal(first.tier, 'full');
  // A second request that could exceed the budget waits for the first to settle.
  assert.equal(
    (await store.reserve(owner, 'claude-haiku-5-5', 600_000, budget)).status,
    'service_budget_reached',
  );
  assert.ok(first.reservationId);
  const settled = await store.settle(
    first.reservationId,
    owner,
    'claude-haiku-5-5',
    {
      inputTokens: 1,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costMicroUsd: 250_000,
    },
  );
  assert.deepEqual(settled, { tier: 'full', percentUsed: 25 });
  const second = await store.reserve(
    owner,
    'claude-sonnet-5-5',
    600_000,
    budget,
  );
  assert.equal(second.status, 'reserved');
  assert.ok(second.reservationId);
  await store.release(second.reservationId, owner);
  await store.settle('unknown', owner, 'claude-haiku-5-5', {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costMicroUsd: 800_000,
  });
  assert.equal(
    (await store.precheck(owner, 'claude-haiku-5-5', budget)).status,
    'service_budget_reached',
  );
  now = new Date('2026-12-09T00:00:01Z');
  assert.deepEqual(await store.allowance(owner), {
    tier: 'full',
    percentUsed: 0,
  });
  assert.equal(
    (await store.precheck(owner, 'claude-haiku-5-5', budget)).status,
    'ok',
  );
});

void test('with the operator key every account may use the AI, with no billing configured', async () => {
  const anthropic = fakeAnthropic();
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    hostedAi: createHostedAiRuntime(
      loadHostedAiSettings(operatorEnv),
      new OperatorKeyAiStore(),
      anthropic.fetch,
    ),
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/.well-known/saker',
    });
    assert.ok(
      discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('operator_ai_v1'),
    );

    const answer = await app.inject({
      method: 'POST',
      url: hostedAiMessagesPath,
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify(body),
    });
    assert.equal(answer.statusCode, 200);
    assert.equal(answer.body, reply);
    assert.equal(answer.headers['saker-ai-allowance-tier'], 'full');
    // The operator's key goes to Anthropic and is never returned to the caller.
    assert.ok(anthropic.keys.length > 0);
    assert.ok(anthropic.keys.every((key) => key?.includes(anthropicKey)));
    assert.ok(!answer.body.includes(anthropicKey));
    assert.ok(!JSON.stringify(answer.headers).includes(anthropicKey));

    const allowance = await app.inject({
      method: 'GET',
      url: hostedAiAllowancePath,
      headers: { authorization: await bearer() },
    });
    assert.equal(allowance.statusCode, 200);
    assert.equal(allowance.json<{ tier: string }>().tier, 'full');

    const anonymous = await app.inject({
      method: 'POST',
      url: hostedAiMessagesPath,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
    assert.equal(anonymous.statusCode, 401);
  } finally {
    await app.close();
  }
});

void test('without the operator flag the Saker Pro check still applies', async () => {
  const anthropic = fakeAnthropic();
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    hostedAi: createHostedAiRuntime(
      loadHostedAiSettings({
        SAKER_HOSTED_AI_ENABLED: 'true',
        ANTHROPIC_API_KEY: anthropicKey,
        SAKER_AI_DAILY_BUDGET_USD: '5',
      }),
      new OperatorKeyAiStore(),
      anthropic.fetch,
    ),
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/.well-known/saker',
    });
    assert.ok(
      !discovery
        .json<{ capabilities: string[] }>()
        .capabilities.includes('operator_ai_v1'),
    );
    const answer = await app.inject({
      method: 'POST',
      url: hostedAiMessagesPath,
      headers: {
        authorization: await bearer(),
        'content-type': 'application/json',
      },
      payload: JSON.stringify(body),
    });
    assert.equal(answer.statusCode, 503);
    assert.equal(anthropic.keys.length, 0);
  } finally {
    await app.close();
  }
});

void test('other servers reach the federation functions only through fixed addresses', async () => {
  const calls: { name: string; parameters: Record<string, unknown> }[] = [];
  const off = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
  });
  const on = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    followFederation: true,
    followFederationGateway: {
      call(name, parameters) {
        calls.push({ name, parameters });
        if (parameters.p_token === 'f'.repeat(64))
          return Promise.reject(new Error('secret database detail'));
        return Promise.resolve({ status: 'unknown' });
      },
      close: () => Promise.resolve(),
    },
  });
  const post = (app: typeof on, url: string, payload: unknown) =>
    app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });
  try {
    const pull = '/api/v1/follow-federation/pull';
    const token = 'a'.repeat(64);
    assert.equal((await post(off, pull, { p_token: token })).statusCode, 404);
    const answer = await post(on, pull, { p_token: token });
    assert.equal(answer.statusCode, 200);
    assert.deepEqual(answer.json(), { result: { status: 'unknown' } });
    assert.deepEqual(calls, [{ name: 'pull', parameters: { p_token: token } }]);
    // Extra or missing fields never reach the database.
    assert.equal(
      (await post(on, pull, { p_token: token, p_key: 'x' })).statusCode,
      400,
    );
    assert.equal((await post(on, pull, {})).statusCode, 400);
    // The worker's own functions have no address.
    assert.equal(
      (
        await post(on, '/api/v1/follow-federation/worker_following', {
          p_limit: 5,
        })
      ).statusCode,
      404,
    );
    assert.equal(calls.length, 1);
    // One follow's token cannot be used without limit.
    const busy = 'b'.repeat(64);
    let refused = 0;
    for (let index = 0; index < 125; index += 1)
      if ((await post(on, pull, { p_token: busy })).statusCode === 429)
        refused += 1;
    assert.equal(refused, 5);
    assert.equal((await post(on, pull, { p_token: token })).statusCode, 200);
    // A database error is not passed on.
    const failed = await post(on, pull, { p_token: 'f'.repeat(64) });
    assert.equal(failed.statusCode, 400);
    assert.ok(!failed.body.includes('secret'));
  } finally {
    await off.close();
    await on.close();
  }
});

void test('a server that serves the website says so in discovery', async () => {
  for (const websiteEnabled of [false, true]) {
    const app = await buildApp({
      config: { ...config, websiteEnabled },
      authVerifier: verifier,
      store: new UnavailableSyncStore(),
    });
    try {
      const discovery = await app.inject({
        method: 'GET',
        url: '/.well-known/saker',
      });
      assert.equal(
        discovery
          .json<{ capabilities: string[] }>()
          .capabilities.includes('website_v1'),
        websiteEnabled,
      );
    } finally {
      await app.close();
    }
  }
});

const localEnv = {
  SAKER_OPERATOR_AI_ENABLED: 'true',
  SAKER_LOCAL_AI_URL: 'http://ollama.lan:11434/v1/',
  SAKER_LOCAL_AI_MODEL: 'qwen3:14b',
};

void test("an operator's own model needs no Anthropic key and its address is checked", () => {
  const settings = loadHostedAiSettings(localEnv);
  assert.equal(settings.anthropicApiKey, undefined);
  assert.deepEqual(settings.local, {
    baseUrl: 'http://ollama.lan:11434',
    model: 'qwen3:14b',
  });
  for (const [name, value] of [
    ['SAKER_LOCAL_AI_URL', 'ollama.lan'],
    ['SAKER_LOCAL_AI_URL', 'http://user:secret@ollama.lan'],
    ['SAKER_LOCAL_AI_URL', 'file:///etc/passwd'],
    ['SAKER_LOCAL_AI_MODEL', ''],
    ['SAKER_LOCAL_AI_MODEL', 'a model'],
  ] as const)
    assert.throws(
      () => loadHostedAiSettings({ ...localEnv, [name]: value }),
      new RegExp(name === 'SAKER_LOCAL_AI_URL' ? name : 'SAKER_LOCAL_AI_MODEL'),
    );
  // Saker Cloud's own AI never goes anywhere but Anthropic.
  assert.throws(
    () =>
      loadHostedAiSettings({
        ...localEnv,
        SAKER_OPERATOR_AI_ENABLED: 'false',
        SAKER_HOSTED_AI_ENABLED: 'true',
      }),
    /ANTHROPIC_API_KEY/,
  );
});

void test('requests to a local model carry only what such servers support and cost nothing', async () => {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    hostedAi: createHostedAiRuntime(
      loadHostedAiSettings(localEnv),
      new OperatorKeyAiStore(),
      (input, init) => {
        sent.push({
          url: input instanceof Request ? input.url : String(input),
          body: JSON.parse(
            typeof init?.body === 'string' ? init.body : '{}',
          ) as Record<string, unknown>,
        });
        return Promise.resolve(
          Response.json({
            ...(JSON.parse(reply) as Record<string, unknown>),
            model: 'qwen3:14b',
            content: [
              { type: 'thinking', thinking: 'hm' },
              { type: 'tool_use', id: 'call_1', name: 'log', input: { a: 1 } },
            ],
            stop_reason: 'tool_use',
          }),
        );
      },
    ),
  });
  try {
    const discovery = await app.inject({
      method: 'GET',
      url: '/.well-known/saker',
    });
    const { capabilities } = discovery.json<{ capabilities: string[] }>();
    assert.ok(capabilities.includes('operator_ai_v1'));
    assert.ok(capabilities.includes('local_ai_v1'));
    for (let turn = 0; turn < 3; turn += 1) {
      const answer = await app.inject({
        method: 'POST',
        url: hostedAiMessagesPath,
        headers: {
          authorization: await bearer(),
          'content-type': 'application/json',
        },
        payload: JSON.stringify({
          model: 'claude-haiku-5-5',
          max_tokens: 1000,
          system: [
            {
              type: 'text',
              text: 'be kind',
              cache_control: { type: 'ephemeral' },
            },
          ],
          messages: [{ role: 'user', content: 'hi' }],
          tools: [
            {
              name: 'log',
              input_schema: { type: 'object' },
              strict: true,
            },
          ],
          tool_choice: { type: 'auto' },
        }),
      });
      assert.equal(answer.statusCode, 200);
      assert.equal(answer.headers['saker-ai-allowance'], '0');
      assert.deepEqual(answer.json<{ content: unknown }>().content, [
        { type: 'tool_use', id: 'call_1', name: 'log', input: { a: 1 } },
      ]);
    }
    assert.equal(sent.length, 3);
    assert.equal(sent[0]?.url, 'http://ollama.lan:11434/v1/messages');
    assert.deepEqual(sent[0].body, {
      model: 'qwen3:14b',
      max_tokens: 1000,
      system: [{ type: 'text', text: 'be kind' }],
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ name: 'log', input_schema: { type: 'object' } }],
    });
  } finally {
    await app.close();
  }
});
