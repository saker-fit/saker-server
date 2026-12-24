// Cached weather proxy (cost plan Phase 1, package 1-D; docs/release/WEATHER_PROXY_RUNBOOK.md).
//
// Registered only when SAKER_WEATHER_PROXY_ENABLED=true and at least one provider is set:
//   GET /api/v1/weather?lat=&lon=&units=metric&lang=en   per user 30/min
// Every request needs an authenticated first-party Saker user (no delegated or external token).
// Coordinates are rounded to 2 decimals (about 1 km) before they reach the cache or a provider,
// so upstream calls scale with places rather than users and no exact location leaves the server.
// Apple WeatherKit REST is tried first, OpenWeatherMap One Call 3.0 second. Both are normalised
// into the One Call 3.0 metric subset the app's WeatherData.fromOneCallAndAqi already parses.
// Each provider has its own hourly call budget. The cache is a bounded in-memory LRU: one Render
// instance, a 30-minute TTL and a cheap refetch make shared storage unnecessary.
import tzLookup from '@photostructure/tz-lookup';
import countriesAndTimezones from 'countries-and-timezones';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SignJWT, importPKCS8, type CryptoKey } from 'jose';
import type { AuthVerifier } from './auth.js';
import { ApiError } from './errors.js';
import { HourlyBudget, HourlyShare } from './load-limits.js';
import { requireFirstParty } from './permissions.js';
import { authenticateRequest } from './request-auth.js';

export const weatherFormat = 'saker_weather_v1';
export const weatherKitBaseUrl = 'https://weatherkit.apple.com/api/v1/weather';
export const openWeatherOneCallUrl =
  'https://api.openweathermap.org/data/3.0/onecall';
/** Where Apple's legal-attribution links (weatherkit.apple.com/legal-attribution.html) redirect. */
export const appleWeatherLegalUrl =
  'https://developer.apple.com/weatherkit/data-source-attribution/';
export const openWeatherAttributionUrl = 'https://openweathermap.org/';
export const weatherCacheTtlMilliseconds = 30 * 60 * 1000;
export const weatherStaleLimitMilliseconds = 6 * 60 * 60 * 1000;
export const weatherCacheMaxEntries = 1000;
/** WeatherKit includes 500,000 calls a month, about 690 an hour. */
export const defaultWeatherKitHourlyBudget = 600;
/** OpenWeatherMap One Call 3.0 includes 1,000 calls a day. */
export const defaultOpenWeatherHourlyBudget = 40;
const upstreamTimeoutMilliseconds = 5000;
const maximumUpstreamBytes = 2 * 1024 * 1024;
const maximumHours = 48;
const maximumAlerts = 20;
const tokenLifetimeSeconds = 60 * 60;
const tokenRefreshMarginSeconds = 5 * 60;

export type WeatherProviderName = 'weatherkit' | 'openweathermap';

// ---------------------------------------------------------------------------
// Settings

export interface WeatherKitCredentials {
  readonly teamId: string;
  readonly keyId: string;
  readonly serviceId: string;
  readonly privateKeyPem: string;
}

export interface WeatherProxySettings {
  readonly enabled: boolean;
  readonly weatherKit?: WeatherKitCredentials;
  readonly openWeatherApiKey?: string;
  readonly weatherKitHourlyBudget: number;
  readonly openWeatherHourlyBudget: number;
}

function budgetValue(
  value: string | undefined,
  name: string,
  fallback: number,
): number {
  const trimmed = value?.trim();
  if (trimmed === undefined || trimmed === '') return fallback;
  if (!/^[1-9][0-9]{0,5}$/.test(trimmed))
    throw new Error(`${name} must be a whole number from 1 to 999999.`);
  return Number(trimmed);
}

/** Reads the proxy settings. Error messages name variables, never their values. */
export function loadWeatherProxySettings(
  env: NodeJS.ProcessEnv = process.env,
): WeatherProxySettings {
  const flag = env.SAKER_WEATHER_PROXY_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('SAKER_WEATHER_PROXY_ENABLED must be true or false.');
  const weatherKitHourlyBudget = budgetValue(
    env.SAKER_WEATHER_WEATHERKIT_HOURLY_BUDGET,
    'SAKER_WEATHER_WEATHERKIT_HOURLY_BUDGET',
    defaultWeatherKitHourlyBudget,
  );
  const openWeatherHourlyBudget = budgetValue(
    env.SAKER_WEATHER_OWM_HOURLY_BUDGET,
    'SAKER_WEATHER_OWM_HOURLY_BUDGET',
    defaultOpenWeatherHourlyBudget,
  );
  if (flag !== 'true')
    return Object.freeze({
      enabled: false,
      weatherKitHourlyBudget,
      openWeatherHourlyBudget,
    });
  const kit = {
    teamId: env.WEATHERKIT_TEAM_ID?.trim() ?? '',
    keyId: env.WEATHERKIT_KEY_ID?.trim() ?? '',
    serviceId: env.WEATHERKIT_SERVICE_ID?.trim() ?? '',
    // Render keeps multi-line values; a one-line value may carry literal \n escapes.
    privateKeyPem: (env.WEATHERKIT_PRIVATE_KEY ?? '')
      .replace(/\\n/g, '\n')
      .trim(),
  };
  const given = Object.values(kit).filter((value) => value !== '').length;
  let weatherKit: WeatherKitCredentials | undefined;
  if (given > 0) {
    if (given !== 4)
      throw new Error('Set all four WEATHERKIT_* values or none.');
    if (!/^[A-Z0-9]{10}$/.test(kit.teamId))
      throw new Error('WEATHERKIT_TEAM_ID must be 10 letters or digits.');
    if (!/^[A-Z0-9]{10}$/.test(kit.keyId))
      throw new Error('WEATHERKIT_KEY_ID must be 10 letters or digits.');
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(kit.serviceId))
      throw new Error('WEATHERKIT_SERVICE_ID is malformed.');
    if (
      !kit.privateKeyPem.startsWith('-----BEGIN PRIVATE KEY-----') ||
      !kit.privateKeyPem.endsWith('-----END PRIVATE KEY-----')
    )
      throw new Error('WEATHERKIT_PRIVATE_KEY must be a PKCS#8 PEM key.');
    weatherKit = Object.freeze(kit);
  }
  const owm = env.OWM_API_KEY?.trim();
  if (owm !== undefined && owm !== '' && !/^[A-Za-z0-9]{16,64}$/.test(owm))
    throw new Error('OWM_API_KEY is malformed.');
  return Object.freeze({
    enabled: true,
    ...(weatherKit === undefined ? {} : { weatherKit }),
    ...(owm ? { openWeatherApiKey: owm } : {}),
    weatherKitHourlyBudget,
    openWeatherHourlyBudget,
  });
}

// ---------------------------------------------------------------------------
// One Call 3.0 metric subset (what lib/models/weather_data.dart parses)

export interface OneCallCondition {
  readonly id: number;
  readonly main: string;
  readonly description: string;
  readonly icon: string;
}

export interface OneCallHour {
  readonly dt: number;
  readonly temp: number;
  readonly feels_like: number;
  readonly dew_point: number;
  readonly humidity: number;
  readonly uvi: number;
  readonly clouds: number;
  readonly visibility: number;
  readonly wind_speed: number;
  readonly wind_gust: number;
  readonly wind_deg: number;
  readonly pop?: number;
  readonly rain?: { readonly '1h': number };
  readonly snow?: { readonly '1h': number };
  readonly weather: readonly OneCallCondition[];
}

export interface OneCallCurrent extends OneCallHour {
  readonly sunrise: number;
  readonly sunset: number;
}

export interface OneCallAlert {
  readonly sender_name: string;
  readonly event: string;
  readonly start: number;
  readonly end: number;
  readonly description: string;
  readonly tags: readonly string[];
}

export interface OneCall {
  readonly lat: number;
  readonly lon: number;
  readonly timezone: string;
  readonly timezone_offset: number;
  readonly current: OneCallCurrent;
  readonly hourly: readonly OneCallHour[];
  readonly alerts: readonly OneCallAlert[];
}

export interface Place {
  /** Rounded to two decimals. */
  readonly lat: number;
  readonly lon: number;
  readonly lang: string;
  /**
   * Ask one provider only (`?provider=openweathermap`). The Android app sends it so its weather
   * never needs Apple's attribution; iPhone omits it and keeps WeatherKit first.
   */
  readonly only?: WeatherProviderName;
}

export interface WeatherAttribution {
  readonly provider_name: string;
  readonly url: string;
}

export interface WeatherResponse {
  readonly format: typeof weatherFormat;
  readonly provider: WeatherProviderName;
  readonly attribution: WeatherAttribution;
  readonly lat: number;
  readonly lon: number;
  readonly units: 'metric';
  readonly lang: string;
  readonly fetched_at: string;
  readonly cached: boolean;
  readonly stale: boolean;
  readonly onecall: OneCall;
}

export function attributionFor(
  provider: WeatherProviderName,
): WeatherAttribution {
  return provider === 'weatherkit'
    ? { provider_name: 'Apple Weather', url: appleWeatherLegalUrl }
    : { provider_name: 'OpenWeather', url: openWeatherAttributionUrl };
}

/** Two decimals (about 1 km), with -0 folded into 0. */
export function roundCoordinate(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionalNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function epochSeconds(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

/** Offset of [timeZone] from UTC at [atMs], in seconds. */
export function timezoneOffsetSeconds(timeZone: string, atMs: number): number {
  const at = Math.floor(atMs / 1000) * 1000;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(at));
  const part = (type: string) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0);
  const wall = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
  return Math.round((wall - at) / 1000);
}

/** IANA zone and ISO country for a point; the country is null where none is known (oceans). */
export function placeZone(
  lat: number,
  lon: number,
): { timezone: string; countryCode: string | null } {
  let timezone = 'Etc/UTC';
  try {
    timezone = tzLookup(lat, lon);
  } catch {
    /* Invalid input is rejected earlier; fall back to UTC. */
  }
  const countries = countriesAndTimezones.getCountriesForTimezone(timezone);
  const first = countries[0]?.id;
  return {
    timezone,
    countryCode:
      typeof first === 'string' && /^[A-Z]{2}$/.test(first) ? first : null,
  };
}

// --- OpenWeatherMap -------------------------------------------------------

function owmCondition(value: unknown): OneCallCondition[] {
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).slice(0, 1).map((raw) => {
    const item = asRecord(raw);
    const icon = text(item.icon, 4);
    return {
      id: Math.trunc(num(item.id)),
      main: text(item.main, 40),
      description: text(item.description, 80),
      icon: /^[0-9]{2}[dn]$/.test(icon) ? icon : '01d',
    };
  });
}

function owmPrecip(value: unknown): { '1h': number } | undefined {
  const oneHour = optionalNum(asRecord(value)['1h']);
  return oneHour === undefined ? undefined : { '1h': round(oneHour) };
}

function owmHour(raw: unknown): OneCallHour {
  const hour = asRecord(raw);
  const rain = owmPrecip(hour.rain);
  const snow = owmPrecip(hour.snow);
  const pop = optionalNum(hour.pop);
  return {
    dt: Math.trunc(num(hour.dt)),
    temp: num(hour.temp),
    feels_like: num(hour.feels_like),
    dew_point: num(hour.dew_point),
    humidity: Math.round(num(hour.humidity)),
    uvi: num(hour.uvi),
    clouds: Math.round(num(hour.clouds)),
    visibility: Math.round(num(hour.visibility)),
    wind_speed: num(hour.wind_speed),
    wind_gust: num(hour.wind_gust),
    wind_deg: Math.round(num(hour.wind_deg)),
    ...(pop === undefined ? {} : { pop }),
    ...(rain === undefined ? {} : { rain }),
    ...(snow === undefined ? {} : { snow }),
    weather: owmCondition(hour.weather),
  };
}

/** One Call 3.0 (units=metric) -> the allow-listed subset; unknown fields are dropped. */
export function normalizeOpenWeather(body: unknown, place: Place): OneCall {
  const root = asRecord(body);
  const current = asRecord(root.current);
  if (typeof current.dt !== 'number' || typeof current.temp !== 'number')
    throw new UpstreamError('openweathermap', 'invalid');
  const timezone = text(root.timezone, 64);
  const hourly = Array.isArray(root.hourly) ? (root.hourly as unknown[]) : [];
  const alerts = Array.isArray(root.alerts) ? (root.alerts as unknown[]) : [];
  return {
    lat: place.lat,
    lon: place.lon,
    timezone,
    timezone_offset: Math.trunc(num(root.timezone_offset)),
    current: {
      ...owmHour(current),
      sunrise: Math.trunc(num(current.sunrise)),
      sunset: Math.trunc(num(current.sunset)),
    },
    hourly: hourly.slice(0, maximumHours).map(owmHour),
    alerts: alerts.slice(0, maximumAlerts).map((raw) => {
      const alert = asRecord(raw);
      return {
        sender_name: text(alert.sender_name, 200),
        event: text(alert.event, 200),
        start: Math.trunc(num(alert.start)),
        end: Math.trunc(num(alert.end)),
        description: text(alert.description, 2000),
        tags: Array.isArray(alert.tags)
          ? (alert.tags as unknown[])
              .slice(0, 10)
              .map((tag) => text(tag, 60))
              .filter((tag) => tag !== '')
          : [],
      };
    }),
  };
}

// --- WeatherKit ------------------------------------------------------------

type ConditionRow = readonly [number, string, string, string];
// WeatherKit condition codes -> OpenWeatherMap id, main, description and icon stem, so the
// app's scoring (2xx thunderstorm, 6xx snow, text matches) treats both providers alike.
const weatherKitConditions: Readonly<Record<string, ConditionRow>> = {
  Clear: [800, 'Clear', 'clear sky', '01'],
  MostlyClear: [801, 'Clouds', 'few clouds', '02'],
  PartlyCloudy: [802, 'Clouds', 'scattered clouds', '03'],
  MostlyCloudy: [803, 'Clouds', 'broken clouds', '04'],
  Cloudy: [804, 'Clouds', 'overcast clouds', '04'],
  Foggy: [741, 'Fog', 'fog', '50'],
  Haze: [721, 'Haze', 'haze', '50'],
  Smoky: [711, 'Smoke', 'smoke', '50'],
  BlowingDust: [761, 'Dust', 'blowing dust', '50'],
  Breezy: [800, 'Clear', 'breezy', '01'],
  Windy: [800, 'Clear', 'windy', '01'],
  Hot: [800, 'Clear', 'hot', '01'],
  Frigid: [800, 'Clear', 'frigid', '01'],
  Drizzle: [300, 'Drizzle', 'light intensity drizzle', '09'],
  FreezingDrizzle: [511, 'Rain', 'freezing drizzle', '13'],
  Rain: [501, 'Rain', 'moderate rain', '10'],
  HeavyRain: [502, 'Rain', 'heavy intensity rain', '10'],
  Showers: [521, 'Rain', 'shower rain', '09'],
  ScatteredShowers: [520, 'Rain', 'light intensity shower rain', '09'],
  SunShowers: [520, 'Rain', 'light intensity shower rain', '09'],
  FreezingRain: [511, 'Rain', 'freezing rain', '13'],
  Hail: [511, 'Rain', 'hail', '13'],
  MixedRainfall: [616, 'Snow', 'rain and snow', '13'],
  MixedRainAndSleet: [612, 'Snow', 'rain and sleet', '13'],
  MixedRainAndSnow: [616, 'Snow', 'rain and snow', '13'],
  MixedSnowAndSleet: [611, 'Snow', 'snow and sleet', '13'],
  WintryMix: [616, 'Snow', 'wintry mix', '13'],
  Sleet: [611, 'Snow', 'sleet', '13'],
  Flurries: [600, 'Snow', 'light snow', '13'],
  SunFlurries: [600, 'Snow', 'light snow', '13'],
  Snow: [601, 'Snow', 'snow', '13'],
  SnowShowers: [621, 'Snow', 'shower snow', '13'],
  ScatteredSnowShowers: [620, 'Snow', 'light shower snow', '13'],
  HeavySnow: [602, 'Snow', 'heavy snow', '13'],
  BlowingSnow: [601, 'Snow', 'blowing snow', '13'],
  Blizzard: [602, 'Snow', 'blizzard', '13'],
  IsolatedThunderstorms: [210, 'Thunderstorm', 'light thunderstorm', '11'],
  ScatteredThunderstorms: [211, 'Thunderstorm', 'thunderstorm', '11'],
  Thunderstorms: [211, 'Thunderstorm', 'thunderstorm', '11'],
  StrongStorms: [212, 'Thunderstorm', 'heavy thunderstorm', '11'],
  SevereThunderstorm: [212, 'Thunderstorm', 'heavy thunderstorm', '11'],
  TropicalStorm: [212, 'Thunderstorm', 'tropical storm', '11'],
  Hurricane: [212, 'Thunderstorm', 'hurricane', '11'],
  Tornado: [781, 'Tornado', 'tornado', '50'],
};

export function weatherKitCondition(
  code: unknown,
  daylight: unknown,
): OneCallCondition {
  const key = typeof code === 'string' ? code : '';
  const row = Object.hasOwn(weatherKitConditions, key)
    ? weatherKitConditions[key]
    : undefined;
  const suffix = daylight === false ? 'n' : 'd';
  if (row === undefined)
    return {
      id: 803,
      main: 'Clouds',
      description: key
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .slice(0, 80),
      icon: `04${suffix}`,
    };
  return {
    id: row[0],
    main: row[1],
    description: row[2],
    icon: `${row[3]}${suffix}`,
  };
}

const kmhToMs = 1 / 3.6;

function weatherKitPrecip(
  item: Record<string, unknown>,
  condition: OneCallCondition,
): { rain?: { '1h': number }; snow?: { '1h': number } } {
  const intensity =
    optionalNum(item.precipitationIntensity) ??
    optionalNum(item.precipitationAmount) ??
    0;
  const snowIntensity = optionalNum(item.snowfallIntensity);
  const type =
    typeof item.precipitationType === 'string' ? item.precipitationType : '';
  const snowy =
    type === 'snow' ||
    type === 'sleet' ||
    (type === '' && condition.id >= 600 && condition.id < 700);
  if (snowy) {
    const amount = snowIntensity ?? intensity;
    return amount > 0 ? { snow: { '1h': round(amount) } } : {};
  }
  if (type === 'mixed') {
    const out: { rain?: { '1h': number }; snow?: { '1h': number } } = {};
    if (intensity > 0) out.rain = { '1h': round(intensity) };
    if ((snowIntensity ?? 0) > 0)
      out.snow = { '1h': round(snowIntensity ?? 0) };
    return out;
  }
  return intensity > 0 ? { rain: { '1h': round(intensity) } } : {};
}

function weatherKitHour(raw: unknown, dt: number | undefined): OneCallHour {
  const item = asRecord(raw);
  const condition = weatherKitCondition(item.conditionCode, item.daylight);
  const pop = optionalNum(item.precipitationChance);
  return {
    dt: dt ?? 0,
    temp: round(num(item.temperature)),
    feels_like: round(num(item.temperatureApparent, num(item.temperature))),
    dew_point: round(num(item.temperatureDewPoint)),
    humidity: Math.round(num(item.humidity) * 100),
    uvi: num(item.uvIndex),
    clouds: Math.round(num(item.cloudCover) * 100),
    // One Call caps visibility at 10 km; the app's scoring expects the same scale.
    visibility: Math.min(10000, Math.round(num(item.visibility))),
    wind_speed: round(num(item.windSpeed) * kmhToMs),
    wind_gust: round(num(item.windGust) * kmhToMs),
    wind_deg: Math.round(num(item.windDirection)),
    ...(pop === undefined ? {} : { pop: round(pop) }),
    ...weatherKitPrecip(item, condition),
    weather: [condition],
  };
}

/** WeatherKit REST (metric) -> the One Call 3.0 subset. */
export function normalizeWeatherKit(
  body: unknown,
  place: Place,
  zone: { timezone: string },
  nowMs: number,
): OneCall {
  const root = asRecord(body);
  const current = asRecord(root.currentWeather);
  const asOf = epochSeconds(current.asOf);
  if (asOf === undefined || typeof current.temperature !== 'number')
    throw new UpstreamError('weatherkit', 'invalid');
  const hours = asRecord(root.forecastHourly).hours;
  const days = asRecord(root.forecastDaily).days;
  const dayList = Array.isArray(days) ? (days as unknown[]).map(asRecord) : [];
  const today =
    dayList.find((day) => {
      const start = epochSeconds(day.forecastStart);
      const end = epochSeconds(day.forecastEnd);
      return (
        start !== undefined && end !== undefined && asOf >= start && asOf < end
      );
    }) ?? dayList[0];
  const alerts = asRecord(root.weatherAlerts).alerts;
  return {
    lat: place.lat,
    lon: place.lon,
    timezone: zone.timezone,
    timezone_offset: timezoneOffsetSeconds(zone.timezone, nowMs),
    current: {
      ...weatherKitHour(current, asOf),
      sunrise: epochSeconds(today?.sunrise) ?? 0,
      sunset: epochSeconds(today?.sunset) ?? 0,
    },
    hourly: (Array.isArray(hours) ? (hours as unknown[]) : [])
      .slice(0, maximumHours)
      .map((hour) =>
        weatherKitHour(hour, epochSeconds(asRecord(hour).forecastStart)),
      ),
    alerts: (Array.isArray(alerts) ? (alerts as unknown[]) : [])
      .slice(0, maximumAlerts)
      .map((raw) => {
        const alert = asRecord(raw);
        const headline = text(alert.description, 200);
        const area = text(alert.areaName, 200);
        return {
          sender_name: text(alert.source, 200),
          event: headline,
          start:
            epochSeconds(alert.eventOnsetTime) ??
            epochSeconds(alert.effectiveTime) ??
            0,
          end:
            epochSeconds(alert.eventEndTime) ??
            epochSeconds(alert.expireTime) ??
            0,
          description: area === '' ? headline : `${headline} for ${area}`,
          tags: [alert.severity, alert.certainty, alert.urgency]
            .map((tag) => text(tag, 40))
            .filter((tag) => tag !== ''),
        };
      }),
  };
}

// ---------------------------------------------------------------------------
// Providers

export type UpstreamFailure =
  'transport' | 'status' | 'auth' | 'too_large' | 'invalid';

export class UpstreamError extends Error {
  public constructor(
    public readonly provider: WeatherProviderName,
    public readonly kind: UpstreamFailure,
    public readonly status?: number,
  ) {
    super(`Weather provider ${provider} failed (${kind}).`);
    this.name = 'UpstreamError';
  }
}

export type WeatherFetch = (
  input: string,
  init: {
    headers: Record<string, string>;
    signal: AbortSignal;
    redirect: 'error';
  },
) => Promise<Response>;

export interface WeatherProvider {
  readonly name: WeatherProviderName;
  fetch(place: Place): Promise<OneCall>;
}

/** GETs JSON with a timeout, no redirects and a response size cap. */
async function getJson(
  provider: WeatherProviderName,
  fetchImpl: WeatherFetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const signal = AbortSignal.timeout(upstreamTimeoutMilliseconds);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { accept: 'application/json', ...headers },
      signal,
      redirect: 'error',
    });
  } catch {
    throw new UpstreamError(provider, 'transport');
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpstreamError(provider, 'auth', response.status);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpstreamError(provider, 'status', response.status);
  }
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maximumUpstreamBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new UpstreamError(provider, 'too_large');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = response.body?.getReader();
    if (reader !== undefined) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maximumUpstreamBytes) {
          await reader.cancel().catch(() => undefined);
          throw new UpstreamError(provider, 'too_large');
        }
        chunks.push(value);
      }
    }
  } catch (error) {
    if (error instanceof UpstreamError) throw error;
    throw new UpstreamError(provider, 'transport');
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new UpstreamError(provider, 'invalid');
  }
}

/** Signs and caches the WeatherKit developer token (ES256, Apple's REST header and claims). */
export class WeatherKitTokenSigner {
  #token: string | undefined;
  #expiresAt = 0;

  public constructor(
    private readonly credentials: WeatherKitCredentials,
    private readonly key: CryptoKey,
    private readonly now: () => number = () => Date.now(),
  ) {}

  public static async create(
    credentials: WeatherKitCredentials,
    now?: () => number,
  ): Promise<WeatherKitTokenSigner> {
    let key: CryptoKey;
    try {
      key = await importPKCS8(credentials.privateKeyPem, 'ES256');
    } catch {
      // Never echo the key or the parser's message.
      throw new Error('WEATHERKIT_PRIVATE_KEY is not a usable ES256 key.');
    }
    return new WeatherKitTokenSigner(credentials, key, now);
  }

  public async token(): Promise<string> {
    const nowSeconds = Math.floor(this.now() / 1000);
    if (
      this.#token !== undefined &&
      nowSeconds < this.#expiresAt - tokenRefreshMarginSeconds
    )
      return this.#token;
    const expiresAt = nowSeconds + tokenLifetimeSeconds;
    const { teamId, keyId, serviceId } = this.credentials;
    this.#token = await new SignJWT({})
      .setProtectedHeader({
        alg: 'ES256',
        kid: keyId,
        id: `${teamId}.${serviceId}`,
      })
      .setIssuer(teamId)
      .setSubject(serviceId)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(expiresAt)
      .sign(this.key);
    this.#expiresAt = expiresAt;
    return this.#token;
  }

  /** Drops the cached token, for example after WeatherKit answered 401. */
  public invalidate(): void {
    this.#token = undefined;
    this.#expiresAt = 0;
  }
}

export class WeatherKitProvider implements WeatherProvider {
  public readonly name = 'weatherkit' as const;
  public constructor(
    private readonly signer: WeatherKitTokenSigner,
    private readonly fetchImpl: WeatherFetch,
    private readonly now: () => number = () => Date.now(),
  ) {}

  public url(place: Place, zone: ReturnType<typeof placeZone>): string {
    const nowMs = this.now();
    const lat = place.lat.toFixed(2);
    const lon = place.lon.toFixed(2);
    const url = new URL(
      `${weatherKitBaseUrl}/${encodeURIComponent(place.lang)}/${lat}/${lon}`,
    );
    // forecastDaily supplies sunrise and sunset; alerts need the country code.
    const dataSets = ['currentWeather', 'forecastHourly', 'forecastDaily'];
    if (zone.countryCode !== null) dataSets.push('weatherAlerts');
    url.searchParams.set('dataSets', dataSets.join(','));
    url.searchParams.set('timezone', zone.timezone);
    if (zone.countryCode !== null)
      url.searchParams.set('countryCode', zone.countryCode);
    url.searchParams.set(
      'hourlyEnd',
      new Date(nowMs + maximumHours * 3_600_000).toISOString(),
    );
    url.searchParams.set(
      'dailyEnd',
      new Date(nowMs + 2 * 86_400_000).toISOString(),
    );
    return url.toString();
  }

  public async fetch(place: Place): Promise<OneCall> {
    const zone = placeZone(place.lat, place.lon);
    let token: string;
    try {
      token = await this.signer.token();
    } catch {
      throw new UpstreamError('weatherkit', 'auth');
    }
    try {
      const body = await getJson(
        'weatherkit',
        this.fetchImpl,
        this.url(place, zone),
        {
          authorization: `Bearer ${token}`,
        },
      );
      return normalizeWeatherKit(body, place, zone, this.now());
    } catch (error) {
      if (error instanceof UpstreamError && error.kind === 'auth')
        this.signer.invalidate();
      throw error;
    }
  }
}

export class OpenWeatherProvider implements WeatherProvider {
  public readonly name = 'openweathermap' as const;
  public constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: WeatherFetch,
  ) {}

  public async fetch(place: Place): Promise<OneCall> {
    const url = new URL(openWeatherOneCallUrl);
    url.searchParams.set('lat', place.lat.toFixed(2));
    url.searchParams.set('lon', place.lon.toFixed(2));
    url.searchParams.set('units', 'metric');
    url.searchParams.set('exclude', 'minutely,daily');
    url.searchParams.set('lang', place.lang.slice(0, 2));
    // One Call accepts the key only as a query parameter. The URL is never logged.
    url.searchParams.set('appid', this.apiKey);
    const body = await getJson(
      'openweathermap',
      this.fetchImpl,
      url.toString(),
      {},
    );
    return normalizeOpenWeather(body, place);
  }
}

// ---------------------------------------------------------------------------
// Cache and fallback

interface CacheEntry {
  readonly provider: WeatherProviderName;
  readonly fetchedAt: number;
  readonly onecall: OneCall;
}

export interface WeatherProxyLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface WeatherProxyRuntime {
  /** In fallback order: WeatherKit first, then OpenWeatherMap. */
  readonly providers: readonly WeatherProvider[];
  readonly budgets?: Partial<Record<WeatherProviderName, HourlyBudget>>;
  readonly weatherKitHourlyBudget?: number;
  readonly openWeatherHourlyBudget?: number;
  readonly now?: () => number;
  readonly maxEntries?: number;
}

function unavailable(retryAfterSeconds: number): ApiError {
  return new ApiError(
    503,
    'weather_unavailable',
    'retryable_transport',
    'Weather is temporarily unavailable.',
    { retryAfterSeconds },
  );
}

export class WeatherProxyService {
  readonly #cache = new Map<string, CacheEntry>();
  readonly #inflight = new Map<string, Promise<CacheEntry | null>>();
  readonly #budgets: Record<WeatherProviderName, HourlyBudget>;
  readonly #shares: Record<WeatherProviderName, HourlyShare>;
  readonly #now: () => number;
  readonly #maxEntries: number;

  public constructor(
    private readonly runtime: WeatherProxyRuntime,
    private readonly logger?: WeatherProxyLogger,
  ) {
    this.#now = runtime.now ?? (() => Date.now());
    this.#maxEntries = runtime.maxEntries ?? weatherCacheMaxEntries;
    // One account may use at most a quarter of what all accounts share.
    const share = (budget: number) =>
      new HourlyShare(Math.ceil(budget / 4), this.#now);
    this.#shares = {
      weatherkit: share(
        runtime.weatherKitHourlyBudget ?? defaultWeatherKitHourlyBudget,
      ),
      openweathermap: share(
        runtime.openWeatherHourlyBudget ?? defaultOpenWeatherHourlyBudget,
      ),
    };
    this.#budgets = {
      weatherkit:
        runtime.budgets?.weatherkit ??
        new HourlyBudget(
          runtime.weatherKitHourlyBudget ?? defaultWeatherKitHourlyBudget,
          this.#now,
        ),
      openweathermap:
        runtime.budgets?.openweathermap ??
        new HourlyBudget(
          runtime.openWeatherHourlyBudget ?? defaultOpenWeatherHourlyBudget,
          this.#now,
        ),
    };
  }

  public get size(): number {
    return this.#cache.size;
  }

  public static key(place: Place): string {
    const base = `${place.lat.toFixed(2)},${place.lon.toFixed(2)},${place.lang}`;
    return place.only === undefined ? base : `${base},${place.only}`;
  }

  public async get(place: Place, account: string): Promise<WeatherResponse> {
    const key = WeatherProxyService.key(place);
    const now = this.#now();
    const cached = this.#cache.get(key);
    if (
      cached !== undefined &&
      now - cached.fetchedAt < weatherCacheTtlMilliseconds
    ) {
      this.#touch(key, cached);
      return this.#response(place, cached, true, false);
    }
    let pending = this.#inflight.get(key);
    if (pending === undefined) {
      pending = this.#fetch(place, account).finally(() =>
        this.#inflight.delete(key),
      );
      this.#inflight.set(key, pending);
    }
    const fresh = await pending;
    if (fresh !== null) {
      this.#touch(key, fresh);
      return this.#response(place, fresh, false, false);
    }
    if (
      cached !== undefined &&
      now - cached.fetchedAt < weatherStaleLimitMilliseconds
    )
      return this.#response(place, cached, true, true);
    throw unavailable(this.#retryAfterSeconds());
  }

  async #fetch(place: Place, account: string): Promise<CacheEntry | null> {
    for (const provider of this.runtime.providers) {
      if (place.only !== undefined && provider.name !== place.only) continue;
      if (!this.#shares[provider.name].tryTake(account)) continue;
      const budget = this.#budgets[provider.name];
      if (!budget.tryTake()) {
        this.logger?.warn(
          { code: 'weather_budget_exhausted', provider: provider.name },
          'Weather provider budget exhausted',
        );
        continue;
      }
      try {
        const onecall = await provider.fetch(place);
        return { provider: provider.name, fetchedAt: this.#now(), onecall };
      } catch (error) {
        // Fields are fixed codes: never a URL, key, token or coordinate.
        const failure =
          error instanceof UpstreamError
            ? { kind: error.kind, status: error.status ?? null }
            : { kind: 'unexpected', status: null };
        this.logger?.warn(
          {
            code: 'weather_upstream_failed',
            provider: provider.name,
            ...failure,
          },
          'Weather provider failed',
        );
      }
    }
    return null;
  }

  #retryAfterSeconds(): number {
    const waits = this.runtime.providers.map((provider) =>
      this.#budgets[provider.name].retryAfterSeconds(),
    );
    return Math.max(30, Math.min(3600, Math.min(...waits, 300)));
  }

  #touch(key: string, entry: CacheEntry): void {
    this.#cache.delete(key);
    this.#cache.set(key, entry);
    while (this.#cache.size > this.#maxEntries) {
      const oldest = this.#cache.keys().next().value;
      if (oldest === undefined) break;
      this.#cache.delete(oldest);
    }
  }

  #response(
    place: Place,
    entry: CacheEntry,
    cached: boolean,
    stale: boolean,
  ): WeatherResponse {
    return {
      format: weatherFormat,
      provider: entry.provider,
      attribution: attributionFor(entry.provider),
      lat: place.lat,
      lon: place.lon,
      units: 'metric',
      lang: place.lang,
      fetched_at: new Date(entry.fetchedAt).toISOString(),
      cached,
      stale,
      onecall: entry.onecall,
    };
  }
}

// ---------------------------------------------------------------------------
// Route

function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'The request is malformed or contains invalid fields.',
  );
}

const coordinatePattern = /^-?[0-9]{1,3}(\.[0-9]{1,10})?$/;

/** Validates the query and rounds the coordinates; throws 400 on anything else. */
export function parseWeatherQuery(value: unknown): Place {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalid();
  const query = value as Record<string, unknown>;
  const allowed = ['lat', 'lon', 'units', 'lang', 'provider'];
  for (const [key, item] of Object.entries(query))
    if (!allowed.includes(key) || typeof item !== 'string' || item.length > 32)
      throw invalid();
  const latText = query.lat as string | undefined;
  const lonText = query.lon as string | undefined;
  if (
    latText === undefined ||
    lonText === undefined ||
    !coordinatePattern.test(latText) ||
    !coordinatePattern.test(lonText)
  )
    throw invalid();
  const lat = roundCoordinate(Number(latText));
  const lon = roundCoordinate(Number(lonText));
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) throw invalid();
  const units = query.units as string | undefined;
  if (units !== undefined && units !== 'metric') throw invalid();
  const langText = (query.lang as string | undefined) ?? 'en';
  const lang = /^[A-Za-z]{2}([-_][A-Za-z]{2})?$/.test(langText)
    ? langText.slice(0, 2).toLowerCase()
    : null;
  if (lang === null) throw invalid();
  const provider = query.provider as string | undefined;
  if (provider === undefined) return { lat, lon, lang };
  if (provider !== 'openweathermap' && provider !== 'weatherkit')
    throw invalid();
  return { lat, lon, lang, only: provider };
}

export function registerWeatherRoutes(
  app: FastifyInstance,
  options: { authVerifier: AuthVerifier; weather: WeatherProxyRuntime },
): WeatherProxyService {
  const service = new WeatherProxyService(options.weather, app.log);
  const auth = async (request: FastifyRequest) => {
    const principal = await authenticateRequest(request, options.authVerifier);
    // First-party only: these calls spend the shared provider budgets.
    requireFirstParty(principal);
    return principal.subject;
  };
  app.get(
    '/api/v1/weather',
    {
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 30, timeWindow: '1 minute' },
      },
    },
    async (request, reply) => {
      const account = await auth(request);
      const place = parseWeatherQuery(request.query);
      const body = await service.get(place, account);
      void reply.header('cache-control', 'private, max-age=300');
      return body;
    },
  );
  return service;
}
