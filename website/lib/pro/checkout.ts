// Saker Pro on saker.fit (owner decision, November 21, 2026): the Android app
// published outside Google Play sells Saker Pro here, through a RevenueCat Web
// Billing purchase link. The purchase is tied to the account's opaque billing
// customer id (public.get_my_billing_customer_id(), `rc_` + 32 hex), never the
// Saker account uuid, which other members can see (BE3-02). Pro turns on
// wherever the member signs in; the iPhone app keeps selling through the App
// Store. Access always comes from the server (get_my_pro_status).

/** The opaque RevenueCat customer id issued by get_my_billing_customer_id(). */
export const billingCustomerIdPattern = /^rc_[0-9a-f]{32}$/;

/** RevenueCat's hosted checkout host for Web Purchase Links. */
export const purchaseLinkHost = "pay.rev.cat";

/**
 * The member's own checkout: REVENUECAT_WEB_PURCHASE_LINK
 * (https://pay.rev.cat/<token>) with the opaque billing customer id appended,
 * the format RevenueCat documents for identified buyers. Null when the link is
 * not configured or not RevenueCat's, or the id is not an opaque `rc_` id, so a
 * typo cannot send buyers elsewhere and the account uuid never reaches
 * RevenueCat. No email or other personal data goes in the URL.
 */
export function purchaseLinkFor(
  base: string | undefined,
  billingCustomerId: string | null | undefined,
): string | null {
  const url = purchaseLinkBase(base);
  if (!url || typeof billingCustomerId !== "string" || !billingCustomerIdPattern.test(billingCustomerId)) return null;
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${encodeURIComponent(billingCustomerId)}`;
  return url.toString();
}

/** get_my_billing_customer_id()'s answer when it is an opaque id; anything else is null. */
export function parseBillingCustomerId(value: unknown): string | null {
  return typeof value === "string" && billingCustomerIdPattern.test(value) ? value : null;
}

/** REVENUECAT_WEB_PURCHASE_LINK when it is a RevenueCat link (https://pay.rev.cat/<token>), else null. */
function purchaseLinkBase(base: string | undefined): URL | null {
  if (!base) return null;
  let url: URL;
  try {
    url = new URL(base.trim());
  } catch {
    return null;
  }
  return url.protocol === "https:" &&
    url.hostname === purchaseLinkHost &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash &&
    url.pathname.replace(/\/+$/, "").length > 1
    ? url
    : null;
}

/**
 * Whether Saker Pro is on sale on saker.fit: the same purchase-link check /pro
 * makes before it offers a checkout. The header's Pro item and the "optional
 * Saker Pro" line follow it, so the site never points at a sale that is off.
 *
 * Web checkout is off (owner decision, 2026-12-06: no direct APK, no web
 * checkout). The privacy policy, terms, refund policy and account deletion page
 * say Saker Pro is not sold on saker.fit and no longer name Stripe. Before
 * setting REVENUECAT_WEB_PURCHASE_LINK, put the web checkout text back in those
 * pages (see git history of site-pages/PrivacyPolicy.tsx before 2026-12-21).
 */
export function proOnSale(
  base: string | undefined = process.env.REVENUECAT_WEB_PURCHASE_LINK,
): boolean {
  return purchaseLinkBase(base) !== null;
}

export type ProStatus = {
  isPro: boolean;
  store: string | null;
  inTrial: boolean;
  expiresAt: string | null;
};

/** `public.get_my_pro_status()`'s JSON; anything else reads as not Pro. */
export function parseProStatus(value: unknown): ProStatus {
  const row =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const text = (field: unknown) => (typeof field === "string" ? field : null);
  return {
    isPro: row.is_pro === true,
    store: text(row.store),
    inTrial: row.period_type === "trial",
    expiresAt: text(row.expires_at),
  };
}

/** RevenueCat's store names for subscriptions bought on saker.fit. */
export function soldOnWeb(store: string | null): boolean {
  return store === "rc_billing" || store === "stripe";
}

/** Where a store subscriber manages Saker Pro; null for saker.fit purchases. */
export function storeManageHint(store: string | null): string | null {
  if (store === "app_store" || store === "mac_app_store")
    return "You subscribed in the App Store. Manage or cancel it on your iPhone in Settings › your name › Subscriptions.";
  if (store === "play_store")
    return "You subscribed in Google Play. Manage or cancel it in Google Play › Payments & subscriptions.";
  if (soldOnWeb(store)) return null;
  return "Manage or cancel it where you subscribed.";
}

/**
 * The Saker API's GET /v1/billing/manage address, derived from the
 * configured API base (SAKER_API_BASE_URI, ending /api/v1). Null when unset.
 */
export function manageEndpoint(apiBase: string | undefined): string | null {
  if (!apiBase) return null;
  try {
    const url = new URL(apiBase.trim());
    return url.protocol === "https:" ? new URL("/v1/billing/manage", url.origin).toString() : null;
  } catch {
    return null;
  }
}

/** The API's answer: an https management page, or null. */
export function parseManageUrl(value: unknown): string | null {
  const url =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).manage_url
      : null;
  if (typeof url !== "string" || url.length > 2048) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
