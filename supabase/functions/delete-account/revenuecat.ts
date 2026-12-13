/**
 * Deletes the account's RevenueCat customer (Saker Pro purchases) during
 * account deletion. Owner decision, November 21, 2026: deleting a Saker
 * account also removes its RevenueCat customer record. The store subscription
 * itself is billed by Apple or Google and is not cancelled by this call; the
 * app says so before deletion.
 *
 * A customer is addressed by its RevenueCat app user id: the legacy Supabase
 * user id or the opaque `rc_` id (BE2-04). The handler deletes every id that
 * account_deletion_billing_manifest names.
 */

export type BillingCustomerResult = 'deleted' | 'not_found';

export interface BillingCustomerDeleter {
  deleteCustomer(userId: string): Promise<BillingCustomerResult>;
}

export type FetchLike = (
  input: string,
  init: RequestInit & { signal?: AbortSignal },
) => Promise<Response>;

const REVENUECAT_SUBSCRIBERS_URL = 'https://api.revenuecat.com/v1/subscribers/';
const TIMEOUT_MS = 8000;

/** Error text is a code only: never the key, the body or the user id. */
export class BillingCustomerError extends Error {
  constructor(code: string) {
    super(`revenuecat_delete_failed:${code}`);
    this.name = 'BillingCustomerError';
  }
}

/**
 * RevenueCat REST v1 `DELETE /subscribers/{app_user_id}` with the secret
 * (`sk_`) key. 200 means deleted; 404 means there was never a customer for
 * this account (it never opened the paywall), which is also done. Anything
 * else fails the deletion so the user can retry before Saker data is removed.
 */
export function createRevenueCatCustomerDeleter(
  secretApiKey: string,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): BillingCustomerDeleter {
  const key = secretApiKey.trim();
  if (!key.startsWith('sk_')) {
    throw new BillingCustomerError('secret_key_must_start_with_sk_');
  }
  return {
    async deleteCustomer(userId: string): Promise<BillingCustomerResult> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      let response: Response;
      try {
        response = await fetchImpl(
          REVENUECAT_SUBSCRIBERS_URL + encodeURIComponent(userId),
          {
            method: 'DELETE',
            headers: {
              Authorization: `Bearer ${key}`,
              Accept: 'application/json',
            },
            signal: controller.signal,
          },
        );
      } catch (_) {
        throw new BillingCustomerError(
          controller.signal.aborted ? 'timeout' : 'network',
        );
      } finally {
        clearTimeout(timer);
      }
      // The body is never read into logs or responses.
      await response.body?.cancel().catch(() => {});
      if (response.status === 200 || response.status === 204) return 'deleted';
      if (response.status === 404) return 'not_found';
      throw new BillingCustomerError(`http_${response.status}`);
    },
  };
}
