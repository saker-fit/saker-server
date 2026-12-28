import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import {
  SignJWT,
  decodeJwt,
  decodeProtectedHeader,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  jwtVerify,
} from 'jose';
import { buildApp } from '../src/app.js';
import { SupabaseAuthVerifier } from '../src/auth.js';
import type { SakerApiConfig } from '../src/config.js';
import { HourlyBudget } from '../src/load-limits.js';
import { UnavailableSyncStore } from '../src/store.js';
import {
  OpenWeatherProvider,
  WeatherKitProvider,
  WeatherKitTokenSigner,
  WeatherProxyService,
  appleWeatherLegalUrl,
  loadWeatherProxySettings,
  normalizeOpenWeather,
  normalizeWeatherKit,
  parseWeatherQuery,
  placeZone,
  roundCoordinate,
  timezoneOffsetSeconds,
  weatherKitCondition,
  type WeatherFetch,
  type WeatherKitCredentials,
  type WeatherProxyRuntime,
  type WeatherResponse,
} from '../src/weather.js';

const owner = '11111111-2222-4333-8444-555555555555';
const issuer = 'https://project.supabase.co/auth/v1';
const owmKey = 'abcdef0123456789abcdef0123456789';
const config: SakerApiConfig = {
  apiBaseUri: new URL('https://saker.test/api/v1'),
  canonicalOrigin: new URL('https://saker.test'),
  authIssuer: new URL(issuer),
  authAudience: 'authenticated',
  host: '127.0.0.1',
  port: 3000,
  instanceId: '99999999-8888-4777-8666-555555555555',
  minimumClientVersion: 1,
  supabasePublishableKey: 'sb_publishable_test',
  syncCanarySubjects: [owner],
  trustedProxyAddresses: false,
};
const authPair = await generateKeyPair('ES256');
const authJwk = await exportJWK(authPair.publicKey);
const verifier = new SupabaseAuthVerifier(config, {
  fetch: () =>
    Promise.resolve(
      Response.json({ keys: [{ ...authJwk, kid: 'test', alg: 'ES256' }] }),
    ),
});
async function bearer(claims: Record<string, unknown> = {}): Promise<string> {
  const jwt = await new SignJWT({
    role: 'authenticated',
    is_anonymous: false,
    ...claims,
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'test' })
    .setSubject(owner)
    .setIssuer(issuer)
    .setAudience('authenticated')
    .setExpirationTime('5m')
    .sign(authPair.privateKey);
  return 'Bearer ' + jwt;
}

const weatherKitPair = await generateKeyPair('ES256', { extractable: true });
const weatherKitPem = await exportPKCS8(weatherKitPair.privateKey);
const credentials: WeatherKitCredentials = {
  teamId: 'TEAM123456',
  keyId: 'KEY1234567',
  serviceId: 'fit.saker.weatherkit-client',
  privateKeyPem: weatherKitPem,
};

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'),
  ) as unknown;
const weatherKitBody = fixture('weatherkit-phoenix.json');
const openWeatherBody = fixture('openweathermap-phoenix.json');
const fixtureNow = Date.parse('2026-07-15T21:00:00Z');
const phoenix = { lat: 33.25, lon: -111.64, lang: 'en' };

interface Upstream {
  calls: { url: string; headers: Record<string, string>; redirect: string }[];
  weatherKit: 'ok' | 'fail' | 'unauthorized' | 'huge';
  openWeather: 'ok' | 'fail';
}

function upstream(state: Partial<Upstream> = {}): Upstream & {
  fetch: WeatherFetch;
} {
  const record: Upstream = {
    calls: [],
    weatherKit: state.weatherKit ?? 'ok',
    openWeather: state.openWeather ?? 'ok',
  };
  const fetch: WeatherFetch = (input, init) => {
    record.calls.push({
      url: input,
      headers: init.headers,
      redirect: init.redirect,
    });
    if (input.startsWith('https://weatherkit.apple.com/')) {
      if (record.weatherKit === 'unauthorized')
        return Promise.resolve(new Response('{}', { status: 401 }));
      if (record.weatherKit === 'fail')
        return Promise.reject(new TypeError('network down'));
      if (record.weatherKit === 'huge')
        return Promise.resolve(
          new Response('x'.repeat(3 * 1024 * 1024), {
            headers: { 'content-type': 'application/json' },
          }),
        );
      return Promise.resolve(Response.json(weatherKitBody));
    }
    if (input.startsWith('https://api.openweathermap.org/')) {
      if (record.openWeather === 'fail')
        return Promise.resolve(
          new Response(`{"cod":500,"message":"bad ${owmKey}"}`, {
            status: 500,
          }),
        );
      return Promise.resolve(Response.json(openWeatherBody));
    }
    return Promise.reject(new Error('unexpected host'));
  };
  return Object.assign(record, { fetch });
}

async function runtime(
  fetch: WeatherFetch,
  extra: Partial<WeatherProxyRuntime> & { clock?: { now: number } } = {},
): Promise<WeatherProxyRuntime> {
  const clock = extra.clock ?? { now: fixtureNow };
  const now = () => clock.now;
  const signer = await WeatherKitTokenSigner.create(credentials, now);
  const rest: Partial<WeatherProxyRuntime> & { clock?: unknown } = {
    ...extra,
  };
  delete rest.clock;
  return {
    providers: [
      new WeatherKitProvider(signer, fetch, now),
      new OpenWeatherProvider(owmKey, fetch),
    ],
    now,
    ...rest,
  };
}

function logCollector(): { lines: string[]; stream: Writable } {
  const lines: string[] = [];
  return {
    lines,
    stream: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(chunk.toString('utf8'));
        callback();
      },
    }),
  };
}

async function appWith(weather?: WeatherProxyRuntime, stream?: Writable) {
  const app = await buildApp({
    config,
    authVerifier: verifier,
    store: new UnavailableSyncStore(),
    ...(weather === undefined ? {} : { weather }),
    ...(stream === undefined
      ? {}
      : { logger: { level: 'warn', stream } as const }),
  });
  return app;
}

const weatherUrl = '/api/v1/weather?lat=33.2549&lon=-111.6371&units=metric';

void test('disabled: the weather route is not registered (404)', async (t) => {
  const app = await appWith();
  t.after(() => app.close());
  const response = await app.inject({
    url: weatherUrl,
    headers: { authorization: await bearer() },
  });
  assert.equal(response.statusCode, 404);
  assert.equal(
    response.json<{ error: { code: string } }>().error.code,
    'route_not_found',
  );
});

void test('settings: off by default, validated, never echo values', () => {
  assert.equal(loadWeatherProxySettings({}).enabled, false);
  assert.equal(
    loadWeatherProxySettings({ SAKER_WEATHER_PROXY_ENABLED: 'false' }).enabled,
    false,
  );
  assert.throws(
    () => loadWeatherProxySettings({ SAKER_WEATHER_PROXY_ENABLED: 'yes' }),
    /must be true or false/,
  );
  const both = loadWeatherProxySettings({
    SAKER_WEATHER_PROXY_ENABLED: 'true',
    WEATHERKIT_TEAM_ID: credentials.teamId,
    WEATHERKIT_KEY_ID: credentials.keyId,
    WEATHERKIT_SERVICE_ID: credentials.serviceId,
    WEATHERKIT_PRIVATE_KEY: weatherKitPem.replace(/\n/g, '\\n'),
    OWM_API_KEY: owmKey,
  });
  assert.equal(both.enabled, true);
  assert.equal(both.weatherKit?.privateKeyPem, weatherKitPem.trim());
  assert.equal(both.openWeatherApiKey, owmKey);
  assert.equal(both.weatherKitHourlyBudget, 600);
  assert.equal(both.openWeatherHourlyBudget, 40);
  const secret = 'SECRET-VALUE-not-a-key!';
  for (const env of [
    { OWM_API_KEY: secret },
    { WEATHERKIT_TEAM_ID: secret },
    {
      WEATHERKIT_TEAM_ID: credentials.teamId,
      WEATHERKIT_KEY_ID: credentials.keyId,
      WEATHERKIT_SERVICE_ID: credentials.serviceId,
      WEATHERKIT_PRIVATE_KEY: secret,
    },
    { SAKER_WEATHER_OWM_HOURLY_BUDGET: secret },
  ]) {
    assert.throws(
      () =>
        loadWeatherProxySettings({
          SAKER_WEATHER_PROXY_ENABLED: 'true',
          ...env,
        }),
      (error: Error) => !error.message.includes(secret),
    );
  }
});

void test('unauthenticated 401, external and delegated tokens 403', async (t) => {
  const calls = upstream();
  const app = await appWith(await runtime(calls.fetch));
  t.after(() => app.close());
  assert.equal((await app.inject({ url: weatherUrl })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        url: weatherUrl,
        headers: { authorization: 'Bearer not-a-jwt' },
      })
    ).statusCode,
    401,
  );
  const external = await app.inject({
    url: weatherUrl,
    headers: {
      authorization: await bearer({
        client_id: 'external',
        saker_scopes: ['profile:read'],
      }),
    },
  });
  assert.equal(external.statusCode, 403);
  assert.equal(calls.calls.length, 0);
});

void test('coordinates are rounded to two decimals for the cache key and the provider', async (t) => {
  assert.equal(roundCoordinate(33.2549), 33.25);
  assert.equal(roundCoordinate(-111.6371), -111.64);
  assert.equal(Object.is(roundCoordinate(-0.001), 0), true);
  assert.deepEqual(parseWeatherQuery({ lat: '33.2549', lon: '-111.6371' }), {
    lat: 33.25,
    lon: -111.64,
    lang: 'en',
  });
  assert.equal(
    parseWeatherQuery({ lat: '1', lon: '2', lang: 'es-MX' }).lang,
    'es',
  );
  for (const bad of [
    {},
    { lat: '33.25' },
    { lat: '91', lon: '0' },
    { lat: '0', lon: '181' },
    { lat: '1e2', lon: '0' },
    { lat: '0', lon: '0', units: 'imperial' },
    { lat: '0', lon: '0', lang: '../x' },
    { lat: '0', lon: '0', extra: '1' },
  ])
    assert.throws(() => parseWeatherQuery(bad), /malformed/);

  const calls = upstream();
  const app = await appWith(await runtime(calls.fetch));
  t.after(() => app.close());
  const first = await app.inject({
    url: weatherUrl,
    headers: { authorization: await bearer() },
  });
  assert.equal(first.statusCode, 200, first.body);
  const body = first.json<WeatherResponse>();
  assert.equal(body.lat, 33.25);
  assert.equal(body.lon, -111.64);
  assert.equal(first.headers['cache-control'], 'private, max-age=300');
  assert.equal(calls.calls.length, 1);
  const call = calls.calls[0];
  assert.ok(call !== undefined);
  assert.match(
    call.url,
    /^https:\/\/weatherkit\.apple\.com\/api\/v1\/weather\/en\/33\.25\/-111\.64\?/,
  );
  assert.ok(!call.url.includes('33.2549') && !call.url.includes('111.6371'));
  // A neighbour within the same ~1 km cell shares the entry.
  const neighbour = await app.inject({
    url: '/api/v1/weather?lat=33.2512&lon=-111.6449',
    headers: { authorization: await bearer() },
  });
  assert.equal(neighbour.statusCode, 200);
  assert.equal(neighbour.json<WeatherResponse>().cached, true);
  assert.equal(calls.calls.length, 1);
});

void test('a cache hit makes no upstream call; the entry refreshes after 30 minutes', async () => {
  const calls = upstream();
  const clock = { now: fixtureNow };
  const service = new WeatherProxyService(
    await runtime(calls.fetch, { clock }),
  );
  const first = await service.get(phoenix, 'a');
  assert.equal(first.cached, false);
  assert.equal(first.provider, 'weatherkit');
  clock.now += 29 * 60 * 1000;
  const hit = await service.get(phoenix, 'a');
  assert.equal(hit.cached, true);
  assert.equal(hit.stale, false);
  assert.equal(calls.calls.length, 1);
  clock.now += 2 * 60 * 1000;
  const refreshed = await service.get(phoenix, 'a');
  assert.equal(refreshed.cached, false);
  assert.equal(calls.calls.length, 2);
  // Concurrent misses for one place share a single upstream call.
  const other = { lat: 40.71, lon: -74, lang: 'en' };
  await Promise.all([
    service.get(other, 'a'),
    service.get(other, 'a'),
    service.get(other, 'a'),
  ]);
  assert.equal(calls.calls.length, 3);
});

void test('WeatherKit failure falls back to OpenWeatherMap', async (t) => {
  for (const mode of ['fail', 'unauthorized', 'huge'] as const) {
    const calls = upstream({ weatherKit: mode });
    const app = await appWith(await runtime(calls.fetch));
    t.after(() => app.close());
    const response = await app.inject({
      url: weatherUrl,
      headers: { authorization: await bearer() },
    });
    assert.equal(response.statusCode, 200, mode);
    const body = response.json<WeatherResponse>();
    assert.equal(body.provider, 'openweathermap', mode);
    assert.deepEqual(body.attribution, {
      provider_name: 'OpenWeather',
      url: 'https://openweathermap.org/',
    });
    assert.equal(calls.calls.length, 2, mode);
    for (const call of calls.calls) assert.equal(call.redirect, 'error');
    const owm = new URL(calls.calls[1]?.url ?? '');
    assert.equal(owm.searchParams.get('lat'), '33.25');
    assert.equal(owm.searchParams.get('lon'), '-111.64');
    assert.equal(owm.searchParams.get('units'), 'metric');
  }
});

void test('both providers failing serve stale cache, else a clear 503', async () => {
  const calls = upstream();
  const clock = { now: fixtureNow };
  const service = new WeatherProxyService(
    await runtime(calls.fetch, { clock }),
  );
  await service.get(phoenix, 'a');
  calls.weatherKit = 'fail';
  calls.openWeather = 'fail';
  clock.now += 45 * 60 * 1000;
  const stale = await service.get(phoenix, 'a');
  assert.equal(stale.stale, true);
  assert.equal(stale.cached, true);
  assert.equal(stale.provider, 'weatherkit');
  clock.now += 6 * 60 * 60 * 1000;
  await assert.rejects(service.get(phoenix, 'a'), (error: unknown) => {
    const apiError = error as {
      statusCode: number;
      code: string;
      options: { retryAfterSeconds?: number };
    };
    return (
      apiError.statusCode === 503 &&
      apiError.code === 'weather_unavailable' &&
      (apiError.options.retryAfterSeconds ?? 0) >= 30
    );
  });
});

void test('an exhausted hourly budget stops upstream calls: stale cache or 503', async (t) => {
  const calls = upstream();
  const clock = { now: fixtureNow };
  const now = () => clock.now;
  const weather = await runtime(calls.fetch, {
    clock,
    budgets: {
      weatherkit: new HourlyBudget(1, now),
      openweathermap: new HourlyBudget(1, now),
    },
  });
  const service = new WeatherProxyService(weather);
  await service.get(phoenix, 'a');
  // WeatherKit's budget is spent, so the next place goes straight to OpenWeatherMap.
  const second = await service.get({ lat: 40.71, lon: -74, lang: 'en' }, 'a');
  assert.equal(second.provider, 'openweathermap');
  assert.equal(calls.calls.length, 2);
  // Both budgets are spent: a new place gets 503, a known one its stale entry.
  await assert.rejects(
    service.get({ lat: 51.5, lon: -0.12, lang: 'en' }, 'a'),
    {
      statusCode: 503,
    },
  );
  clock.now += 31 * 60 * 1000;
  const stale = await service.get(phoenix, 'a');
  assert.equal(stale.stale, true);
  assert.equal(calls.calls.length, 2);

  const app = await appWith(weather);
  t.after(() => app.close());
  const response = await app.inject({
    url: '/api/v1/weather?lat=-33.87&lon=151.21',
    headers: { authorization: await bearer() },
  });
  assert.equal(response.statusCode, 503);
  assert.ok(Number(response.headers['retry-after']) >= 30);
  assert.equal(
    response.json<{ error: { code: string } }>().error.code,
    'weather_unavailable',
  );
});

void test('the WeatherKit developer token is cached, then refreshed before expiry', async () => {
  const clock = { now: fixtureNow };
  const signer = await WeatherKitTokenSigner.create(
    credentials,
    () => clock.now,
  );
  const first = await signer.token();
  assert.deepEqual(decodeProtectedHeader(first), {
    alg: 'ES256',
    kid: 'KEY1234567',
    id: 'TEAM123456.fit.saker.weatherkit-client',
  });
  const claims = decodeJwt(first);
  assert.equal(claims.iss, 'TEAM123456');
  assert.equal(claims.sub, 'fit.saker.weatherkit-client');
  assert.equal(claims.iat, fixtureNow / 1000);
  assert.equal(claims.exp, fixtureNow / 1000 + 3600);
  await jwtVerify(first, weatherKitPair.publicKey, {
    currentDate: new Date(fixtureNow),
  });
  clock.now += 54 * 60 * 1000;
  assert.equal(await signer.token(), first);
  clock.now += 2 * 60 * 1000;
  const second = await signer.token();
  assert.notEqual(second, first);
  assert.equal(decodeJwt(second).exp, clock.now / 1000 + 3600);
  signer.invalidate();
  assert.notEqual(await signer.token(), second);
  await assert.rejects(
    WeatherKitTokenSigner.create({ ...credentials, privateKeyPem: 'nope' }),
    (error: Error) => !error.message.includes('nope'),
  );

  // The provider sends it as a bearer and signs one token for many calls.
  const calls = upstream();
  const service = new WeatherProxyService(
    await runtime(calls.fetch, { clock }),
  );
  await service.get(phoenix, 'a');
  await service.get({ lat: 40.71, lon: -74, lang: 'en' }, 'a');
  const tokens = calls.calls.map((call) => call.headers.authorization);
  assert.equal(tokens.length, 2);
  assert.match(tokens[0] ?? '', /^Bearer ey/);
  assert.equal(tokens[0], tokens[1]);
});

void test('keys, tokens and exact coordinates never reach logs or responses', async (t) => {
  const logs = logCollector();
  const calls = upstream({ weatherKit: 'unauthorized', openWeather: 'fail' });
  const app = await appWith(await runtime(calls.fetch), logs.stream);
  t.after(() => app.close());
  const failed = await app.inject({
    url: weatherUrl,
    headers: { authorization: await bearer() },
  });
  assert.equal(failed.statusCode, 503);
  calls.weatherKit = 'ok';
  const ok = await app.inject({
    url: '/api/v1/weather?lat=40.7128&lon=-74.0060',
    headers: { authorization: await bearer() },
  });
  assert.equal(ok.statusCode, 200);
  const token = calls.calls
    .map((call) => call.headers.authorization)
    .find((value) => value !== undefined);
  assert.ok(token !== undefined);
  const text = [...logs.lines, failed.body, ok.body].join('\n');
  assert.ok(
    logs.lines.some((line) => line.includes('weather_upstream_failed')),
  );
  for (const secret of [
    owmKey,
    token.slice('Bearer '.length),
    'BEGIN PRIVATE KEY',
    weatherKitPem.split('\n')[1] ?? 'unused',
    '33.2549',
    '111.6371',
    '40.7128',
    'appid',
  ])
    assert.ok(!text.includes(secret), `leaked ${secret.slice(0, 12)}`);
});

void test('WeatherKit normalises onto the One Call subset the app parses', () => {
  const zone = placeZone(phoenix.lat, phoenix.lon);
  assert.deepEqual(zone, { timezone: 'America/Phoenix', countryCode: 'US' });
  assert.equal(timezoneOffsetSeconds('America/Phoenix', fixtureNow), -25200);
  assert.equal(timezoneOffsetSeconds('America/New_York', fixtureNow), -14400);
  const onecall = normalizeWeatherKit(
    weatherKitBody,
    phoenix,
    zone,
    fixtureNow,
  );
  assert.deepEqual(onecall.current, {
    dt: 1784149200,
    temp: 42.3,
    feels_like: 40.9,
    dew_point: 9.8,
    humidity: 14,
    uvi: 10,
    clouds: 12,
    visibility: 10000,
    wind_speed: 5,
    wind_gust: 10,
    wind_deg: 250,
    weather: [
      { id: 801, main: 'Clouds', description: 'few clouds', icon: '02d' },
    ],
    sunrise: 1784118660,
    sunset: 1784169540,
  });
  assert.equal(onecall.timezone, 'America/Phoenix');
  assert.equal(onecall.timezone_offset, -25200);
  assert.equal(onecall.hourly.length, 2);
  assert.deepEqual(onecall.hourly[1], {
    dt: 1784174400,
    temp: 31.4,
    feels_like: 33,
    dew_point: 16.9,
    humidity: 41,
    uvi: 0,
    clouds: 88,
    visibility: 8000,
    wind_speed: 7.5,
    wind_gust: 20,
    wind_deg: 135,
    pop: 0.62,
    rain: { '1h': 3.1 },
    weather: [
      {
        id: 211,
        main: 'Thunderstorm',
        description: 'thunderstorm',
        icon: '11n',
      },
    ],
  });
  assert.deepEqual(onecall.alerts, [
    {
      sender_name: 'National Weather Service',
      event: 'Excessive Heat Warning',
      start: 1784134800,
      end: 1784170800,
      description: 'Excessive Heat Warning for Southeast Valley/Queen Creek',
      tags: ['severe', 'likely', 'expected'],
    },
  ]);
  assert.deepEqual(weatherKitCondition('Snow', false), {
    id: 601,
    main: 'Snow',
    description: 'snow',
    icon: '13n',
  });
  assert.equal(
    weatherKitCondition('SomethingNew', true).description,
    'something new',
  );
  assert.throws(() => normalizeWeatherKit({}, phoenix, zone, fixtureNow));
});

void test('OpenWeatherMap normalises onto the same shape with extras dropped', () => {
  const onecall = normalizeOpenWeather(openWeatherBody, phoenix);
  const raw = openWeatherBody as {
    current: Record<string, unknown>;
    hourly: Record<string, unknown>[];
  };
  assert.equal(onecall.timezone, 'America/Phoenix');
  assert.equal(onecall.timezone_offset, -25200);
  assert.equal(onecall.current.sunrise, raw.current.sunrise);
  assert.equal(onecall.current.uvi, 10.2);
  assert.equal('pressure' in onecall.current, false);
  assert.equal('minutely' in onecall, false);
  assert.deepEqual(onecall.hourly[1]?.rain, { '1h': 3.1 });
  // The assertion above narrowed hourly[1] to a value.
  assert.equal(onecall.hourly[1].pop, 0.62);
  assert.deepEqual(onecall.hourly[1].weather, [
    { id: 211, main: 'Thunderstorm', description: 'thunderstorm', icon: '11n' },
  ]);
  assert.equal(onecall.alerts[0]?.event, 'Excessive Heat Warning');
  // Both providers produce the same keys, so the app parses either.
  const kit = normalizeWeatherKit(
    weatherKitBody,
    phoenix,
    placeZone(phoenix.lat, phoenix.lon),
    fixtureNow,
  );
  assert.deepEqual(Object.keys(onecall).sort(), Object.keys(kit).sort());
  assert.deepEqual(
    Object.keys(onecall.current).sort(),
    Object.keys(kit.current).sort(),
  );
  assert.throws(() => normalizeOpenWeather({ current: {} }, phoenix));
});

void test('the response carries the Apple Weather attribution for WeatherKit data', async (t) => {
  const calls = upstream();
  const app = await appWith(await runtime(calls.fetch));
  t.after(() => app.close());
  const response = await app.inject({
    url: `${weatherUrl}&lang=en`,
    headers: { authorization: await bearer() },
  });
  const body = response.json<WeatherResponse>();
  assert.equal(body.format, 'saker_weather_v1');
  assert.equal(body.provider, 'weatherkit');
  assert.deepEqual(body.attribution, {
    provider_name: 'Apple Weather',
    url: appleWeatherLegalUrl,
  });
  assert.equal(body.units, 'metric');
  assert.equal(body.onecall.current.weather[0]?.id, 801);
  const url = new URL(calls.calls[0]?.url ?? '');
  assert.equal(
    url.searchParams.get('dataSets'),
    'currentWeather,forecastHourly,forecastDaily,weatherAlerts',
  );
  assert.equal(url.searchParams.get('timezone'), 'America/Phoenix');
  assert.equal(url.searchParams.get('countryCode'), 'US');
});

void test('provider=openweathermap skips WeatherKit and is cached apart', async (t) => {
  assert.deepEqual(
    parseWeatherQuery({ lat: '1', lon: '2', provider: 'openweathermap' }),
    { lat: 1, lon: 2, lang: 'en', only: 'openweathermap' },
  );
  assert.throws(
    () => parseWeatherQuery({ lat: '1', lon: '2', provider: 'google' }),
    /malformed/,
  );
  const calls = upstream();
  const app = await appWith(await runtime(calls.fetch));
  t.after(() => app.close());
  const android = await app.inject({
    url: `${weatherUrl}&provider=openweathermap`,
    headers: { authorization: await bearer() },
  });
  assert.equal(android.statusCode, 200);
  const body = android.json<WeatherResponse>();
  assert.equal(body.provider, 'openweathermap');
  assert.deepEqual(body.attribution, {
    provider_name: 'OpenWeather',
    url: 'https://openweathermap.org/',
  });
  assert.equal(calls.calls.length, 1);
  assert.ok(calls.calls[0]?.url.startsWith('https://api.openweathermap.org/'));

  // The same place without the option still asks WeatherKit first, and is not
  // answered from the OpenWeatherMap-only entry.
  const iphone = await app.inject({
    url: weatherUrl,
    headers: { authorization: await bearer() },
  });
  assert.equal(iphone.json<WeatherResponse>().provider, 'weatherkit');
  assert.equal(calls.calls.length, 2);

  // A repeat Android call is a cache hit.
  const again = await app.inject({
    url: `${weatherUrl}&provider=openweathermap`,
    headers: { authorization: await bearer() },
  });
  assert.equal(again.json<WeatherResponse>().cached, true);
  assert.equal(calls.calls.length, 2);
});

void test('provider=openweathermap with OpenWeatherMap down is a 503, not WeatherKit', async (t) => {
  const calls = upstream({ openWeather: 'fail' });
  const app = await appWith(await runtime(calls.fetch));
  t.after(() => app.close());
  const response = await app.inject({
    url: `${weatherUrl}&provider=openweathermap`,
    headers: { authorization: await bearer() },
  });
  assert.equal(response.statusCode, 503);
  assert.ok(
    calls.calls.every(
      (call) => !call.url.startsWith('https://weatherkit.apple.com/'),
    ),
  );
});
