import {
  createFollowFederationWorker,
  createPgFollowFederationDatabase,
  loadFollowFederationSettings,
  type FollowFederationDatabase,
  type FollowFederationWorker,
  type UnverifiedWork,
} from './follow-federation.js';
import {
  createClubFederationWorker,
  type ClubFederationWorker,
} from './club-federation.js';
import { createLocalPrivateSyncAdmission } from './local-private-sync-runtime.js';
import { createLocalPublicationStore } from './local-publication-runtime.js';
import { PostgrestRpcClient } from './postgrest-rpc.js';
import { PostgrestSemanticStore } from './semantic.js';
import { createPostgrestProgressionStore } from './progression.js';
import { SupabaseAuthVerifier } from './auth.js';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createConfiguredSyncStore } from './runtime-store.js';
import { DelegatingAuthVerifier } from './delegation.js';
import { SemanticConnectStore } from './connect-store.js';
import {
  createPgPersonalKeyStore,
  personalKeysWanted,
  type PgPersonalKeyStore,
} from './personal-keys.js';
import { createDelegatedExecutor } from './connect-runtime.js';
import {
  FdcBrandedClient,
  createPgFoodCatalogStore,
  loadFoodCatalogSettings,
  type FoodCatalogRuntime,
} from './food-catalog.js';
import {
  OpenWeatherProvider,
  WeatherKitProvider,
  WeatherKitTokenSigner,
  loadWeatherProxySettings,
  type WeatherFetch,
  type WeatherProvider,
  type WeatherProxyRuntime,
} from './weather.js';
import {
  createBillingRuntime,
  createPgBillingStore,
  loadBillingSettings,
  type BillingRuntime,
} from './billing.js';
import {
  createGarminRuntime,
  createPgGarminStore,
  loadGarminSettings,
  type GarminRuntime,
} from './garmin.js';
import {
  createHostedAiRuntime,
  createPgHostedAiStore,
  loadHostedAiSettings,
  OperatorKeyAiStore,
  type HostedAiRuntime,
} from './hosted-ai.js';
import { registerFederationRoutes } from './federation-routes.js';
import { publicFederationSettings } from './federation-runtime-entry.js';
import { createPostgrestFederationStore } from './postgrest-federation-store.js';

const config = loadConfig();
const store = createConfiguredSyncStore(config);
const publicationStore = createLocalPublicationStore(config);
const localPrivateSync = createLocalPrivateSyncAdmission(config);
const delegated =
  config.delegation === undefined
    ? undefined
    : await createDelegatedExecutor(
        process.env.SAKER_SEMANTIC_DATABASE_URL,
        config.authIssuer,
      );
const primary = new SupabaseAuthVerifier(config);
// NUT-03b: off unless SAKER_FOOD_CATALOG_ENABLED=true. A missing catalog migration or an
// unsafe role leaves the API up without food_catalog_v1 (the app then uses Open Food Facts).
const foodCatalogSettings = loadFoodCatalogSettings(process.env);
let foodCatalogClose: (() => Promise<void>) | undefined;
let foodCatalog: FoodCatalogRuntime | undefined;
if (foodCatalogSettings.enabled) {
  try {
    const opened = await createPgFoodCatalogStore(
      process.env.SAKER_SEMANTIC_DATABASE_URL,
      config.authIssuer,
    );
    foodCatalogClose = opened.close;
    foodCatalog = {
      store: opened.store,
      ...(foodCatalogSettings.fdcApiKey === undefined
        ? {}
        : {
            fdc: new FdcBrandedClient(
              foodCatalogSettings.fdcApiKey,
              (input, init) => globalThis.fetch(input, init),
            ),
          }),
      ...(foodCatalogSettings.pack === undefined
        ? {}
        : { pack: foodCatalogSettings.pack }),
    };
  } catch {
    process.stderr.write('Food catalog unavailable; food_catalog_v1 is off.\n');
  }
}
// Cost plan 1-D: off unless SAKER_WEATHER_PROXY_ENABLED=true. A WeatherKit key that will not
// import leaves OpenWeatherMap alone; with no provider the route stays unregistered (404) and
// the app keeps its direct call.
// Self-hosted servers: following people on other servers (server/community).
// Wrong settings, a database that cannot be reached or a database role that
// is not the restricted one leave the API up without follow_federation_v1.
let followFederationDatabase: FollowFederationDatabase | undefined;
let followFederation: FollowFederationWorker | undefined;
// Clubs across servers ride on the same settings and database role. On unless
// SAKER_CLUB_FEDERATION_ENABLED=false; the database's own switch
// (saker_fed.settings clubs_enabled) also turns it off.
let clubFederation: ClubFederationWorker | undefined;
let clubFederationOrigin: string | undefined;
try {
  const followFederationSettings = loadFollowFederationSettings(process.env);
  if (followFederationSettings !== undefined) {
    followFederationDatabase = await createPgFollowFederationDatabase(
      process.env.SAKER_SEMANTIC_DATABASE_URL,
    );
    followFederation = createFollowFederationWorker(followFederationSettings, {
      database: followFederationDatabase,
      log: (message) => process.stderr.write(`${message}\n`),
    });
    const clubFlag = process.env.SAKER_CLUB_FEDERATION_ENABLED;
    if (clubFlag !== undefined && clubFlag !== 'true' && clubFlag !== 'false')
      throw new Error('SAKER_CLUB_FEDERATION_ENABLED must be true or false.');
    if (clubFlag !== 'false') {
      clubFederation = createClubFederationWorker(followFederationSettings, {
        database: followFederationDatabase,
        log: (message) => process.stderr.write(`${message}\n`),
      });
      clubFederationOrigin = followFederationSettings.origin;
    }
  }
} catch (error) {
  process.stderr.write(
    `Following across servers is off: ${error instanceof Error ? error.message : 'error'}\n`,
  );
}
const federationCheck = (request: UnverifiedWork): void => {
  followFederation?.checkNow(request);
};
const weatherSettings = loadWeatherProxySettings(process.env);
let weather: WeatherProxyRuntime | undefined;
if (weatherSettings.enabled) {
  const providers: WeatherProvider[] = [];
  const weatherFetch: WeatherFetch = (input, init) =>
    globalThis.fetch(input, init);
  if (weatherSettings.weatherKit !== undefined) {
    try {
      providers.push(
        new WeatherKitProvider(
          await WeatherKitTokenSigner.create(weatherSettings.weatherKit),
          weatherFetch,
        ),
      );
    } catch {
      process.stderr.write('WeatherKit key unusable; WeatherKit is off.\n');
    }
  }
  if (weatherSettings.openWeatherApiKey !== undefined)
    providers.push(
      new OpenWeatherProvider(weatherSettings.openWeatherApiKey, weatherFetch),
    );
  if (providers.length === 0)
    process.stderr.write(
      'No weather provider configured; weather proxy is off.\n',
    );
  else
    weather = {
      providers,
      weatherKitHourlyBudget: weatherSettings.weatherKitHourlyBudget,
      openWeatherHourlyBudget: weatherSettings.openWeatherHourlyBudget,
    };
}
// ADR-0009: off unless SAKER_BILLING_ENABLED=true. When it is on, malformed RevenueCat
// settings or a billing database without migration 20261121100000 stop startup, so a
// misconfigured deploy fails its health check instead of dropping webhooks.
const billingSettings = loadBillingSettings(process.env);
let billingClose: (() => Promise<void>) | undefined;
let billing: BillingRuntime | undefined;
if (billingSettings.enabled) {
  const opened = await createPgBillingStore(
    process.env.SAKER_SEMANTIC_DATABASE_URL,
    config.authIssuer,
  );
  billingClose = opened.close;
  billing = createBillingRuntime(billingSettings, opened.store, (input, init) =>
    globalThis.fetch(input, init),
  );
}
// Garmin Connect: off unless SAKER_GARMIN_ENABLED=true. When it is on, missing Garmin secrets or
// a database without migration 20261220100000 stop startup.
const garminSettings = loadGarminSettings(process.env);
let garminClose: (() => Promise<void>) | undefined;
let garmin: GarminRuntime | undefined;
if (garminSettings.enabled) {
  const opened = await createPgGarminStore(
    process.env.SAKER_SEMANTIC_DATABASE_URL,
    config.authIssuer,
  );
  garminClose = opened.close;
  garmin = createGarminRuntime(garminSettings, opened.store, (input, init) =>
    globalThis.fetch(input, init),
  );
}
// ADR-0009: off unless SAKER_HOSTED_AI_ENABLED=true. When it is on, a missing or malformed
// ANTHROPIC_API_KEY or SAKER_AI_DAILY_BUDGET_USD, billing being off (no isPro), or a ledger
// database without migration 20261121110000 stops startup.
const hostedAiSettings = loadHostedAiSettings(process.env);
let hostedAiClose: (() => Promise<void>) | undefined;
let hostedAi: HostedAiRuntime | undefined;
if (hostedAiSettings.enabled && hostedAiSettings.operatorKey === true) {
  // A self-hosted server with its operator's own Anthropic key or own model: no billing, no
  // ledger database, and the daily budget is counted in memory.
  hostedAi = createHostedAiRuntime(
    hostedAiSettings,
    new OperatorKeyAiStore(),
    (input, init) => globalThis.fetch(input, init),
  );
} else if (hostedAiSettings.enabled) {
  if (billing === undefined)
    throw new Error(
      'SAKER_HOSTED_AI_ENABLED requires SAKER_BILLING_ENABLED=true.',
    );
  const opened = await createPgHostedAiStore(
    process.env.SAKER_SEMANTIC_DATABASE_URL,
    config.authIssuer,
  );
  hostedAiClose = opened.close;
  hostedAi = createHostedAiRuntime(
    hostedAiSettings,
    opened.store,
    (input, init) => globalThis.fetch(input, init),
  );
}
// Personal access keys: on wherever the restricted database is set up. A database without
// migration 20261223110000 leaves the API up without personal_keys_v1.
let personalKeysClose: (() => Promise<void>) | undefined;
let personalKeys: PgPersonalKeyStore | undefined;
if (personalKeysWanted(process.env)) {
  try {
    const opened = await createPgPersonalKeyStore(
      process.env.SAKER_SEMANTIC_DATABASE_URL,
      config.authIssuer,
    );
    personalKeysClose = opened.close;
    personalKeys = opened.store;
  } catch {
    process.stderr.write(
      'Personal keys unavailable; personal_keys_v1 is off.\n',
    );
  }
}
const rpc =
  config.syncStore.kind === 'supabase_postgrest'
    ? new PostgrestRpcClient({
        fetch: globalThis.fetch,
        publishableKey: config.supabasePublishableKey,
        restUrl: config.syncStore.restUrl,
      })
    : undefined;
const semantic =
  rpc === undefined
    ? undefined
    : new SemanticConnectStore(
        new PostgrestSemanticStore(rpc),
        rpc,
        delegated?.executor,
      );
// PROG-04: off unless SAKER_PROGRESSION_ENABLED=true. A database without the
// progression RPCs answers 501 progression_unavailable instead of retrying.
const progressionStore =
  config.progressionEnabled === true &&
  config.syncStore.kind === 'supabase_postgrest'
    ? createPostgrestProgressionStore({
        fetch: globalThis.fetch,
        publishableKey: config.supabasePublishableKey,
        restUrl: config.syncStore.restUrl,
      })
    : undefined;
const app = await buildApp({
  authVerifier:
    config.delegation === undefined
      ? primary
      : new DelegatingAuthVerifier(
          primary,
          config.delegation,
          config.authIssuer.toString().replace(/\/$/, ''),
        ),
  config,
  ...(localPrivateSync === undefined ? {} : { localPrivateSync }),
  ...(publicationStore === undefined ? {} : { publicationStore }),
  ...(foodCatalog === undefined ? {} : { foodCatalog }),
  ...(personalKeys === undefined ? {} : { personalKeys }),
  ...(weather === undefined ? {} : { weather }),
  ...(billing === undefined ? {} : { billing }),
  ...(garmin === undefined ? {} : { garmin }),
  ...(hostedAi === undefined ? {} : { hostedAi }),
  ...(followFederationDatabase === undefined || followFederation === undefined
    ? {}
    : {
        followFederation: true,
        followFederationGateway: followFederationDatabase,
        followFederationCheckNow: (request: UnverifiedWork) => {
          federationCheck(request);
        },
        followFederationFetchPost:
          followFederation.fetchPost.bind(followFederation),
        ...(clubFederation === undefined || clubFederationOrigin === undefined
          ? {}
          : { clubFederationWorker: clubFederation, clubFederationOrigin }),
      }),
  ...(progressionStore === undefined ? {} : { progressionStore }),
  logger: {
    level: normalizedLogLevel(process.env.SAKER_LOG_LEVEL),
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.apikey',
        'req.body',
        'request.headers.authorization',
        'request.headers.apikey',
        'request.body',
        'response.body',
        'res.body',
        'err.body',
        'err.cause',
        'err.details',
        'err.hint',
        '*.access_token',
        '*.accessToken',
        '*.authorization',
        '*.apikey',
        '*.body',
        '*.cause',
        '*.details',
        '*.hint',
        '*.payload',
        '*.record',
        '*.refresh_token',
        '*.response',
        '*.server_record',
        '*.token',
      ],
      censor: '[REDACTED]',
    },
  },
  store,
  ...(semantic === undefined
    ? {}
    : { semanticStore: semantic, connectStore: semantic }),
});
// Off unless the operator set SAKER_PUBLIC_FEDERATION exactly. Absent, this server
// registers no federation route at all, as before.
const federation = publicFederationSettings(config);
if (federation !== undefined) {
  registerFederationRoutes(
    app,
    createPostgrestFederationStore({
      restUrl: federation.restUrl,
      publishableKey: federation.publishableKey,
      fetch: globalThis.fetch,
      executorToken: federation.executorToken,
    }),
    primary,
    {
      canonicalOrigin: federation.canonicalOrigin,
      instanceId: federation.instanceId,
      origins: [],
    },
  );
}
app.addHook('onClose', async () => {
  await delegated?.close();
  await foodCatalogClose?.();
  await billingClose?.();
  await garminClose?.();
  await hostedAiClose?.();
  await personalKeysClose?.();
});

app.addHook('onClose', async () => {
  followFederation?.stop();
  clubFederation?.stop();
  await followFederationDatabase?.close();
});

await app.listen({ host: config.host, port: config.port });
followFederation?.start();
clubFederation?.start();

function normalizedLogLevel(value: string | undefined): string {
  const normalized = value?.trim();
  return normalized === undefined || normalized.length === 0
    ? 'info'
    : normalized;
}
