import Link from "next/link";
import type { Metadata } from "next";

import { requireAdminRolePage } from "@/lib/auth/admin";
import { ADMIN_MFA_PATH } from "@/lib/auth/isAdmin";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { EnrollTotp, VerifyTotp } from "./mfa-forms";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Admin two-step verification",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function AdminMfaPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  const normalized = normalizeInternalRedirectPath(next, "/ops");
  const nextPath = normalized === "/ops" || normalized.startsWith("/ops/") ? normalized : "/ops";
  const { verified } = await requireAdminRolePage(`${ADMIN_MFA_PATH}?next=${encodeURIComponent(nextPath)}`);

  let verifiedFactorId: string | null = null;
  let factorsUnavailable = false;
  if (!verified) {
    const factors = await (await createSupabaseServerClient()).auth.mfa.listFactors();
    if (factors.error) factorsUnavailable = true;
    else verifiedFactorId = factors.data.totp.find((factor) => factor.status === "verified")?.id ?? null;
  }

  return (
    <main className="mx-auto max-w-xl px-6 py-16">
      <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops</p>
      <h1 className="mt-3 font-headline text-3xl font-bold tracking-tight">Two-step verification</h1>
      <p className="mt-4 text-sm leading-7 text-builder-muted">
        The admin console can read and change other people&apos;s accounts, so it needs a code from an
        authenticator app (for example 1Password, Google Authenticator or Authy) as well as your password. The code
        is asked for again every 12 hours.
      </p>
      <div className="mt-8 rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
        {verified ? (
          <>
            <p className="text-sm text-builder-text">This session passed two-step verification.</p>
            <Link href={nextPath} className="mt-6 inline-block rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">
              Continue to the admin console
            </Link>
            <div className="mt-8 border-t border-builder-border pt-6">
              <EnrollTotp nextPath={nextPath} additional />
            </div>
          </>
        ) : factorsUnavailable ? (
          <p role="alert" className="text-sm text-red-400">
            Two-step verification is unavailable right now. Check that TOTP MFA is enabled in Supabase Auth, then reload.
          </p>
        ) : verifiedFactorId ? (
          <VerifyTotp factorId={verifiedFactorId} nextPath={nextPath} />
        ) : (
          <EnrollTotp nextPath={nextPath} />
        )}
      </div>
    </main>
  );
}
