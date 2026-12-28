import Link from "next/link";
import type { Metadata } from "next";

import { readPendingSignup, resendCooldownSeconds } from "@/lib/auth/pending-signup";
import { buildCreateAccountUrl, buildLoginUrl, normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import VerifyCodeForm from "./form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Check your email",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function VerifyCodePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const next = normalizeInternalRedirectPath(typeof params.next === "string" ? params.next : null, "/dashboard");
  const pending = await readPendingSignup();

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface/80 p-8">
        <p className="text-xs uppercase text-builder-muted">Account setup</p>
        <h1 className="mt-3 text-3xl font-semibold">Check your email</h1>
        {pending ? (
          <>
            <p className="mt-4 break-words text-sm leading-6 text-builder-muted">
              Enter the 6-digit code we sent to <strong className="text-builder-text">{pending.email}</strong>.
            </p>
            <VerifyCodeForm
              email={pending.email}
              next={next}
              initialCooldown={resendCooldownSeconds(pending)}
              sendOnOpen={pending.sentAt === 0}
            />
          </>
        ) : (
          <>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              There is no sign-up waiting for a code in this browser. Create your account again, or sign in to get
              a new code if your account is not confirmed yet.
            </p>
            <div className="mt-6 grid grid-cols-2 gap-2">
              <Link
                href={buildLoginUrl(next)}
                prefetch={false}
                className="rounded-xl bg-builder-accent px-3 py-2 text-center text-sm font-semibold text-white"
              >
                Sign in
              </Link>
              <Link
                href={buildCreateAccountUrl(next)}
                prefetch={false}
                className="rounded-xl border border-builder-border px-3 py-2 text-center text-sm font-semibold"
              >
                Create account
              </Link>
            </div>
          </>
        )}
      </section>
    </main>
  );
}
