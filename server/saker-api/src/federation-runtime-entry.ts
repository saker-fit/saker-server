import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { LoadedSakerApiConfig } from './config.js';
import { loadConfig } from './config.js';
import { FederationDeliverySupervisor } from './federation-delivery-supervisor.js';
import { FederationDeliveryWorker } from './federation-delivery-worker.js';
import { createFederationPublicFetch } from './federation-public-fetch.js';
import { createFederationPublicTransport } from './federation-public-transport.js';
import {
  FederationRuntime,
  deriveFederationActorKey,
} from './federation-runtime.js';
import { createPostgrestFederationDeliveryStore } from './postgrest-federation-delivery-store.js';
import { createPostgrestFederationRuntimeStore } from './postgrest-federation-runtime-store.js';
import { maximumPublicationMediaBytes } from './publication-review.js';

/** The explicit operator setting. Absent, empty and `off` all mean off; anything
 * else that is not exactly this value refuses to start, so a typo can neither turn
 * federation on nor silently leave an operator believing it is on. */
export const publicFederationEnabledValue = 'enabled-v1';
export interface PublicFederationSettings {
  readonly canonicalOrigin: string;
  readonly instanceId: string;
  readonly restUrl: URL;
  readonly publishableKey: string;
  readonly executorToken: string;
  readonly dispatchToken: string;
  readonly seedFile: string;
}
export function publicFederationSettings(
  config: LoadedSakerApiConfig,
  environment: NodeJS.ProcessEnv = process.env,
): PublicFederationSettings | undefined {
  const value = environment.SAKER_PUBLIC_FEDERATION;
  if (value === undefined || value === '' || value === 'off') return undefined;
  if (value !== publicFederationEnabledValue)
    throw new Error('public_federation_setting_rejected');
  const origin = config.canonicalOrigin;
  if (
    origin.protocol !== 'https:' ||
    origin.port !== '' ||
    origin.href !== `${origin.origin}/` ||
    config.syncStore.kind !== 'supabase_postgrest'
  )
    throw new Error('public_federation_configuration_rejected');
  const required = (name: string): string => {
    const text = environment[name];
    if (text === undefined || text === '' || /\s/.test(text))
      throw new Error('public_federation_configuration_rejected');
    return text;
  };
  return Object.freeze({
    canonicalOrigin: origin.origin,
    instanceId: config.instanceId,
    restUrl: new URL(config.syncStore.restUrl.href),
    publishableKey: config.supabasePublishableKey,
    executorToken: required('SAKER_FEDERATION_EXECUTOR_TOKEN'),
    dispatchToken: required('SAKER_FEDERATION_DISPATCH_TOKEN'),
    seedFile: required('SAKER_FEDERATION_KEY_SEED_FILE'),
  });
}

/** 32 raw bytes, owner-only, generated once by the operator. */
export function readFederationKeySeed(path: string): Buffer {
  const stat = statSync(path);
  // Windows has no meaningful mode bits; the supported runtime is Linux.
  if (
    !stat.isFile() ||
    stat.size !== 32 ||
    (process.platform !== 'win32' && (stat.mode & 0o077) !== 0)
  )
    throw new Error('federation_key_seed_rejected');
  return readFileSync(path);
}

/** Runs key provisioning, discovery, rediscovery and delivery until stopped. It is
 * the only part of the server with public egress, and the only holder of the seed. */
export async function runPublicFederationDaemon(
  settings: PublicFederationSettings,
): Promise<() => Promise<void>> {
  const seed = readFederationKeySeed(settings.seedFile);
  const home = {
    restUrl: settings.restUrl,
    publishableKey: settings.publishableKey,
    fetch: globalThis.fetch,
    timeoutMilliseconds: 30_000,
  };
  const runtimeStore = createPostgrestFederationRuntimeStore({
    ...home,
    executorToken: settings.dispatchToken,
  });
  await runtimeStore.bind(settings.canonicalOrigin, settings.instanceId);
  const fetcher = createFederationPublicFetch();
  const mediaFetcher = createFederationPublicFetch({
    maximumBytes: maximumPublicationMediaBytes,
  });
  const runtime = new FederationRuntime({
    store: runtimeStore,
    fetcher,
    canonicalOrigin: settings.canonicalOrigin,
    seed,
    mediaFetcher,
  });
  const store = createPostgrestFederationDeliveryStore({
    ...home,
    executorToken: settings.dispatchToken,
  });
  const supervisor = new FederationDeliverySupervisor({
    store,
    newWorkerId: randomUUID,
    newWorker: (workerId) =>
      new FederationDeliveryWorker({
        workerId,
        origins: [],
        store,
        resolveKey: (job) => {
          const privateKey = deriveFederationActorKey(
            seed,
            job.actorUri.slice(job.actorUri.lastIndexOf('/') + 1),
            job.keyEpoch,
          );
          return Promise.resolve({
            actorUri: job.actorUri,
            keyOwner: job.actorUri,
            keyId: job.keyId,
            keyEpoch: job.keyEpoch,
            privateKey,
          });
        },
        prepareTransport: createFederationPublicTransport(fetcher),
        nowSeconds: () => Math.floor(Date.now() / 1000),
        nonce: () => randomBytes(24).toString('base64url'),
        cancellationPollMilliseconds: 250,
      }),
    onFailure: () => {
      process.stderr.write('public_federation_delivery_cycle_failed\n');
    },
  });
  supervisor.start();
  const controller = new AbortController();
  const loop = (async () => {
    while (!controller.signal.aborted) {
      try {
        await runtime.tick();
      } catch {
        process.stderr.write('public_federation_runtime_tick_failed\n');
      }
      await delay(2000, undefined, { signal: controller.signal }).catch(
        () => undefined,
      );
    }
  })();
  return async () => {
    controller.abort();
    await loop;
    await supervisor.stop();
  };
}

/** `node dist/src/federation-rotate-keys-index.js`. The delivery process must be
 * stopped: until it finishes, an actor's stored key and the seed can disagree. */
export async function rotatePublicFederationKeys(): Promise<void> {
  const settings = publicFederationSettings(loadConfig());
  if (settings === undefined) {
    process.stdout.write('public_federation_off\n');
    return;
  }
  const seed = readFederationKeySeed(settings.seedFile);
  const fetcher = createFederationPublicFetch();
  const counts = await new FederationRuntime({
    store: createPostgrestFederationRuntimeStore({
      restUrl: settings.restUrl,
      publishableKey: settings.publishableKey,
      executorToken: settings.dispatchToken,
      fetch: globalThis.fetch,
      timeoutMilliseconds: 30_000,
    }),
    fetcher,
    canonicalOrigin: settings.canonicalOrigin,
    seed,
  }).rotateKeys();
  process.stdout.write(`${JSON.stringify(counts)}\n`);
}

/** `node dist/src/federation-runtime-entry.js`. Exits successfully when the setting
 * is off, so the service can exist in a package without doing anything. */
export async function main(): Promise<void> {
  const settings = publicFederationSettings(loadConfig());
  if (settings === undefined) {
    process.stdout.write('public_federation_off\n');
    return;
  }
  const stop = await runPublicFederationDaemon(settings);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void stop().then(
        () => process.exit(0),
        () => process.exit(1),
      );
    });
  }
}
