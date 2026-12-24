/**
 * Ends Saker's access at Garmin when an account is deleted. The Saker API
 * holds the Garmin keys, so this asks it to forget the caller's link, which
 * also removes the registration at Garmin so that Garmin stops sending data.
 *
 * Best effort: an account is deleted even when Garmin or the API is down. The
 * stored Garmin tokens go with the account's data either way.
 */

export type GarminForgetResult = 'done' | 'failed';

export interface GarminLinkForgetter {
  forget(accessToken: string): Promise<GarminForgetResult>;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 8000;

/** Null without a usable https origin, as on a self-hosted server. */
export function createGarminLinkForgetter(
  apiOrigin: string,
  fetchImpl: FetchLike = fetch,
): GarminLinkForgetter | null {
  let url: URL;
  try {
    url = new URL('/api/v1/garmin/link', apiOrigin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return {
    async forget(accessToken) {
      try {
        const response = await fetchImpl(url.href, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${accessToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.ok ? 'done' : 'failed';
      } catch {
        return 'failed';
      }
    },
  };
}
