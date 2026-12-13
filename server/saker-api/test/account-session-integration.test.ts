import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { SignJWT, decodeJwt } from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import { PostgrestRpcClient } from '../src/postgrest-rpc.js';
import { PostgrestSemanticStore } from '../src/semantic.js';
import { UnavailableSyncStore } from '../src/store.js';

void test(
  'real primary session revocation fences Data API and Storage while another account remains live',
  {
    skip: process.env.SAKER_API_FULL_STACK_ENABLED !== 'true',
    timeout: 120000,
  },
  async () => {
    const url = new URL(process.env.SAKER_TEST_SUPABASE_URL ?? '');
    assert.ok(
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname),
      'Disposable loopback only',
    );
    const anon = process.env.SAKER_TEST_SUPABASE_ANON_KEY ?? '',
      service = process.env.SAKER_TEST_SUPABASE_SERVICE_ROLE_KEY ?? '';
    assert.ok(anon && service);
    const ids: string[] = [];
    const objectNames: string[] = [];
    const refreshTokens = new Map<string, string>();
    const config = {
      apiBaseUri: new URL('/api/v1', url),
      canonicalOrigin: new URL(url.origin),
      authIssuer: new URL('/auth/v1', url),
      authAudience: 'authenticated',
      host: '127.0.0.1',
      port: 0,
      instanceId: randomUUID(),
      minimumClientVersion: 1,
      supabasePublishableKey: anon,
      syncCanarySubjects: [],
      trustedProxyAddresses: false as const,
      semanticReadsEnabled: true,
    };
    const server = await buildApp({
      config,
      authVerifier: new SupabaseAuthVerifier(config),
      store: new UnavailableSyncStore(),
      semanticStore: new PostgrestSemanticStore(
        new PostgrestRpcClient({
          fetch: globalThis.fetch,
          publishableKey: anon,
          restUrl: new URL('/rest/v1/', url),
        }),
      ),
    });
    const address = await server.listen({ host: '127.0.0.1', port: 0 });
    const me = (token: string) =>
      fetch(new URL('/api/v1/me', address), {
        headers: { authorization: 'Bearer ' + token },
      });
    const password = randomBytes(24).toString('hex');
    const json = async (
      path: string,
      token: string,
      body?: unknown,
      method = 'POST',
    ) =>
      fetch(new URL(path, url), {
        method,
        headers: {
          apikey: token === service ? service : anon,
          authorization: 'Bearer ' + token,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const signIn = async (email: string, secret = password) => {
      const response = await json('/auth/v1/token?grant_type=password', anon, {
        email,
        password: secret,
      });
      assert.equal(response.status, 200);
      const payload = (await response.json()) as {
        access_token: string;
        refresh_token: string;
      };
      refreshTokens.set(payload.access_token, payload.refresh_token);
      return payload.access_token;
    };
    const live = async (token: string) => {
      const response = await json(
        '/rest/v1/rpc/saker_account_access_allowed',
        token,
        {},
      );
      if (response.status === 401 || response.status === 403) return false;
      if (response.status !== 200) {
        const error = (await response.json()) as {
          code?: string;
          message?: string;
        };
        assert.fail(
          `Session gate ${String(response.status)}: ${error.code ?? ''} ${error.message ?? ''}`,
        );
      }
      return (await response.json()) as boolean;
    };
    try {
      const emails = [];
      for (let n = 0; n < 2; n++) {
        const email = 'sid-' + randomUUID() + '@session.invalid';
        emails.push(email);
        const response = await json('/auth/v1/admin/users', service, {
          email,
          password,
          email_confirm: true,
        });
        assert.equal(response.status, 200);
        ids.push(((await response.json()) as { id: string }).id);
      }
      const firstEmail = emails[0],
        otherEmail = emails[1],
        firstId = ids[0];
      assert.ok(firstEmail && otherEmail && firstId);
      const first = await signIn(firstEmail),
        other = await signIn(otherEmail);
      assert.equal(await live(first), true);
      assert.equal(await live(other), true);
      assert.equal((await me(first)).status, 200);
      const signingSecret = process.env.SAKER_TEST_SUPABASE_JWT_SECRET;
      if (signingSecret) {
        const sameSession = await new SignJWT(decodeJwt(first))
          .setProtectedHeader({ alg: 'HS256' })
          .sign(new TextEncoder().encode(signingSecret));
        assert.equal(
          await live(sameSession),
          true,
          'Local signing control failed',
        );
        for (const session_id of ['not-a-uuid', decodeJwt(other).session_id]) {
          const claims = decodeJwt(first);
          const token = await new SignJWT({ ...claims, session_id })
            .setProtectedHeader({ alg: 'HS256' })
            .sign(new TextEncoder().encode(signingSecret));
          assert.equal(
            await live(token),
            false,
            'Foreign or malformed session ID was admitted',
          );
        }
      }
      assert.ok((await json('/auth/v1/logout?scope=global', first)).ok);
      assert.equal(await live(first), false);
      assert.equal(await live(other), true);
      assert.ok(
        [401, 403].includes((await me(first)).status),
        'Revoked primary token reached API profile',
      );
      assert.equal((await me(other)).status, 200);
      assert.ok(
        [401, 403].includes(
          (
            await fetch(
              new URL(
                '/api/v1/weight?from=2026-10-01T00:00:00Z&to=2026-10-02T00:00:00Z',
                address,
              ),
              { headers: { authorization: 'Bearer ' + first } },
            )
          ).status,
        ),
        'Revoked primary token reached API data',
      );
      const profiles = await json(
        '/rest/v1/user_profiles?select=id',
        first,
        undefined,
        'GET',
      );
      assert.ok(
        [401, 403].includes(profiles.status),
        'Revoked primary token reached table query',
      );
      const legacyRead = await json(
        '/rest/v1/rpc/get_user_profile_stats',
        first,
        { target_user_id: ids[0] },
      );
      assert.ok(
        [401, 403].includes(legacyRead.status),
        'Revoked SID reached a legacy SECURITY DEFINER read',
      );
      const rawNativePull = await json('/rest/v1/rpc/saker_sync_pull', first, {
        p_device_id: randomUUID(),
        p_domain: 'weight',
        p_protocol_version: 1,
        p_client_version: 1,
        p_after_cursor: 0,
        p_limit: 25,
      });
      assert.ok(
        [401, 403].includes(rawNativePull.status),
        'Revoked SID reached native sync RPC',
      );
      const name = firstId + '/revoked.png';
      objectNames.push(name);
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lWQAAAAASUVORK5CYII=',
        'base64',
      );
      const upload = await fetch(
        new URL('/storage/v1/object/post-images/' + name, url),
        {
          method: 'POST',
          headers: {
            apikey: anon,
            authorization: 'Bearer ' + first,
            'content-type': 'image/png',
          },
          body: png,
        },
      );
      assert.ok(
        upload.status >= 400,
        'Revoked primary credential uploaded an object',
      );
      const otherId = ids[1];
      assert.ok(otherId);
      const liveName = otherId + '/live.png';
      objectNames.push(liveName);
      const otherUpload = await fetch(
        new URL('/storage/v1/object/post-images/' + liveName, url),
        {
          method: 'POST',
          headers: {
            apikey: anon,
            authorization: 'Bearer ' + other,
            'content-type': 'image/png',
          },
          body: png,
        },
      );
      assert.equal(
        otherUpload.status,
        200,
        'Live owner could not upload its avatar',
      );
      // post-images stays public until its staged private cutover, so public
      // and anonymous reads are not asserted here; revoked sessions still are.
      const signed = await json(
        '/storage/v1/object/sign/post-images/' + liveName,
        other,
        { expiresIn: 60 },
      );
      assert.equal(
        signed.status,
        200,
        'Live avatar owner could not sign its object',
      );
      const signedPayload = (await signed.json()) as { signedURL: string };
      const signedUrl = new URL('/storage/v1' + signedPayload.signedURL, url);
      assert.equal(
        (await fetch(signedUrl)).status,
        200,
        'Authorized signed avatar did not display',
      );
      assert.equal(
        (
          await json(
            '/storage/v1/object/authenticated/post-images/' + liveName,
            other,
            undefined,
            'GET',
          )
        ).status,
        200,
      );
      assert.ok((await json('/auth/v1/logout?scope=global', other)).ok);
      assert.ok(
        (
          await json('/storage/v1/object/sign/post-images/' + liveName, other, {
            expiresIn: 60,
          })
        ).status >= 400,
        'Revoked SID minted a private avatar URL',
      );
      // Storage serves public-bucket downloads without RLS; assert revoked
      // downloads once the staged post-images private cutover is applied.
      const otherFresh = await signIn(otherEmail);
      const oldPasswordSession = await signIn(firstEmail),
        current = await signIn(firstEmail);
      const replacement = randomBytes(24).toString('hex');
      assert.equal(
        (await json('/auth/v1/user', current, { password: replacement }, 'PUT'))
          .status,
        200,
      );
      // Recovery's explicit global logout must close every primary session, even
      // where a provider policy retains its current password-change session.
      assert.ok((await json('/auth/v1/logout?scope=global', current)).ok);
      assert.equal(await live(oldPasswordSession), false);
      assert.equal(await live(current), false);
      assert.equal(await live(otherFresh), true);
      for (const old of [first, oldPasswordSession, current]) {
        const refresh = refreshTokens.get(old);
        assert.ok(refresh);
        assert.ok(
          (
            await json('/auth/v1/token?grant_type=refresh_token', anon, {
              refresh_token: refresh,
            })
          ).status >= 400,
          'An old refresh credential survived password update and global logout',
        );
        assert.ok(
          (
            await json(
              '/auth/v1/user',
              old,
              { password: randomBytes(24).toString('hex') },
              'PUT',
            )
          ).status >= 400,
          'Revoked primary access credential could still change the GoTrue password',
        );
      }
    } finally {
      if (objectNames.length)
        await json(
          '/storage/v1/object/post-images',
          service,
          { prefixes: objectNames },
          'DELETE',
        );
      for (const id of ids)
        await json('/auth/v1/admin/users/' + id, service, undefined, 'DELETE');
      await server.close();
    }
  },
);
