import type { SakerApiConfig, SyncStoreConfig } from './config.js';
import { PostgrestRpcClient, type PostgrestFetch } from './postgrest-rpc.js';
import { PostgrestSemanticStore } from './semantic.js';
import { UnavailableSyncStore, type SyncStore } from './store.js';
import { SupabaseSyncStore } from './supabase-sync-store.js';

export interface SyncStoreRuntimeConfig {
  readonly supabasePublishableKey: string;
  readonly syncStore: SyncStoreConfig;
}

export function createConfiguredSyncStore(
  config: SyncStoreRuntimeConfig,
  fetchImplementation: PostgrestFetch = globalThis.fetch,
): SyncStore {
  switch (config.syncStore.kind) {
    case 'unavailable':
      return new UnavailableSyncStore();
    case 'supabase_postgrest':
      return new SupabaseSyncStore({
        rpc: new PostgrestRpcClient({
          fetch: fetchImplementation,
          publishableKey: config.supabasePublishableKey,
          restUrl: config.syncStore.restUrl,
        }),
      });
  }
}

/**
 * The session check for a server whose sync store is off. Built-in AI, billing, Garmin and
 * the other signed-in routes stay on then, so a signed-out or banned account must still be
 * refused. The Data API shares the sign-in server's origin (see parseSyncStoreConfig).
 */
export function createSessionCheck(
  config: Pick<SakerApiConfig, 'authIssuer' | 'supabasePublishableKey'>,
  fetchImplementation: PostgrestFetch = globalThis.fetch,
): PostgrestSemanticStore {
  return new PostgrestSemanticStore(
    new PostgrestRpcClient({
      fetch: fetchImplementation,
      publishableKey: config.supabasePublishableKey,
      restUrl: new URL('/rest/v1/', config.authIssuer),
    }),
  );
}
