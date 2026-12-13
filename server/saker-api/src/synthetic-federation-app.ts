import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from './app.js';
import type { SakerApiConfig } from './config.js';
import type { ActorCardStore } from './actor-card-store.js';
import type { PublicationStore } from './publication-store.js';
import type { FederationStore } from './federation-store.js';
import { registerFederationRoutes } from './federation-routes.js';
import { createLocalPrivateSyncAdmission } from './local-private-sync-runtime.js';

export interface BuildSyntheticFederationAppOptions extends Omit<
  BuildAppOptions,
  'publicationStore' | 'localPrivateSync'
> {
  readonly publicationStore: PublicationStore & {
    readonly cards: ActorCardStore;
  };
  readonly federationStore: FederationStore;
  /** Exact owned disposable gateways supplied by the runner after attestation. */
  readonly peerOrigins: readonly [string, string];
}
/** Every §2.2 RPC mapping must be present before the owned pair composes;
 * a partial store would otherwise surface as per-route 503s at runtime. */
export const syntheticFederationStoreMethods = Object.freeze([
  'currentConsent',
  'consent',
  'send',
  'peer',
  'receive',
  'discovery',
  'publish',
  'withdraw',
  'interact',
  'block',
  'rotateKey',
  'erase',
  'eraseStatus',
  'feed',
  'object',
  'notifications',
  'markNotifications',
  'publicationStatus',
  'publicationSource',
  'blocks',
  'collection',
  'publicObject',
  'defederate',
  'trustIssuer',
  'remoteReports',
  'refreshPeer',
  'issuer',
  'markIssuerVerified',
] as const);
function rejected(): never {
  throw new Error('synthetic_federation_configuration_rejected');
}
function methods(value: unknown, names: readonly string[]): boolean {
  if (value === null || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;
  return names.every((name) => typeof object[name] === 'function');
}
function gateway(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.origin === value &&
      parsed.href === `${value}/` &&
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      Number(parsed.port) >= 57000 &&
      Number(parsed.port) <= 59999
    );
  } catch {
    return false;
  }
}
function homePath(value: URL, origin: string, path: string): boolean {
  return value.href === origin + path || value.href === origin + path + '/';
}
function snapshot(
  config: SakerApiConfig,
  origins: readonly string[],
): SakerApiConfig {
  const origin = config.canonicalOrigin.origin;
  const rest = config.syncStore;
  if (
    !gateway(origin) ||
    config.canonicalOrigin.href !== origin + '/' ||
    !origins.includes(origin) ||
    origins.length !== 2 ||
    new Set(origins).size !== 2 ||
    !origins.every(gateway) ||
    config.host !== '127.0.0.1' ||
    !Number.isSafeInteger(config.port) ||
    !(config.port === 3000 || (config.port >= 57000 && config.port <= 59999)) ||
    !homePath(config.apiBaseUri, origin, '/api/v1') ||
    !homePath(config.authIssuer, origin, '/auth/v1') ||
    rest?.kind !== 'supabase_postgrest' ||
    !homePath(rest.restUrl, origin, '/rest/v1') ||
    config.syncCanarySubjects.length !== 0 ||
    config.trustedProxyAddresses !== false
  )
    rejected();
  // Freeze our own snapshot and clone mutable URL values; caller mutations must
  // not change this app's admitted home, peer pair or private-sync fingerprint.
  return Object.freeze({
    ...config,
    canonicalOrigin: new URL(config.canonicalOrigin.href),
    apiBaseUri: new URL(config.apiBaseUri.href),
    authIssuer: new URL(config.authIssuer.href),
    syncStore: Object.freeze({
      kind: 'supabase_postgrest' as const,
      restUrl: new URL(rest.restUrl.href),
    }),
    syncCanarySubjects: Object.freeze([]),
    trustedProxyAddresses: false,
    ...(config.accountSetup === undefined
      ? {}
      : { accountSetup: Object.freeze({ ...config.accountSetup }) }),
  });
}

/** Runner-only composition, never called by ordinary index or generic env
 * configuration. The caller supplies already attested disposable resources and
 * every collaborator explicitly. This does not grant actor consent, owner
 * identity, production/public deployment or complete federation capability.
 * It preserves the actual Saker/private/publication route graph and adds the
 * bounded synthetic routes before the caller starts listening. */
export async function buildSyntheticFederationApp(
  options: BuildSyntheticFederationAppOptions,
): Promise<FastifyInstance> {
  if (
    !methods(options.publicationStore, [
      'prepare',
      'putImage',
      'commit',
      'status',
    ]) ||
    !methods(options.publicationStore.cards, [
      'currentActorCard',
      'prepareActorCard',
      'commitActorCard',
      'actorCardStatus',
      'putActorCardImage',
      'withdrawActorCard',
      'readActorCard',
      'readActorCardAsset',
    ]) ||
    !methods(options.federationStore, syntheticFederationStoreMethods) ||
    !methods(options.store, [
      'isReady',
      'registerDevice',
      'push',
      'pull',
      'snapshot',
    ]) ||
    !methods(options.authVerifier, ['verifyBearerToken'])
  )
    rejected();
  const peerOrigins = Object.freeze(Array.from(options.peerOrigins));
  const config = snapshot(options.config, peerOrigins);
  const localPrivateSync = createLocalPrivateSyncAdmission(config, {
    SAKER_LOCAL_PRIVATE_SYNC_RUNTIME: 'disposable-synthetic-v1',
  });
  if (localPrivateSync === undefined) rejected();
  const app = await buildApp({ ...options, config, localPrivateSync });
  try {
    const first = peerOrigins[0],
      second = peerOrigins[1];
    if (first === undefined || second === undefined) rejected();
    registerFederationRoutes(
      app,
      options.federationStore,
      options.authVerifier,
      {
        canonicalOrigin: config.canonicalOrigin.origin,
        instanceId: config.instanceId,
        origins: [first, second],
        nowSeconds: () =>
          Math.floor((options.now?.() ?? new Date()).getTime() / 1000),
      },
    );
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
