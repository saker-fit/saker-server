import Link from "next/link";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { getEmailOwnershipStatus } from "@/lib/auth/email-ownership";
import VerifyEmailForm from "./form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verify email ownership", robots: { index: false, follow: false } };

export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const params = await searchParams;
  let email: string | null = null, verified = false, unavailable = false;
  try {
    const client = await createSupabaseServerClient();
    const result = await client.auth.getUser();
    if (result.error && result.error.name !== "AuthSessionMissingError" && result.error.code !== "auth_session_missing") unavailable = true;
    const user = !result.error ? getSakerAccountUser(result.data.user) : null;
    if (user?.email) {
      const live = await client.rpc("saker_account_access_allowed");
      if (live.error || live.data !== true) unavailable = true;
      else { email = user.email; verified = (await getEmailOwnershipStatus(client)).verified; }
    }
  } catch { unavailable = true; }
  return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
    <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
      <h1 className="text-3xl font-semibold">Verify your email ownership</h1>
      {unavailable ? <><p role="alert" className="mt-4 text-red-300">Verification status is temporarily unavailable. Verification is incomplete; check your connection and try again.</p><Link href="/auth/verify-email" className="mt-6 block underline">Retry verification status</Link></>
        : !email ? <><p className="mt-4 text-builder-muted">Sign in to verify the email for your Saker account.</p><Link href="/login?next=%2Fauth%2Fverify-email" className="mt-6 block underline">Sign in</Link></>
        : verified ? <><p role="status" className="mt-4 text-green-300">Ownership of {email} is verified. Your password does not need to change.</p><Link href="/connect-ai" className="mt-6 block underline">Continue to Connect AI</Link></>
        : <><p className="mt-4 break-words text-builder-muted">Confirm a one-time email link sent to {email}. Existing accounts can complete this without changing their password.</p>{params.status === "retry" && <p role="alert" className="mt-4 text-red-300">The email link was accepted, but ownership verification could not be saved. Verification is still incomplete. Request a fresh link and try again.</p>}<VerifyEmailForm /></>}
      <Link href="/dashboard" className="mt-6 block text-sm text-builder-muted hover:text-white">Back to Saker</Link>
    </section>
  </main>;
}
