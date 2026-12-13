import type { LoadedSakerApiConfig } from './config.js';
import type { PostgrestFetch } from './postgrest-rpc.js';
import { createPostgrestPublicationStore } from './postgrest-publication-store.js';
import type { PublicationStore } from './publication-store.js';

/** Explicit disposable package composition. The owned parent attests resources
 * before starting this process; this guard additionally refuses remote targets,
 * split origins, canaries and ambient executor credentials. No operator store
 * or federation delivery is enabled, and ordinary startup remains dark. */
export function createLocalPublicationStore(
  config: LoadedSakerApiConfig,
  environment: NodeJS.ProcessEnv = process.env,
  fetchImplementation: PostgrestFetch = globalThis.fetch,
): PublicationStore | undefined {
  const mode = environment.SAKER_LOCAL_PUBLICATION_RUNTIME;
  const token = environment.SAKER_LOCAL_PUBLICATION_EXECUTOR_TOKEN;
  if (mode === undefined && token === undefined) return undefined;
  const origin = config.canonicalOrigin.origin;
  const port = Number(config.canonicalOrigin.port);
  if (
    mode !== 'disposable-synthetic-v1' ||
    token === undefined ||
    config.canonicalOrigin.protocol !== 'http:' ||
    config.canonicalOrigin.hostname !== '127.0.0.1' ||
    port < 57000 ||
    port > 59999 ||
    config.apiBaseUri.toString().replace(/\/$/, '') !== origin + '/api/v1' ||
    config.authIssuer.toString().replace(/\/$/, '') !== origin + '/auth/v1' ||
    config.syncStore.kind !== 'supabase_postgrest' ||
    config.syncStore.restUrl.toString().replace(/\/$/, '') !==
      origin + '/rest/v1' ||
    config.syncCanarySubjects.length !== 0 ||
    config.trustedProxyAddresses !== false
  ) {
    throw new Error('local_publication_configuration_rejected');
  }
  return createPostgrestPublicationStore({
    restUrl: config.syncStore.restUrl,
    publishableKey: config.supabasePublishableKey,
    executorToken: token,
    fetch: fetchImplementation,
  });
}
