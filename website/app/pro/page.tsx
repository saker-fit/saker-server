import type { Metadata } from "next";
import Link from "next/link";

import Footer from "@/components/Footer";
import SiteHeader from "@/components/SiteHeader";
import { buildLoginUrl } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { appDownloadLinks } from "@/lib/app-download";
import {
  manageEndpoint,
  parseBillingCustomerId,
  parseManageUrl,
  parseProStatus,
  proOnSale,
  purchaseLinkFor,
  soldOnWeb,
  storeManageHint,
  type ProStatus,
} from "@/lib/pro/checkout";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Saker Pro",
  description: "Subscribe to Saker Pro, or manage a Saker Pro subscription bought on saker.fit.",
  robots: { index: false, follow: false },
};

// Per member, never cached.
export const dynamic = "force-dynamic";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/** The member's own status; null when the server cannot say. */
async function readStatus(supabase: Supabase): Promise<ProStatus | null> {
  try {
    // get_my_pro_status is caller-only (migration 20261121100000_pro_entitlements).
    const { data, error } = await supabase.rpc("get_my_pro_status");
    return error ? null : parseProStatus(data);
  } catch {
    return null;
  }
}

/**
 * The account's opaque RevenueCat customer id, created on first use
 * (get_my_billing_customer_id, migration 20261206100000). Null when the
 * server cannot give one: then no checkout is offered, never one keyed by the
 * account uuid.
 */
async function readBillingCustomerId(supabase: Supabase): Promise<string | null> {
  try {
    // Not in the generated types until the migration is live and the snapshot refreshed.
    const pending = supabase as unknown as {
      rpc(fn: "get_my_billing_customer_id"): PromiseLike<{ data: unknown; error: unknown }>;
    };
    const { data, error } = await pending.rpc("get_my_billing_customer_id");
    return error ? null : parseBillingCustomerId(data);
  } catch {
    return null;
  }
}

/** The RevenueCat management page for a saker.fit subscription, asked with the member's own session. */
async function readManageUrl(supabase: Supabase): Promise<string | null> {
  const endpoint = manageEndpoint(process.env.SAKER_API_BASE_URI);
  if (!endpoint) return null;
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) return null;
    const response = await fetch(endpoint, {
      headers: { authorization: `Bearer ${session.access_token}`, accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    return response.ok ? parseManageUrl(await response.json()) : null;
  } catch {
    return null;
  }
}

const card = "mt-6 rounded-3xl border border-builder-border bg-builder-surface/80 p-6";
const primaryButton =
  "inline-block w-full rounded-xl bg-builder-accent px-4 py-3 text-center font-semibold text-white transition-opacity hover:bg-builder-accent-hover";

export default async function ProPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Anyone can read what Saker Pro is; buying or managing it needs the account.
  const user = await getSessionUser();
  const purchased = (await searchParams).purchased === "1";
  const supabase = user ? await createSupabaseServerClient() : null;
  const status = supabase ? await readStatus(supabase) : null;
  const manageUrl = supabase && status?.isPro && soldOnWeb(status.store) ? await readManageUrl(supabase) : null;
  const offerCheckout = Boolean(supabase && status && !status.isPro && proOnSale());
  const billingCustomerId = offerCheckout && supabase ? await readBillingCustomerId(supabase) : null;
  const checkout = billingCustomerId ? purchaseLinkFor(process.env.REVENUECAT_WEB_PURCHASE_LINK, billingCustomerId) : null;
  const checkoutUnavailable = offerCheckout && !checkout;
  const notOnSale = (
    <div className={card}>
      <p className="text-sm leading-6 text-builder-muted">
        Saker Pro is sold in the Saker app, not on saker.fit.
        {appDownloadLinks().appStoreUrl ? " On iPhone, you can subscribe in the Saker app." : ""}
      </p>
    </div>
  );

  return (
    <div className="flex min-h-screen w-full flex-col bg-background-dark font-display text-builder-text antialiased">
      <SiteHeader />
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-16">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Saker Pro</p>
        <h1 className="mt-3 text-3xl font-semibold">Built-in AI, no key to enter</h1>
        {user ? (
          <p className="mt-4 text-sm text-builder-muted">
            Signed in as <span className="font-medium text-builder-text">{user.email ?? "your Saker account"}</span>.
            Saker Pro turns on for this account in the Saker app and wherever you sign in.
          </p>
        ) : (
          <p className="mt-4 text-sm text-builder-muted">
            Saker Pro is an optional subscription. It turns on for your Saker account in the app and wherever you sign in.
          </p>
        )}

        <div className={card}>
          <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-builder-muted">
            <li>Coach chat about your training, food and recovery</li>
            <li>Log food by typing, speaking or taking a photo</li>
            <li>Import recipes and build training plans</li>
            <li>A monthly AI allowance; Saker shows how much is used</li>
            <li>Color themes, home screen icons, medal frames and rest-timer sounds</li>
          </ul>
          <p className="mt-4 text-sm leading-6 text-builder-muted">
            Basic AI on your phone, your own API key and Connect AI stay free, with every feature they have today.
          </p>
        </div>

        {user && purchased && !status?.isPro && (
          <div className="mt-6 rounded-3xl border border-emerald-500/40 bg-emerald-500/10 p-6" role="status">
            <p className="text-sm leading-6 text-emerald-50">
              Thank you. Your purchase is being confirmed; Saker Pro usually turns on within a minute. You do not need
              to buy again. In the Saker app, open Saker Pro and tap “I subscribed, check again”.
            </p>
          </div>
        )}

        {!user ? (
          proOnSale() ? (
            <div className={card}>
              <a href={buildLoginUrl("/pro")} className={primaryButton}>
                Sign in to subscribe
              </a>
              <p className="mt-3 text-xs leading-5 text-builder-muted">
                Saker Pro belongs to your Saker account, so you sign in first. No account yet? You can create one there.
              </p>
            </div>
          ) : (
            notOnSale
          )
        ) : status === null ? (
          <div className={card} role="alert">
            <p className="text-sm leading-6 text-builder-muted">
              Saker could not check your Saker Pro status just now, so nothing is offered for sale. Reload this page in
              a minute.
            </p>
          </div>
        ) : status.isPro ? (
          <div className={card}>
            <h2 className="text-lg font-semibold">{status.inTrial ? "Your Saker Pro trial is on." : "Saker Pro is on."}</h2>
            {soldOnWeb(status.store) ? (
              manageUrl ? (
                <a href={manageUrl} className={`${primaryButton} mt-4`} rel="noopener noreferrer">
                  Manage or cancel your subscription
                </a>
              ) : (
                <p className="mt-3 text-sm leading-6 text-builder-muted">
                  The subscription page is not available right now. Use the link in your Saker Pro receipt email, or
                  write to <a className="underline" href="mailto:support@saker.fit">support@saker.fit</a> and we will
                  cancel it for you.
                </p>
              )
            ) : (
              <p className="mt-3 text-sm leading-6 text-builder-muted">{storeManageHint(status.store)}</p>
            )}
          </div>
        ) : checkoutUnavailable ? (
          <div className={card} role="alert">
            <p className="text-sm leading-6 text-builder-muted">
              Saker could not prepare your checkout just now, so nothing is offered for sale. Reload this page in a
              minute.
            </p>
          </div>
        ) : checkout ? (
          <div className={card}>
            <h2 className="text-lg font-semibold">Choose a plan</h2>
            <p className="mt-3 text-sm leading-6 text-builder-muted">
              Monthly or yearly. The next page shows each plan’s price, any free trial and the tax for your address
              before you pay. It renews automatically until you cancel, and you can cancel here anytime.
            </p>
            <a href={checkout} className={`${primaryButton} mt-4`} rel="noopener noreferrer">
              Continue to checkout
            </a>
            <p className="mt-3 text-xs leading-5 text-builder-muted">
              Payment is handled by RevenueCat and Stripe; Saker never sees your card. By subscribing you agree to the{" "}
              <Link className="underline" href="/terms-of-service">
                Terms of Service
              </Link>
              .
            </p>
          </div>
        ) : (
          notOnSale
        )}

        <p className="mt-8 text-sm text-builder-muted">
          <Link className="underline" href="/terms-of-service">
            Terms
          </Link>
          {" · "}
          <Link className="underline" href="/privacy-policy">
            Privacy
          </Link>
          {" · "}
          <Link className="underline" href="/refund-policy">
            Refunds
          </Link>
        </p>
      </main>
      <Footer />
    </div>
  );
}
