import Link from "next/link";
import { headers } from "next/headers";
import { authRedirectOrigin } from "@/lib/auth/callback-url";
import { VerifyCodeMessages } from "@/lib/auth/auth-messages";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import { NEW_PASSWORD_RULE_MESSAGE } from "@/lib/auth/password-policy";
import { readPendingSignup } from "@/lib/auth/pending-signup";
import { getSessionUser } from "@/lib/auth/session";
import SignOutForm from "@/components/auth/SignOutForm";
import ConfirmationForm from "./form";
import ConfirmationTokenForm from "./token-form";

export const metadata = { title: "Confirm email", robots: { index: false, follow: false } };
export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<{ status?: string; token_hash?: string; type?: string; code?: string; next?: string }> }) {
  const h = await headers();
  const origin = authRedirectOrigin(h.get("origin") || `https://${h.get("host")}`);
  const params = await searchParams;
  const { status } = params;
  const pendingToken = (!!params.token_hash || !!params.code) && Object.values(params).every(value => typeof value === "string" && value.length <= 4096);
  // A `code` link works only in the browser that asked for it; a sign-up waiting
  // here means the link confirms that new account.
  const askPassword = pendingToken && (params.type === "signup" || (Boolean(params.code) && (await readPendingSignup()) !== null));
  const accountStatus = !pendingToken && (status === "signed_in" || status === "other_account" || status === "confirmed");
  const signedInEmail = accountStatus ? (await getSessionUser().catch(() => null))?.email ?? null : null;
  const signOut = <SignOutForm className="mt-3">
    <button type="submit" className="w-full rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold">Sign out</button>
  </SignOutForm>;
  if (accountStatus && status === "other_account") {
    return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
        <h1 className="text-3xl font-semibold">This link is for a different account</h1>
        <p role="status" className="mt-4 text-builder-muted">
          {signedInEmail ? <>You are still signed in as <strong className="text-builder-text">{signedInEmail}</strong>. </> : null}
          Saker did not switch accounts. To use the account this link was sent for, sign out, then sign in to it.
        </p>
        <Link href="/dashboard" className="mt-6 block w-full rounded-xl bg-builder-accent px-4 py-2 text-center text-sm font-semibold text-white">Stay in my account</Link>
        {signOut}
      </section>
    </main>;
  }
  if (accountStatus && status === "signed_in") {
    const next = normalizeInternalRedirectPath(params.next, "/dashboard");
    return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
        <h1 className="text-3xl font-semibold">Check the account</h1>
        <p role="status" className="mt-4 text-builder-muted">
          {signedInEmail ? <>This link signed you in as <strong className="text-builder-text">{signedInEmail}</strong>. </> : <>This link signed you in. </>}
          If that is not your own email address, sign out now and do not log anything in this account.
        </p>
        <Link href={next} className="mt-6 block w-full rounded-xl bg-builder-accent px-4 py-2 text-center text-sm font-semibold text-white">Continue</Link>
        {signOut}
      </section>
    </main>;
  }
  if (!pendingToken && status === "password_failed") {
    return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
        <h1 className="text-3xl font-semibold">Choose your password</h1>
        <p role="status" className="mt-4 text-builder-muted">{VerifyCodeMessages.passwordNotSaved}</p>
        <Link href="/auth/reset-password?mode=request" className="mt-6 block w-full rounded-xl bg-builder-accent px-4 py-2 text-center text-sm font-semibold text-white">Choose a password</Link>
      </section>
    </main>;
  }
  return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
    <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
      {status === "confirmed" && !pendingToken ? <>
        <h1 className="text-3xl font-semibold">Your email is confirmed</h1>
        <p role="status" className="mt-4 text-builder-muted">Go back to the Saker app and sign in with your email and password.</p>
        <p className="mt-4 text-sm text-builder-muted">Created your account here on saker.fit? You can carry on in this browser{signedInEmail ? <> as <strong className="text-builder-text">{signedInEmail}</strong></> : null}.</p>
        <Link href="/dashboard" className="mt-6 block w-full rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold">Continue on saker.fit</Link>
      </> : <>
        <h1 className="text-3xl font-semibold">Confirm your email</h1>
        <p className="mt-4 text-builder-muted">{askPassword ? "Enter the password you want for your Saker account, then press Confirm email. If you already chose one when you signed up, enter that one." : pendingToken ? "Press Confirm email to verify the address for this link and continue to Saker." : status === "expired" ? "This confirmation link expired or was already used. Enter your email to get a new code." : "Enter your email and we'll send a new 6-digit code to confirm it."}</p>
        {askPassword && status === "password" ? <p role="alert" className="mt-4 text-sm text-red-300">{NEW_PASSWORD_RULE_MESSAGE}</p> : null}
        {pendingToken ? <ConfirmationTokenForm askPassword={askPassword} fields={Object.fromEntries((["token_hash", "type", "code", "next"] as const).flatMap(key => params[key] ? [[key, params[key]!]] : []))} /> : <ConfirmationForm origin={origin} />}
        <Link href="/login" className="mt-6 block text-center text-sm text-builder-muted hover:text-white">Back to sign in</Link>
      </>}
    </section>
  </main>;
}
