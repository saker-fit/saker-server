import Link from "next/link";
import { SELF_HOSTED } from "@/lib/self-hosted.mjs";
import { redirect } from "next/navigation";

import SubmitButton from "@/app/ops/_components/form-state";
import CredentialFields from "@/components/auth/CredentialFields";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { createAccountAction, loginAction } from "@/app/login/actions";
import {
  AUTH_MODE_QUERY_PARAM,
  CREATE_ACCOUNT_MODE,
  EXISTING_ACCOUNT_QUERY_PARAM,
  buildCreateAccountUrl,
  buildLoginUrl,
  normalizeInternalRedirectPath,
} from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { headers } from "next/headers";
import { authRedirectOrigin } from "@/lib/auth/callback-url";
import { AuthMessages } from "@/lib/auth/auth-messages";
import { loginErrorMessage } from "@/lib/auth/login-errors";
import { getAppUrl, getSiteUrl } from "@/lib/site-url";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const requestHeaders = await headers();
  const authOrigin = authRedirectOrigin(requestHeaders.get("origin") || `https://${requestHeaders.get("host")}`);
  const resolvedSearchParams = await searchParams;
  // Once the dedicated connection origin is configured, new public sign-ins
  // share the existing app-host session. Old confirmation/recovery links remain
  // valid on the origin where their host-only cookies were issued.
  if (process.env.CONNECT_AI_CONNECTION_ORIGIN && authOrigin === new URL(getSiteUrl()).origin &&
      new URL(getAppUrl()).origin !== authOrigin) {
    const target = new URL("/login", getAppUrl());
    for (const [key, value] of Object.entries(resolvedSearchParams)) {
      if (typeof value === "string") target.searchParams.set(key, value);
    }
    redirect(target.href);
  }
  const user = await getSessionUser();
  const nextPath = normalizeInternalRedirectPath(
    typeof resolvedSearchParams.next === "string" ? resolvedSearchParams.next : null, "/dashboard",
  );
  const mode =
    resolvedSearchParams[AUTH_MODE_QUERY_PARAM] === CREATE_ACCOUNT_MODE
      ? CREATE_ACCOUNT_MODE
      : "sign-in";
  // Only known codes are shown, as fixed copy; free text in the URL never is.
  const error = loginErrorMessage(resolvedSearchParams.error);
  const isCreateMode = mode === CREATE_ACCOUNT_MODE;
  const existingAccount = isCreateMode && resolvedSearchParams[EXISTING_ACCOUNT_QUERY_PARAM] === "1";
  const linkClass = "font-medium text-builder-accent transition-colors hover:text-builder-accent-hover";

  if (user) {
    redirect(nextPath);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <div className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface/80 p-8">
        <p className="text-xs uppercase text-builder-muted">
          {isCreateMode ? "Account setup" : "Account login"}
        </p>
        <h1 className="mt-3 text-3xl font-semibold">
          {isCreateMode ? "Create your Saker account" : "Sign in with your Saker account"}
        </h1>

        <form action={isCreateMode ? createAccountAction : loginAction} className="mt-8 space-y-4">
          <input type="hidden" name="next" value={nextPath} />
          <input type="hidden" name="authOrigin" value={authOrigin} />
          <CredentialFields mode={isCreateMode ? "create" : "sign-in"} keepEmail={Boolean(error || existingAccount)} />

          <TurnstileWidget />

          {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
          {existingAccount ? (
            <div role="status" className="rounded-xl border border-builder-accent/40 bg-builder-accent/10 p-3">
              <p className="text-sm font-semibold">{AuthMessages.existingAccount}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Link
                  href={buildLoginUrl(nextPath)}
                  prefetch={false}
                  className="rounded-xl bg-builder-accent px-3 py-2 text-center text-sm font-semibold text-white"
                >
                  Sign in
                </Link>
                <Link
                  href="/auth/reset-password?mode=request"
                  prefetch={false}
                  className="rounded-xl border border-builder-border px-3 py-2 text-center text-sm font-semibold"
                >
                  Reset password
                </Link>
              </div>
            </div>
          ) : null}

          <SubmitButton
            idleLabel={isCreateMode ? "Create account" : "Sign in"}
            pendingLabel={isCreateMode ? "Creating account..." : "Signing in..."}
            className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
          />
        </form>

        {SELF_HOSTED ? (
        <p className="mt-4 text-center text-xs leading-5 text-builder-muted">
          {isCreateMode ? "By creating an account you confirm you're 13 or older. " : null}
          This server is run by its own operator, not by Saker.{" "}
          <Link href="/about-server" prefetch={false} className={linkClass}>
            About this server
          </Link>
          .
        </p>
        ) : (
        <p className="mt-4 text-center text-xs leading-5 text-builder-muted">
          {isCreateMode ? "By creating an account you confirm you're 13 or older and agree to the " : "View our "}
          <Link href="/terms-of-service" prefetch={false} className={linkClass}>
            Terms of Service
          </Link>{" "}
          and{" "}
          <Link href="/privacy-policy" prefetch={false} className={linkClass}>
            Privacy Policy
          </Link>
          .
        </p>
        )}

        <p className="mt-5 text-center text-sm text-builder-muted">
          {isCreateMode ? (
            <>
              Already have an account?{" "}
              <Link
                href={buildLoginUrl(nextPath)}
                prefetch={false}
                className="font-medium text-builder-accent transition-colors hover:text-builder-accent-hover"
              >
                Sign in
              </Link>
            </>
          ) : (
            <>
              New to Saker?{" "}
              <Link
                href={buildCreateAccountUrl(nextPath)}
                prefetch={false}
                className="font-medium text-builder-accent transition-colors hover:text-builder-accent-hover"
              >
                Create account
              </Link>
            </>
          )}
        </p>
        <Link href="/auth/confirm-email" className="mt-4 block text-center text-sm text-builder-muted hover:text-white">
          Confirm your email with a code
        </Link>
      </div>
    </div>
  );
}
