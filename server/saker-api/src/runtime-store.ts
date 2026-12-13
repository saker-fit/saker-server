import type { SyncStoreConfig } from './config.js';
import { PostgrestRpcClient, type PostgrestFetch } from './postgrest-rpc.js';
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
