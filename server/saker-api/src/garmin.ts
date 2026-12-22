// Garmin Connect runs on Saker Cloud only: Garmin's developer agreement covers the servers Saker
// itself runs, and its API material is not public. The community server ships this stand-in for
// the Saker Cloud module so the rest of the API builds unchanged. Garmin stays off here, its
// routes do not exist, and the app hides Garmin on servers other than Saker Cloud.
import type { FastifyInstance } from 'fastify';

import type { AuthVerifier } from './auth.js';

const unavailable = 'Garmin Connect is available on Saker Cloud only.';

export interface GarminSettings {
  readonly enabled: boolean;
}

/** Never created on a community server. */
export interface GarminRuntime {
  readonly communityServer: true;
}

interface GarminStore {
  readonly communityServer: true;
}

export function loadGarminSettings(
  env: NodeJS.ProcessEnv = process.env,
): GarminSettings {
  if (env.SAKER_GARMIN_ENABLED === 'true') throw new Error(unavailable);
  return Object.freeze({ enabled: false });
}

export function createPgGarminStore(
  _databaseUrl: string | undefined,
  _primaryIssuer?: URL,
): Promise<{ store: GarminStore; close: () => Promise<void> }> {
  return Promise.reject(new Error(unavailable));
}

export function createGarminRuntime(
  _settings: GarminSettings,
  _store: GarminStore,
  _fetch: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
): GarminRuntime {
  throw new Error(unavailable);
}

export function garminDaysLookup(_runtime: GarminRuntime) {
  return (
    _userId: string,
    _from: string,
    _to: string,
  ): Promise<Map<string, Set<string>>> =>
    Promise.resolve(new Map<string, Set<string>>());
}

/** No Garmin on a community server, so no activity has numbers from Garmin. */
export function garminFilledLookup(_runtime: GarminRuntime) {
  return (
    _userId: string,
    _activityIds: string[],
  ): Promise<Map<string, Set<string>>> =>
    Promise.resolve(new Map<string, Set<string>>());
}

export function registerGarminRoutes(
  _app: FastifyInstance,
  _runtime: GarminRuntime,
  _authVerifier: AuthVerifier,
): void {
  // No Garmin routes on a community server.
}
