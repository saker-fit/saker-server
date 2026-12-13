import { SupabaseAuthVerifier } from './auth.js';
import type { LoadedSakerApiConfig } from './config.js';
import { createConfiguredSyncStore } from './runtime-store.js';
import { createPostgrestPublicationStore } from './postgrest-publication-store.js';
import { createPostgrestFederationStore } from './postgrest-federation-store.js';
import { buildSyntheticFederationApp } from './synthetic-federation-app.js';

/** Separate synthetic executable only. Ordinary index never calls this. The
 * owned runner verifies both physical deployments before admitting traffic. */
export async function buildSyntheticFederationRuntime(
  config: LoadedSakerApiConfig,
  options: {
    readonly peerOrigins: readonly [string, string];
    readonly publicationExecutorToken: string;
    readonly federationExecutorToken: string;
    readonly fetch?: typeof globalThis.fetch;
  },
) {
  if (config.syncStore.kind !== 'supabase_postgrest')
    throw new Error('synthetic_federation_configuration_rejected');
  const ownedConfig: LoadedSakerApiConfig = {
    ...config,
    canonicalOrigin: new URL(config.canonicalOrigin.href),
    apiBaseUri: new URL(config.apiBaseUri.href),
    authIssuer: new URL(config.authIssuer.href),
    syncCanarySubjects: [...config.syncCanarySubjects],
    syncStore: {
      kind: 'supabase_postgrest',
      restUrl: new URL(config.syncStore.restUrl.href),
    },
  };
  const home = {
    restUrl: new URL(config.syncStore.restUrl.href),
    publishableKey: config.supabasePublishableKey,
    fetch: options.fetch ?? globalThis.fetch,
  };
  const publicationStore = createPostgrestPublicationStore({
    ...home,
    executorToken: options.publicationExecutorToken,
  });
  const cards = publicationStore.cards;
  if (cards === undefined)
    throw new Error('synthetic_federation_configuration_rejected');
  return buildSyntheticFederationApp({
    config: ownedConfig,
    authVerifier: new SupabaseAuthVerifier(ownedConfig, { fetch: home.fetch }),
    store: createConfiguredSyncStore(ownedConfig, home.fetch),
    publicationStore: Object.assign(publicationStore, { cards }),
    federationStore: createPostgrestFederationStore({
      ...home,
      executorToken: options.federationExecutorToken,
    }),
    peerOrigins: options.peerOrigins,
    logger: false,
  });
}
