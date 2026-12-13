import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Pool } from 'pg';
import { SignJWT, generateKeyPair, exportJWK } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import { DelegatingAuthVerifier } from '../src/delegation.js';
import { SemanticConnectStore } from '../src/connect-store.js';
import { createDelegatedExecutor } from '../src/connect-runtime.js';
import { PostgrestRpcClient } from '../src/postgrest-rpc.js';
import { PostgrestSemanticStore } from '../src/semantic.js';
import { UnavailableSyncStore } from '../src/store.js';
import type { SakerApiConfig } from '../src/config.js';
import { SakerClient, SakerApiError } from '../client/src/index.js';

void test(
  'real delegated HTTP plans, concurrent retries, primary isolation and credential recovery',
  {
    skip: process.env.SAKER_API_FULL_STACK_ENABLED !== 'true',
    timeout: 120000,
  },
  async (t) => {
    const api = new URL(process.env.SAKER_TEST_SUPABASE_URL ?? '');
    const db = new URL(process.env.SAKER_TEST_DATABASE_URL ?? '');
    if (
      ![api, db].every((u) =>
        ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname),
      )
    )
      throw new Error('Disposable loopback only');
    const anon = process.env.SAKER_TEST_SUPABASE_ANON_KEY ?? '',
      service = process.env.SAKER_TEST_SUPABASE_SERVICE_ROLE_KEY ?? '';
    assert.ok(anon && service);
    const admin = new Pool({ connectionString: db.toString() });
    const users: string[] = [];
    const connections: string[] = [];
    t.after(async () => {
      try {
        for (const user of users)
          await fetch(new URL('/auth/v1/admin/users/' + user, api), {
            method: 'DELETE',
            headers: { apikey: service, authorization: 'Bearer ' + service },
          });
        await admin.query(
          'delete from private.ai_connections where id=any($1::uuid[])',
          [connections],
        );
        await admin.query('alter role saker_semantic nologin password null');
      } finally {
        await admin.end();
      }
    });
    async function user() {
      const email = `connect-${randomUUID()}@example.invalid`,
        password = randomBytes(24).toString('base64url');
      const created = await fetch(new URL('/auth/v1/admin/users', api), {
        method: 'POST',
        headers: {
          apikey: service,
          authorization: 'Bearer ' + service,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ email, password, email_confirm: true }),
      });
      assert.equal(created.status, 200);
      const record = (await created.json()) as { id: string };
      users.push(record.id);
      const response = await fetch(
        new URL('/auth/v1/token?grant_type=password', api),
        {
          method: 'POST',
          headers: { apikey: anon, 'content-type': 'application/json' },
          body: JSON.stringify({ email, password }),
        },
      );
      assert.equal(response.status, 200);
      return {
        id: record.id,
        email,
        password,
        token: ((await response.json()) as { access_token: string })
          .access_token,
      };
    }
    const owner = await user(),
      other = await user();
    // Only this loopback fixture administrator may provision the restricted
    // runtime login. The production constructor must reject elevated credentials.
    await assert.rejects(createDelegatedExecutor(db.toString()));
    const password = randomBytes(32).toString('base64url');
    await admin.query(
      "alter role saker_semantic login password '" + password + "'",
    );
    const restrictedUrl = new URL(db);
    restrictedUrl.username = 'saker_semantic';
    restrictedUrl.password = password;
    const restricted = await createDelegatedExecutor(restrictedUrl.toString());
    t.after(() => restricted.close());
    const delegation = {
      issuer: 'https://saker.fit/mcp',
      audience: 'https://api.saker.fit/api/v1',
      jwksUrl: new URL('https://saker.fit/mcp/jwks.json'),
    };
    const config: SakerApiConfig = {
      host: '127.0.0.1',
      port: 3000,
      instanceId: randomUUID(),
      canonicalOrigin: new URL('https://saker.fit'),
      apiBaseUri: new URL(delegation.audience),
      authIssuer: new URL('/auth/v1', api),
      authAudience: 'authenticated',
      supabasePublishableKey: anon,
      syncCanarySubjects: [],
      minimumClientVersion: 1,
      trustedProxyAddresses: false,
      semanticReadsEnabled: true,
      plannerWritesEnabled: true,
      delegation,
    };
    const pair = await generateKeyPair('ES256'),
      jwk = await exportJWK(pair.publicKey);
    const verifier = new DelegatingAuthVerifier(
      new SupabaseAuthVerifier(config),
      delegation,
      config.authIssuer.toString().replace(/\/$/, ''),
      () =>
        Promise.resolve(
          Response.json({ keys: [{ ...jwk, alg: 'ES256', kid: 'test' }] }),
        ),
    );
    const rpc = new PostgrestRpcClient({
      fetch: globalThis.fetch,
      publishableKey: anon,
      restUrl: new URL('/rest/v1/', api),
    });
    const semantic = new SemanticConnectStore(
      new PostgrestSemanticStore(rpc),
      rpc,
      restricted.executor,
    );
    const app = await buildApp({
      config,
      authVerifier: verifier,
      store: new UnavailableSyncStore(),
      semanticStore: semantic,
      connectStore: semantic,
    });
    t.after(() => app.close());
    const create = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/connections',
      headers: { authorization: 'Bearer ' + owner.token },
      payload: {
        permissions: ['profile:read', 'planner:read', 'planner:write'],
      },
    });
    assert.equal(create.statusCode, 200);
    const connection = create.json<{ id: string }>().id;
    connections.push(connection);
    const sign = (approved?: string, subject = connection) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        client_id: 'saker_website',
        purpose: 'semantic_api',
        ...(approved === undefined ? {} : { approved_preview_id: approved }),
      })
        .setProtectedHeader({
          alg: 'ES256',
          typ: 'saker-delegation+jwt',
          kid: 'test',
        })
        .setIssuer(delegation.issuer)
        .setAudience(delegation.audience)
        .setSubject(subject)
        .setIssuedAt(now)
        .setNotBefore(now)
        .setExpirationTime(now + 60)
        .setJti(randomUUID())
        .sign(pair.privateKey);
    };
    const token = await sign(),
      headers = { authorization: 'Bearer ' + token };
    const clientContext: { approval?: string } = {};
    const client = new SakerClient({
      origin: config.canonicalOrigin.origin,
      expectedInstanceId: config.instanceId,
      expectedApiBaseUri: config.apiBaseUri.toString(),
      expectedAuthIssuer: config.authIssuer.toString(),
      accessToken: () => sign(clientContext.approval),
      fetch: async (input, init) => {
        const url = new URL(
          input instanceof Request ? input.url : input.toString(),
        );
        const response = await app.inject({
          method: init?.method === 'POST' ? 'POST' : 'GET',
          url: url.pathname + url.search,
          headers: Object.fromEntries(new Headers(init?.headers)),
          ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
        });
        return new Response(response.body, {
          status: response.statusCode,
          headers: response.headers as Record<string, string>,
        });
      },
    });
    assert.equal(
      (await client.discover()).capabilities.includes('planner_changes_v1'),
      true,
    );
    assert.deepEqual(await client.planExercises('missing-' + randomUUID()), {
      items: [],
      has_more: false,
    });
    const me = await app.inject({ url: '/api/v1/me', headers });
    assert.equal(me.statusCode, 200);
    assert.equal(me.json<{ id: string }>().id, owner.id);
    for (const path of [
      '/auth/v1/user',
      '/rest/v1/planned_workouts?select=id',
    ]) {
      const r = await fetch(new URL(path, api), {
        headers: { apikey: anon, ...headers },
      });
      assert.ok(
        [401, 403].includes(r.status),
        `Primary boundary ${path}: ${String(r.status)}`,
      );
    }
    const sync = await app.inject({
      url: '/api/v1/sync/pull?device_id=0199d000-0000-7000-8000-000000000001&domain=planner&protocol_version=1&client_version=1&after_cursor=0&limit=10',
      headers,
    });
    assert.equal(sync.statusCode, 403);
    const id = '0199d000-0000-7000-8000-' + randomBytes(6).toString('hex');
    await admin.query(
      'insert into public.planned_workouts(user_id,sync_id,name,scheduled_date) values($1,$2,$3,$4)',
      [owner.id, id, 'HTTP plan', '2026-09-28'],
    );
    const body = {
      request_id: randomUUID(),
      actions: [
        {
          action: 'move' as const,
          id,
          expected_version: 1,
          scheduled_date: '2026-11-01',
        },
      ],
    };
    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/planner/changes/preview',
      headers,
      payload: body,
    });
    assert.equal(preview.statusCode, 200, preview.body);
    const previewId = preview.json<{ preview_id: string }>().preview_id;
    assert.equal((await client.previewPlanChanges(body)).status, 'preview');
    assert.equal(
      (
        await app.inject({ url: '/api/v1/planner/workouts/' + id, headers })
      ).json<{ scheduled_date: string }>().scheduled_date,
      '2026-09-28',
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/planner/changes/apply',
          headers,
          payload: { preview_id: previewId },
        })
      ).statusCode,
      403,
    );
    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/planner/changes/apply',
      headers: { authorization: 'Bearer ' + other.token },
      payload: { preview_id: previewId },
    });
    assert.equal(foreign.statusCode, 404);
    const approved = { authorization: 'Bearer ' + (await sign(previewId)) };
    const apply = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/planner/changes/apply',
        headers: approved,
        payload: { preview_id: previewId },
      });
    const results = await Promise.all([apply(), apply()]);
    assert.ok(
      results.every((r) => r.statusCode === 200),
      results.map((r) => r.body).join('\n'),
    );
    assert.equal(
      results.filter((r) => r.json<{ duplicate: boolean }>().duplicate).length,
      1,
    );
    clientContext.approval = previewId;
    const replay = await client.applyPlanChanges({ preview_id: previewId });
    assert.equal(replay.status, 'applied');
    assert.equal(replay.duplicate, true);
    assert.equal((await client.plannedWorkout(id)).version, 2);
    await assert.rejects(
      client.previewPlanChanges({ ...body, request_id: randomUUID() }),
      (error: unknown) =>
        error instanceof SakerApiError &&
        error.status === 409 &&
        error.code === 'plan_conflict',
    );
    assert.equal(
      (
        await app.inject({ url: '/api/v1/planner/workouts/' + id, headers })
      ).json<{ version: number }>().version,
      2,
    );
    // A legacy/mobile update between review and commit must conflict.
    const stale = await app.inject({
      method: 'POST',
      url: '/api/v1/planner/changes/preview',
      headers,
      payload: {
        ...body,
        request_id: randomUUID(),
        actions: [{ ...body.actions[0], expected_version: 2 }],
      },
    });
    assert.equal(stale.statusCode, 200);
    const staleId = stale.json<{ preview_id: string }>().preview_id;
    await admin.query(
      'update public.planned_workouts set notes=$1 where user_id=$2 and sync_id=$3',
      ['newer mobile edit', owner.id, id],
    );
    const conflict = await app.inject({
      method: 'POST',
      url: '/api/v1/planner/changes/apply',
      headers: { authorization: 'Bearer ' + (await sign(staleId)) },
      payload: { preview_id: staleId },
    });
    assert.equal(conflict.statusCode, 409);
    const revoke = await app.inject({
      method: 'DELETE',
      url: '/api/v1/ai/connections/' + connection,
      headers: { authorization: 'Bearer ' + owner.token },
    });
    assert.equal(revoke.statusCode, 200);
    assert.equal(
      (await app.inject({ url: '/api/v1/me', headers })).statusCode,
      403,
    );
    assert.equal((await apply()).statusCode, 403);
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/planner/workouts/' + id,
          headers: { authorization: 'Bearer ' + owner.token },
        })
      ).statusCode,
      200,
    );
    // Actual Auth password recovery closes both old delegated grants and the
    // remaining live recovery-session gap before the caller's global logout.
    const grant = async (primary: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/connections',
        headers: { authorization: 'Bearer ' + primary },
        payload: {
          permissions: ['profile:read', 'planner:read', 'planner:write'],
        },
      });
      assert.equal(response.statusCode, 200, response.body);
      const grantId = response.json<{ id: string }>().id;
      connections.push(grantId);
      return grantId;
    };
    const primaryAuth = (
      path: string,
      bearer: string,
      value: unknown,
      method = 'POST',
    ) =>
      fetch(new URL(path, api), {
        method,
        headers: {
          apikey: anon,
          authorization: 'Bearer ' + bearer,
          'content-type': 'application/json',
        },
        body: JSON.stringify(value),
      });
    const freshSignIn = async (secret: string) => {
      const response = await primaryAuth(
        '/auth/v1/token?grant_type=password',
        anon,
        { email: owner.email, password: secret },
      );
      assert.equal(response.status, 200);
      return ((await response.json()) as { access_token: string }).access_token;
    };
    const recoveryGrant = await grant(owner.token),
      otherGrant = await grant(other.token);
    const recoveryAssertion = await sign(undefined, recoveryGrant),
      otherAssertion = await sign(undefined, otherGrant);
    const recoveryHeaders = { authorization: 'Bearer ' + recoveryAssertion };
    const recoverySidToken = await freshSignIn(owner.password);
    assert.equal(
      (
        await primaryAuth(
          '/auth/v1/user',
          recoverySidToken,
          { data: { display_name: 'Recovery QA' } },
          'PUT',
        )
      ).status,
      200,
    );
    assert.equal(
      (await app.inject({ url: '/api/v1/me', headers: recoveryHeaders }))
        .statusCode,
      200,
      'Ordinary sign-in/metadata revoked the live AI grant',
    );
    const currentDetail = await app.inject({
      url: '/api/v1/planner/workouts/' + id,
      headers: recoveryHeaders,
    });
    assert.equal(currentDetail.statusCode, 200);
    const recoveryPreview = await app.inject({
      method: 'POST',
      url: '/api/v1/planner/changes/preview',
      headers: recoveryHeaders,
      payload: {
        request_id: randomUUID(),
        actions: [
          {
            ...body.actions[0],
            expected_version: currentDetail.json<{ version: number }>().version,
            scheduled_date: '2026-11-05',
          },
        ],
      },
    });
    assert.equal(recoveryPreview.statusCode, 200, recoveryPreview.body);
    const recoveryPreviewId = recoveryPreview.json<{ preview_id: string }>()
      .preview_id;
    const recoveryApproval = await sign(recoveryPreviewId, recoveryGrant);
    const replacementPassword = randomBytes(24).toString('base64url');
    assert.equal(
      (
        await primaryAuth(
          '/auth/v1/user',
          recoverySidToken,
          { password: replacementPassword },
          'PUT',
        )
      ).status,
      200,
    );
    assert.equal(
      await rpc.callAuthenticated(
        'saker_account_access_allowed',
        recoverySidToken,
        {},
      ),
      true,
      'The provider retained no current SID, so the live recovery-gap assurance control was not exercised',
    );
    const grantState = await admin.query<{ user_id: string; revoked: boolean }>(
      'select user_id,revoked_at is not null as revoked from private.ai_connections where id=$1',
      [recoveryGrant],
    );
    assert.deepEqual(grantState.rows[0], { user_id: owner.id, revoked: true });
    assert.equal(
      (await app.inject({ url: '/api/v1/me', headers: recoveryHeaders }))
        .statusCode,
      403,
      'Valid old delegated JWT survived password change',
    );
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/planner/workouts/' + id,
          headers: recoveryHeaders,
        })
      ).statusCode,
      403,
      'Old delegated read survived password change',
    );
    assert.equal(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/planner/changes/apply',
          headers: { authorization: 'Bearer ' + recoveryApproval },
          payload: { preview_id: recoveryPreviewId },
        })
      ).statusCode,
      403,
      'Previously approved preview survived password change',
    );
    const recoveryGapCreate = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/connections',
      headers: { authorization: 'Bearer ' + recoverySidToken },
      payload: { permissions: ['profile:read'] },
    });
    assert.ok(
      [401, 403].includes(recoveryGapCreate.statusCode),
      'Pre-change recovery SID created a new AI grant before global logout',
    );
    assert.ok(
      (
        await primaryAuth(
          '/auth/v1/logout?scope=global',
          recoverySidToken,
          undefined,
        )
      ).ok,
    );
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/me',
          headers: { authorization: 'Bearer ' + otherAssertion },
        })
      ).statusCode,
      200,
      'Recovery revoked unrelated owner B',
    );
    const newlyAuthenticated = await freshSignIn(replacementPassword);
    const newGrant = await grant(newlyAuthenticated);
    assert.notEqual(newGrant, recoveryGrant);
    assert.equal(
      (
        await app.inject({
          url: '/api/v1/me',
          headers: {
            authorization: 'Bearer ' + (await sign(undefined, newGrant)),
          },
        })
      ).statusCode,
      200,
      'Fresh sign-in could not reconnect',
    );
    await admin.query('delete from auth.users where id=any($1::uuid[])', [
      users,
    ]);
    assert.equal(
      (
        await admin.query<{ count: string }>(
          'select count(*)::text as count from private.ai_plan_previews where user_id=any($1::uuid[])',
          [users],
        )
      ).rows[0]?.count,
      '0',
    );
    await admin.query('delete from private.ai_connections where id=$1', [
      connection,
    ]);
  },
);
