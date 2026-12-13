import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { PostgrestFetch } from '../src/postgrest-rpc.js';
import { createConfiguredSyncStore } from '../src/runtime-store.js';

void describe('createConfiguredSyncStore', () => {
  void test('keeps the default unavailable configuration fail-closed without touching the network', async () => {
    let fetchCalls = 0;
    const store = createConfiguredSyncStore(
      {
        supabasePublishableKey: 'sb_publishable_unused',
        syncStore: { kind: 'unavailable' },
      },
      () => {
        fetchCalls += 1;
        return Promise.reject(new Error('must not be called'));
      },
    );

    assert.equal(await store.isReady(), false);
    assert.equal(fetchCalls, 0);
  });

  void test('enables only the explicitly configured caller-scoped PostgREST store', async () => {
    let capturedUrl: string | undefined;
    let capturedHeaders: Headers | undefined;
    const fetchImplementation: PostgrestFetch = (input, init) => {
      capturedUrl = input.toString();
      capturedHeaders = new Headers(init.headers);
      return Promise.resolve(
        new Response('4', {
          headers: { 'content-type': 'application/json' },
        }),
      );
    };
    const store = createConfiguredSyncStore(
      {
        supabasePublishableKey: 'sb_publishable_runtime',
        syncStore: {
          kind: 'supabase_postgrest',
          restUrl: new URL('https://example.supabase.co/rest/v1/'),
        },
      },
      fetchImplementation,
    );

    assert.equal(await store.isReady(), true);
    assert.equal(
      capturedUrl,
      'https://example.supabase.co/rest/v1/rpc/saker_sync_contract_version',
    );
    assert.ok(capturedHeaders !== undefined);
    assert.equal(capturedHeaders.get('apikey'), 'sb_publishable_runtime');
    assert.equal(capturedHeaders.has('authorization'), false);
  });
});
