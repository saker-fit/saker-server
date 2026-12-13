// Apple Push Notification service with token-based authentication: an ES256
// provider token signed with the .p8 key, sent over HTTP/2 (Deno's fetch
// negotiates HTTP/2 with api.push.apple.com by ALPN). No Firebase.
import { importEcPkcs8, signJwt } from './jwt.ts';
import {
  type FetchLike,
  fetchWithTimeout,
  networkFailure,
  type PushContent,
  type PushOutcome,
  retryAfterSeconds,
} from './types.ts';

export interface ApnsConfig {
  /** Contents of the AuthKey_XXXXXXXXXX.p8 file (PEM). */
  keyP8: string;
  keyId: string;
  teamId: string;
  /** The app's bundle id, the apns-topic. */
  bundleId: string;
}

export const APNS_HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
} as const;

/** Reasons that mean the token will never work again for this app. */
const GONE_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic', 'ExpiredToken']);

/** Reads APNS_* settings; null when any is missing (APNs not configured). */
export function apnsConfigFrom(env: (name: string) => string): ApnsConfig | null {
  const keyP8 = env('APNS_KEY_P8');
  const keyId = env('APNS_KEY_ID');
  const teamId = env('APNS_TEAM_ID');
  const bundleId = env('APNS_BUNDLE_ID') || 'com.sakerpro.sakerPro';
  if (!keyP8 || !keyId || !teamId) return null;
  return { keyP8, keyId, teamId, bundleId };
}

export class ApnsSender {
  #key: Promise<CryptoKey> | null = null;
  #token: { value: string; issuedAt: number } | null = null;

  readonly config: ApnsConfig;
  readonly fetchImpl: FetchLike;
  readonly now: () => Date;
  readonly timeoutMs: number;

  constructor(config: ApnsConfig, fetchImpl: FetchLike, now: () => Date, timeoutMs = 15000) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.timeoutMs = timeoutMs;
  }

  /** Apple wants a provider token refreshed at most every 20 min, at least every 60. */
  async providerToken(): Promise<string> {
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    if (this.#token && nowSeconds - this.#token.issuedAt < 40 * 60) return this.#token.value;
    this.#key ??= importEcPkcs8(this.config.keyP8);
    const value = await signJwt(
      await this.#key,
      { alg: 'ES256', kid: this.config.keyId },
      { iss: this.config.teamId, iat: nowSeconds },
    );
    this.#token = { value, issuedAt: nowSeconds };
    return value;
  }

  async send(token: string, environment: string, content: PushContent): Promise<PushOutcome> {
    if (!/^[0-9a-f]{64,200}$/i.test(token)) return { outcome: 'gone', error: 'BadDeviceToken' };
    let jwt: string;
    try {
      jwt = await this.providerToken();
    } catch (error) {
      return { outcome: 'failed', error: `apns key unusable: ${error instanceof Error ? error.message : error}`.slice(0, 200) };
    }
    const host = environment === 'sandbox' ? APNS_HOSTS.sandbox : APNS_HOSTS.production;
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    const headers: Record<string, string> = {
      authorization: `bearer ${jwt}`,
      'apns-topic': this.config.bundleId,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': String(nowSeconds + content.ttlSeconds),
      'content-type': 'application/json',
    };
    if (content.collapseKey) headers['apns-collapse-id'] = content.collapseKey.slice(0, 64);
    const body = {
      aps: {
        alert: { title: content.title, body: content.body },
        sound: 'default',
        'thread-id': 'saker-social',
      },
      saker: content.data,
    };
    let res: Response;
    try {
      res = await fetchWithTimeout(this.fetchImpl, `${host}/3/device/${token}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }, this.timeoutMs);
    } catch (error) {
      return networkFailure(error);
    }
    if (res.status === 200) {
      await res.body?.cancel();
      return { outcome: 'sent', status: 200 };
    }
    let reason = '';
    try {
      reason = String((await res.json())?.reason ?? '');
    } catch {
      // No JSON body.
    }
    const error = `APNs ${res.status}${reason ? ` ${reason}` : ''}`;
    if (res.status === 410 || GONE_REASONS.has(reason)) {
      return { outcome: 'gone', status: res.status, error };
    }
    if (res.status === 403 && (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken')) {
      this.#token = null;
      return { outcome: 'retry', status: res.status, error };
    }
    if (res.status === 429 || res.status >= 500) {
      return {
        outcome: 'retry',
        status: res.status,
        error,
        retryAfterSeconds: retryAfterSeconds(res.headers.get('retry-after'), this.now()),
      };
    }
    return { outcome: 'failed', status: res.status, error };
  }
}
