// Firebase Cloud Messaging HTTP v1 for the Google Play build. A service
// account's RS256 assertion buys a one-hour OAuth access token (cached),
// which authorizes messages:send. Only the messaging scope is requested.
import { importRsaPkcs8, signJwt } from './jwt.ts';
import {
  type FetchLike,
  fetchWithTimeout,
  networkFailure,
  type PushContent,
  type PushOutcome,
  retryAfterSeconds,
} from './types.ts';

export interface FcmServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
  tokenUri: string;
}

export const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';

/** The service account from FCM_SERVICE_ACCOUNT_JSON, or null when unset or unusable. */
export function fcmServiceAccountFrom(raw: string): FcmServiceAccount | null {
  if (!raw) return null;
  try {
    const json = JSON.parse(raw);
    const projectId = String(json.project_id ?? '');
    const clientEmail = String(json.client_email ?? '');
    const privateKey = String(json.private_key ?? '');
    // Only Google's own token endpoint: a hand-edited file cannot send the
    // signed assertion anywhere else.
    if (!projectId || !clientEmail || !privateKey.includes('PRIVATE KEY')) return null;
    if (!/^[a-z0-9-]{4,40}$/.test(projectId)) return null;
    return { projectId, clientEmail, privateKey, tokenUri: GOOGLE_TOKEN_URI };
  } catch {
    return null;
  }
}

export class FcmSender {
  readonly account: FcmServiceAccount;
  readonly fetchImpl: FetchLike;
  readonly now: () => Date;
  readonly timeoutMs: number;
  #key: Promise<CryptoKey> | null = null;
  #access: { token: string; expiresAt: number } | null = null;

  constructor(account: FcmServiceAccount, fetchImpl: FetchLike, now: () => Date, timeoutMs = 15000) {
    this.account = account;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.timeoutMs = timeoutMs;
  }

  async accessToken(): Promise<string> {
    const nowMs = this.now().getTime();
    if (this.#access && this.#access.expiresAt - 5 * 60 * 1000 > nowMs) return this.#access.token;
    this.#key ??= importRsaPkcs8(this.account.privateKey);
    const iat = Math.floor(nowMs / 1000);
    const assertion = await signJwt(
      await this.#key,
      { alg: 'RS256', typ: 'JWT' },
      {
        iss: this.account.clientEmail,
        scope: FCM_SCOPE,
        aud: this.account.tokenUri,
        iat,
        exp: iat + 3600,
      },
    );
    const res = await fetchWithTimeout(this.fetchImpl, this.account.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    }, this.timeoutMs);
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`google token ${res.status}`);
    }
    const json = await res.json();
    const token = String(json.access_token ?? '');
    const expiresIn = Number(json.expires_in ?? 3600);
    if (!token) throw new Error('google token missing');
    this.#access = { token, expiresAt: nowMs + Math.max(60, expiresIn) * 1000 };
    return token;
  }

  async send(token: string, content: PushContent): Promise<PushOutcome> {
    let access: string;
    try {
      access = await this.accessToken();
    } catch (error) {
      // A token endpoint outage is worth retrying; a rejected key keeps failing
      // until the operator fixes it, which retry's backoff tolerates.
      return networkFailure(error);
    }
    const message = {
      message: {
        token,
        notification: { title: content.title, body: content.body },
        data: content.data,
        android: {
          priority: 'high',
          ttl: `${content.ttlSeconds}s`,
          ...(content.collapseKey ? { collapse_key: content.collapseKey.slice(0, 64) } : {}),
          notification: {
            channel_id: 'saker_social',
            ...(content.collapseKey ? { tag: content.collapseKey.slice(0, 64) } : {}),
          },
        },
      },
    };
    let res: Response;
    try {
      res = await fetchWithTimeout(
        this.fetchImpl,
        `https://fcm.googleapis.com/v1/projects/${this.account.projectId}/messages:send`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify(message),
        },
        this.timeoutMs,
      );
    } catch (error) {
      return networkFailure(error);
    }
    if (res.ok) {
      await res.body?.cancel();
      return { outcome: 'sent', status: res.status };
    }
    let errorCode = '';
    let status = '';
    let text = '';
    try {
      const json = await res.json();
      status = String(json?.error?.status ?? '');
      text = String(json?.error?.message ?? '');
      const details = Array.isArray(json?.error?.details) ? json.error.details : [];
      for (const d of details) {
        if (typeof d?.errorCode === 'string') errorCode = d.errorCode;
      }
    } catch {
      // No JSON body.
    }
    const error = `FCM ${res.status} ${errorCode || status}`.trim().slice(0, 200);
    if (errorCode === 'UNREGISTERED' || res.status === 404) {
      return { outcome: 'gone', status: res.status, error };
    }
    if (errorCode === 'SENDER_ID_MISMATCH') return { outcome: 'gone', status: res.status, error };
    if (res.status === 400 && errorCode === 'INVALID_ARGUMENT' && /registration token/i.test(text)) {
      return { outcome: 'gone', status: res.status, error };
    }
    if (res.status === 401) {
      this.#access = null;
      return { outcome: 'retry', status: res.status, error };
    }
    if (res.status === 429 || res.status >= 500 || errorCode === 'UNAVAILABLE' || errorCode === 'INTERNAL') {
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
