import type { SakerApiConfig } from './config.js';

const marker = Symbol('local-private-sync');
export interface LocalPrivateSyncAdmission {
  readonly [marker]: true;
}
const admissions = new WeakMap<LocalPrivateSyncAdmission, string>();

/** Only the owned disposable harness supplies this mode after physical resource
 * attestation. This guard additionally confines HTTP/Auth/REST to one loopback
 * origin and refuses proxy or P6 canary configuration. It grants no user identity:
 * every request still verifies the owner bearer and uses the existing RLS RPCs. */
export function createLocalPrivateSyncAdmission(
  config: SakerApiConfig,
  environment: NodeJS.ProcessEnv = process.env,
): LocalPrivateSyncAdmission | undefined {
  const mode = environment.SAKER_LOCAL_PRIVATE_SYNC_RUNTIME;
  if (mode === undefined) return undefined;
  if (mode !== 'disposable-synthetic-v1' || !isLocal(config)) {
    throw new Error('local_private_sync_configuration_rejected');
  }
  const admission: LocalPrivateSyncAdmission = Object.freeze({
    [marker]: true as const,
  });
  admissions.set(admission, fingerprint(config));
  return admission;
}

export function admitsLocalPrivateSync(
  config: SakerApiConfig,
  admission?: LocalPrivateSyncAdmission,
): boolean {
  if (admission === undefined) return false;
  if (!isLocal(config) || admissions.get(admission) !== fingerprint(config)) {
    throw new Error('local_private_sync_admission_rejected');
  }
  return true;
}

function isLocal(config: SakerApiConfig): boolean {
  const origin = config.canonicalOrigin.origin;
  const port = Number(config.canonicalOrigin.port);
  return (
    config.host === '127.0.0.1' &&
    config.canonicalOrigin.protocol === 'http:' &&
    config.canonicalOrigin.hostname === '127.0.0.1' &&
    port >= 57000 &&
    port <= 59999 &&
    config.apiBaseUri.toString().replace(/\/$/, '') === origin + '/api/v1' &&
    config.authIssuer.toString().replace(/\/$/, '') === origin + '/auth/v1' &&
    config.syncStore?.kind === 'supabase_postgrest' &&
    config.syncStore.restUrl.toString().replace(/\/$/, '') ===
      origin + '/rest/v1' &&
    config.syncCanarySubjects.length === 0 &&
    config.trustedProxyAddresses === false
  );
}

function fingerprint(config: SakerApiConfig): string {
  return JSON.stringify([
    config.instanceId,
    config.canonicalOrigin.toString(),
    config.apiBaseUri.toString(),
    config.authIssuer.toString(),
    config.host,
    config.port,
    config.syncStore,
    config.authAudience,
    config.minimumClientVersion,
  ]);
}
