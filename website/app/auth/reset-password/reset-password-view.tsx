"use client";

import type { User } from "@supabase/supabase-js";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";

import { PasswordChecklist } from "@/components/auth/CredentialFields";
import SignOutForm from "@/components/auth/SignOutForm";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { AuthMessages, PASSWORD_RESET_EMAIL_HINT_KEY, authErrorFields } from "@/lib/auth/auth-messages";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError } from "@/lib/auth/turnstile";
import { createSupabaseBrowserClient, createSupabaseRecoveryClient, createSupabaseThrowawayClient, forgetRecoverySession } from "@/lib/supabase/browser";
import { revokeAiConnectionsBeforeSignOutAction, verifyRecoveryCodeAction } from "./actions";
import { authRedirectOrigin } from "@/lib/auth/callback-url";
import { retireFirstPassword } from "@/lib/auth/first-password";
import { MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH, passwordPolicyError } from "@/lib/auth/password-policy";

const RECOVERY_SESSION_MARKER = "saker-password-recovery-active";
const INVALID_LINK_MESSAGE =
  "This reset link is invalid or has expired. Request a new password reset email.";
const RESET_EMAIL_SENT_MESSAGE =
  "If an account exists for that email, we sent a reset code. Enter it below.";
const MFA_REQUIRED_MESSAGE = "This account uses an authenticator app. Enter its 6-digit code to finish.";

type ResetState =
  | "checking"
  | "awaiting-confirmation"
  | "ready"
  | "submitting"
  | "mfa"
  | "invalid"
  | "other-account"
  | "signout-pending"
  | "success";
type RequestState = "idle" | "submitting" | "success";

type RecoveryParams = {
  code: string | null;
  tokenHash: string | null;
  searchType: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  hashType: string | null;
  errorDescription: string | null;
  hasRecoveryParams: boolean;
};

function parseRecoveryParams() {
  const currentUrl = new URL(window.location.href);
  const hashParams = new URLSearchParams(currentUrl.hash.replace(/^#/, ""));

  const code = currentUrl.searchParams.get("code");
  const tokenHash = currentUrl.searchParams.get("token_hash");
  const searchType = currentUrl.searchParams.get("type");
  const accessToken = hashParams.get("access_token");
  const refreshToken = hashParams.get("refresh_token");
  const hashType = hashParams.get("type");
  const errorDescription =
    currentUrl.searchParams.get("error_description") ?? hashParams.get("error_description");

  return {
    code,
    tokenHash,
    searchType,
    accessToken,
    refreshToken,
    hashType,
    errorDescription,
    hasRecoveryParams: Boolean(
      code ||
        tokenHash ||
        accessToken ||
        refreshToken ||
        searchType === "recovery" ||
        hashType === "recovery" ||
        errorDescription,
    ),
  } satisfies RecoveryParams;
}

function scrubRecoveryParams() {
  const currentUrl = new URL(window.location.href);
  const hashParams = new URLSearchParams(currentUrl.hash.replace(/^#/, ""));
  let changed = false;

  for (const param of ["code", "token_hash", "type", "error", "error_code", "error_description"]) {
    if (currentUrl.searchParams.has(param)) {
      currentUrl.searchParams.delete(param);
      changed = true;
    }
  }

  for (const param of [
    "access_token",
    "refresh_token",
    "expires_at",
    "expires_in",
    "provider_refresh_token",
    "provider_token",
    "token_type",
    "type",
    "error",
    "error_code",
    "error_description",
  ]) {
    if (hashParams.has(param)) {
      hashParams.delete(param);
      changed = true;
    }
  }

  const nextHash = hashParams.toString();
  if (currentUrl.hash !== (nextHash ? `#${nextHash}` : "")) {
    currentUrl.hash = nextHash ? `#${nextHash}` : "";
    changed = true;
  }

  if (!changed) {
    return;
  }

  window.history.replaceState(window.history.state, "", currentUrl.toString());
}

function getPasswordError(password: string, confirmPassword: string) {
  const policyError = passwordPolicyError(password);
  if (policyError) return policyError;

  if (password !== confirmPassword) {
    return "Passwords do not match";
  }

  return null;
}

export default function ResetPasswordView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabaseRef = useRef<ReturnType<typeof createSupabaseBrowserClient> | null>(null);
  const recoveryClientRef = useRef<ReturnType<typeof createSupabaseRecoveryClient> | null>(null);
  const recovery = useRef<{ owner: string; expires: number } | null>(null);
  const recoveryParams = useRef<RecoveryParams | null>(null);
  const [confirmedIntent, setConfirmedIntent] = useState(false);
  const [state, setState] = useState<ResetState>("checking");
  const [requestState, setRequestState] = useState<RequestState>("idle");
  const [email, setEmail] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaAttempt, setCaptchaAttempt] = useState(0);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [requestMessage, setRequestMessage] = useState<string | null>(null);
  const [resetCode, setResetCode] = useState("");
  const [codeMessage, setCodeMessage] = useState<string | null>(null);
  const [codeSubmitting, setCodeSubmitting] = useState(false);
  const [codeVerified, setCodeVerified] = useState(false);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const mode = searchParams.get("mode");
  const isCodeMode = mode === "code";
  // "Entry" is asking for the email and the emailed code. Once the code is
  // redeemed the page continues exactly as after a reset link.
  const isRequestMode = (mode === "request" || isCodeMode) && !codeVerified;

  useEffect(() => {
    if (!isCodeMode) return;
    try {
      const hint = window.sessionStorage.getItem(PASSWORD_RESET_EMAIL_HINT_KEY);
      if (hint) setEmail((current) => current || hint);
    } catch { /* Storage may be disabled; the person types the address. */ }
  }, [isCodeMode]);

  function getSupabase() {
    if (!supabaseRef.current) {
      supabaseRef.current = createSupabaseBrowserClient({
        auth: {
          detectSessionInUrl: false,
        },
        isSingleton: false,
      });
    }

    return supabaseRef.current;
  }

  /** The reset's own session. It signs this browser in only once the new password is saved. */
  function getRecovery() {
    recoveryClientRef.current ??= createSupabaseRecoveryClient();
    return recoveryClientRef.current;
  }

  function forgetRecovery() {
    recovery.current = null;
    forgetRecoverySession();
    try { window.sessionStorage.removeItem(RECOVERY_SESSION_MARKER); } catch { /* Storage may be disabled. */ }
  }

  useEffect(() => {
    if (isRequestMode) {
      setErrorMessage(null);
      return;
    }
    if (codeVerified) return;

    let cancelled = false;

    if (!recoveryParams.current) {
      recoveryParams.current = parseRecoveryParams();
      scrubRecoveryParams();
    }
    if (recoveryParams.current.hasRecoveryParams && !recoveryParams.current.errorDescription && !confirmedIntent) {
      setState("awaiting-confirmation");
      return;
    }

    const setInvalid = () => {
      forgetRecovery();
      if (!cancelled) {
        setState("invalid");
        setErrorMessage(INVALID_LINK_MESSAGE);
      }
    };

    const setReady = (owner: string, address: string | undefined, expires = Date.now() + 15 * 60_000) => {
      if (!owner || expires <= Date.now()) { setInvalid(); return; }
      recovery.current = { owner, expires };
      try { window.sessionStorage.setItem(RECOVERY_SESSION_MARKER, JSON.stringify(recovery.current)); } catch { /* The in-memory proof still works for this page. */ }
      if (!cancelled) {
        setAccountEmail(address ?? null);
        setState("ready");
        setErrorMessage(null);
      }
    };

    async function initializeRecovery() {
      try {
        const supabase = getRecovery();
        const params = recoveryParams.current!;

        if (params.errorDescription) {
          setInvalid();
          return;
        }

        if (params.code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(params.code);
          if (error || !data.session) {
            setInvalid();
            return;
          }

          await retireFirstPassword(supabase, data.session.user);
          setReady(data.session.user.id, data.session.user.email);
          return;
        }

        // The links below work in any browser, so one of them may belong to
        // someone else's account. Look at it on a client that keeps nothing and
        // never let it replace the account signed in here.
        const adopt = async (tokens: { access_token: string; refresh_token: string }, owner: string, confirmed?: User) => {
          const { data: current, error: currentError } = await getSupabase().auth.getSession();
          const { status } = authErrorFields(currentError);
          if (currentError && (!status || status === 429 || status >= 500)) {
            // Who is signed in here is not known right now.
            setInvalid();
            return;
          }
          if (current.session && current.session.user.id !== owner) {
            if (!cancelled) {
              setAccountEmail(current.session.user.email ?? null);
              setState("other-account");
            }
            return;
          }
          const { data, error } = await supabase.auth.setSession(tokens);
          if (error || !data.session || data.session.user.id !== owner) {
            setInvalid();
            return;
          }
          if (confirmed) await retireFirstPassword(supabase, confirmed);
          setReady(owner, data.session.user.email);
        };

        if (params.tokenHash && params.searchType === "recovery") {
          const verifier = createSupabaseThrowawayClient();
          const { data, error } = await verifier.auth.verifyOtp({
            token_hash: params.tokenHash,
            type: "recovery",
          });
          if (error || !data.session) {
            setInvalid();
            return;
          }

          await retireFirstPassword(verifier, data.session.user);
          await adopt(data.session, data.session.user.id);
          return;
        }

        if (params.hashType === "recovery" && params.accessToken && params.refreshToken) {
          const { data, error } = await createSupabaseThrowawayClient().auth.getUser(params.accessToken);
          if (error || !data.user) {
            setInvalid();
            return;
          }

          await adopt({ access_token: params.accessToken, refresh_token: params.refreshToken }, data.user.id, data.user);
          return;
        }

        if (!params.hasRecoveryParams) {
          let marker: { owner?: string; expires?: number } | null = null;
          try { marker = JSON.parse(window.sessionStorage.getItem(RECOVERY_SESSION_MARKER) || "null"); } catch { /* Require a new recovery link. */ }
          if (!marker || typeof marker.owner !== "string" || typeof marker.expires !== "number" || marker.expires <= Date.now()) {
            setInvalid();
            return;
          }

          const {
            data: { session },
            error,
          } = await supabase.auth.getSession();
          if (error || !session || session.user.id !== marker.owner) {
            setInvalid();
            return;
          }

          setReady(marker.owner, session.user.email, marker.expires);
          return;
        }

        setInvalid();
      } catch {
        setInvalid();
      }
    }

    void initializeRecovery();

    return () => {
      cancelled = true;
    };
  }, [isRequestMode, confirmedIntent, codeVerified]);

  useEffect(() => {
    if (state !== "success") {
      return;
    }

    const redirectTimer = window.setTimeout(() => {
      router.replace("/login");
    }, 1800);

    return () => {
      window.clearTimeout(redirectTimer);
    };
  }, [router, state]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const supabase = getRecovery();

    const validationError = getPasswordError(password, confirmPassword);
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    setState("submitting");
    setErrorMessage(null);

    try {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();

    if (sessionError || !session || !recovery.current || recovery.current.owner !== session.user.id || recovery.current.expires <= Date.now()) {
      forgetRecovery();
      setState("invalid");
      setErrorMessage(INVALID_LINK_MESSAGE);
      return;
    }

    const { error } = await supabase.auth.updateUser({
      password,
    });

    if (error) {
      // Fixed copy only; provider text is never shown.
      const { code } = authErrorFields(error);
      if (code === "insufficient_aal") {
        // Accounts with an authenticator (admins) must reach aal2 before
        // Supabase Auth lets the password change.
        setState("mfa");
        setErrorMessage(MFA_REQUIRED_MESSAGE);
        return;
      }
      setState("ready");
      setErrorMessage(
        code === "weak_password"
          ? AuthMessages.weakPassword
          : code === "same_password"
            ? "Choose a password you haven't used for this account before."
            : "Unable to reset your password right now.",
      );
      return;
    }

    setPassword(""); setConfirmPassword("");
    await finishSignOut();
    } catch {
      setState("ready");
      setErrorMessage("Password recovery is temporarily unavailable. Wait a moment and try again.");
    }
  }

  async function handleMfaSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = mfaCode.replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) {
      setErrorMessage("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setState("submitting");
    setErrorMessage(null);
    try {
      const supabase = getRecovery();
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session || !recovery.current || recovery.current.owner !== session.user.id || recovery.current.expires <= Date.now()) {
        forgetRecovery();
        setState("invalid");
        setErrorMessage(INVALID_LINK_MESSAGE);
        return;
      }
      const factors = await supabase.auth.mfa.listFactors();
      const factor = factors.error ? undefined : factors.data.totp.find((candidate) => candidate.status === "verified");
      if (!factor) {
        setState("mfa");
        setErrorMessage("Unable to reset your password right now.");
        return;
      }
      const { error: mfaError } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
      setMfaCode("");
      if (mfaError) {
        setState("mfa");
        setErrorMessage("That code did not match. Check the time on your device and try the newest code.");
        return;
      }
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setState("ready");
        setErrorMessage("Unable to reset your password right now.");
        return;
      }
      setPassword(""); setConfirmPassword("");
      await finishSignOut();
    } catch {
      setState("mfa");
      setErrorMessage("Password recovery is temporarily unavailable. Wait a moment and try again.");
    }
  }

  async function handleCodeSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCodeSubmitting(true);
    setCodeMessage(null);
    try {
      const result = await verifyRecoveryCodeAction(email, resetCode);
      if (!result.ok || !result.owner || !result.tokens) {
        setCodeMessage(result.message ?? "Couldn't check that code right now. Please try again.");
        return;
      }
      const { data: { session }, error } = await getRecovery().auth.setSession(result.tokens);
      if (error || !session || session.user.id !== result.owner) {
        setCodeMessage("Couldn't check that code right now. Please try again.");
        return;
      }
      const marker = { owner: result.owner, expires: Date.now() + 15 * 60_000 };
      recovery.current = marker;
      try {
        window.sessionStorage.setItem(RECOVERY_SESSION_MARKER, JSON.stringify(marker));
        window.sessionStorage.removeItem(PASSWORD_RESET_EMAIL_HINT_KEY);
      } catch { /* The in-memory proof still works for this page. */ }
      setResetCode("");
      setErrorMessage(null);
      setAccountEmail(session.user.email ?? null);
      setState("ready");
      setCodeVerified(true);
      // Drop ?mode= so a reload resumes from the saved recovery marker
      // instead of asking for the already-spent code again.
      router.replace("/auth/reset-password");
    } catch {
      setCodeMessage("Couldn't check that code right now. Please try again.");
    } finally {
      setCodeSubmitting(false);
    }
  }

  async function finishSignOut() {
    try {
      const supabase = getSupabase();
      // The new password is saved, so this browser may use the account now.
      const { data: { session: recovered } } = await getRecovery().auth.getSession();
      if (recovered) {
        const { error: adoptError } = await supabase.auth.setSession(recovered);
        if (adoptError) throw adoptError;
        forgetRecoverySession();
      }
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (sessionError || !session || session.user.id !== recovery.current?.owner) throw new Error("Recovery owner changed.");
      // Connected AI assistants are not sessions: end them first, while this
      // session still works (OPC-01). Best effort; the sign-out runs either way.
      try { await revokeAiConnectionsBeforeSignOutAction(); } catch { /* The global sign-out below still runs. */ }
      const { error } = await supabase.auth.signOut({ scope: "global" });
      if (error) throw error;
      forgetRecovery();
      setState("success");
    } catch {
      setState("signout-pending");
      setErrorMessage("Your password changed, but we couldn't confirm that all sessions ended. Retry to finish securing your account.");
    }
  }

  async function handleRequestSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const supabase = getSupabase();
    setRequestState("submitting");
    setRequestMessage(null);

    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${authRedirectOrigin(window.location.origin)}/auth/reset-password`,
        captchaToken: captchaToken ?? undefined,
      });
      // Tokens are single-use; every attempt needs a fresh check.
      setCaptchaAttempt((attempt) => attempt + 1);
      if (error) {
        setRequestState("idle");
        setRequestMessage(isCaptchaError(error)
          ? CAPTCHA_REQUIRED_MESSAGE
          : error.status === 429
          ? "Too many requests. Wait a minute before requesting another reset email."
          : "Couldn't send reset instructions right now. Please try again.");
        return;
      }
      setRequestState("success");
      setRequestMessage(RESET_EMAIL_SENT_MESSAGE);
    } catch {
      setCaptchaAttempt((attempt) => attempt + 1);
      setRequestState("idle");
      setRequestMessage("Couldn't send reset instructions right now. Please try again.");
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <div className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface/80 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Account recovery</p>

        {isRequestMode ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Reset your password</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              {isCodeMode
                ? "Enter your email and the code from your password reset email."
                : "Enter your email and we will send a reset code if an account exists."}
            </p>

            {!isCodeMode ? (
            <form onSubmit={handleRequestSubmit} className="mt-8 space-y-4">
              <label className="block space-y-2">
                <span className="text-sm text-builder-muted">Email</span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (requestMessage) {
                      setRequestMessage(null);
                    }
                    if (requestState === "success") {
                      setRequestState("idle");
                    }
                  }}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
                />
              </label>

              <TurnstileWidget onToken={setCaptchaToken} resetKey={captchaAttempt} />

              {requestMessage ? (
                <p
                  className={`text-sm ${
                    requestState === "success" ? "text-green-300" : "text-red-400"
                  }`}
                >
                  {requestMessage}
                </p>
              ) : null}

              <button
                type="submit"
                disabled={requestState === "submitting"}
                className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
              >
                {requestState === "submitting"
                  ? "Sending code..."
                  : requestState === "success"
                    ? "Send again"
                    : "Send reset code"}
              </button>
            </form>
            ) : null}

            {isCodeMode || requestState === "success" ? (
              <form onSubmit={handleCodeSubmit} className="mt-8 space-y-4" aria-label="Enter reset code">
                {isCodeMode ? (
                  <label className="block space-y-2">
                    <span className="text-sm text-builder-muted">Email</span>
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={email}
                      onChange={(event) => { setEmail(event.target.value); setCodeMessage(null); }}
                      className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
                    />
                  </label>
                ) : null}
                <label className="block space-y-2">
                  <span className="text-sm text-builder-muted">Reset code</span>
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9 ]*"
                    maxLength={12}
                    value={resetCode}
                    onChange={(event) => { setResetCode(event.target.value); setCodeMessage(null); }}
                    className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-lg tracking-[0.3em]"
                  />
                </label>
                {codeMessage ? <p role="alert" className="text-sm text-red-400">{codeMessage}</p> : null}
                <button
                  type="submit"
                  disabled={codeSubmitting}
                  className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {codeSubmitting ? "Checking code..." : "Continue"}
                </button>
              </form>
            ) : null}

            {isCodeMode ? (
              <Link
                href="/auth/reset-password?mode=request"
                className="mt-4 block text-center text-sm text-builder-muted underline hover:text-white"
              >
                Need a new code? Send one
              </Link>
            ) : requestState !== "success" ? (
              <Link
                href="/auth/reset-password?mode=code"
                className="mt-4 block text-center text-sm text-builder-muted underline hover:text-white"
              >
                Already have a code? Enter it
              </Link>
            ) : null}

            <Link
              href="/login"
              className="mt-6 inline-flex w-full items-center justify-center rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold text-builder-text transition-colors hover:border-builder-accent hover:text-white"
            >
              Back to sign in
            </Link>
          </>
        ) : null}

        {!isRequestMode && state === "checking" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Checking your reset link...</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              Please wait while we verify your password reset request.
            </p>
          </>
        ) : null}

        {!isRequestMode && state === "awaiting-confirmation" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Continue password recovery</h1>
            <p className="mt-4 text-sm text-builder-muted">Verify this email link to set a new password for its Saker account.</p>
            <button onClick={() => { setState("checking"); setConfirmedIntent(true); }} className="mt-6 w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">Verify reset link</button>
          </>
        ) : null}

        {!isRequestMode && (state === "ready" || state === "submitting") ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Set a new password</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              {accountEmail ? (
                <>This sets a new password for <strong className="break-words text-builder-text">{accountEmail}</strong>. If that is not your account, close this page and do not continue.</>
              ) : (
                "Enter your new password to finish recovering your account."
              )}
            </p>

            <form onSubmit={handleSubmit} className="mt-8 space-y-4">
              <label className="block space-y-2">
                <span className="text-sm text-builder-muted">New password</span>
                <input
                  type="password"
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={MAX_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
                />
              </label>
              <PasswordChecklist password={password} />

              <label className="block space-y-2">
                <span className="text-sm text-builder-muted">Confirm new password</span>
                <input
                  type="password"
                  required
                  minLength={MIN_PASSWORD_LENGTH}
                  maxLength={MAX_PASSWORD_LENGTH}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
                />
              </label>

              {errorMessage ? <p className="text-sm text-red-400">{errorMessage}</p> : null}

              <button
                type="submit"
                disabled={state === "submitting"}
                className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity hover:bg-builder-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
              >
                {state === "submitting" ? "Resetting password..." : "Reset password"}
              </button>
            </form>
          </>
        ) : null}

        {!isRequestMode && state === "mfa" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Confirm it&apos;s you</h1>
            <form onSubmit={handleMfaSubmit} className="mt-8 space-y-4">
              <label className="block space-y-2">
                <span className="text-sm text-builder-muted">Authenticator code</span>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={7}
                  value={mfaCode}
                  onChange={(event) => setMfaCode(event.target.value)}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-lg tracking-[0.3em]"
                />
              </label>
              {errorMessage ? <p role="alert" className="text-sm text-builder-muted">{errorMessage}</p> : null}
              <button type="submit" className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">
                Finish reset
              </button>
            </form>
          </>
        ) : null}

        {!isRequestMode && state === "other-account" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">This link is for a different account</h1>
            <p role="status" className="mt-4 text-sm leading-6 text-builder-muted">
              {accountEmail ? <>You are still signed in as <strong className="break-words text-builder-text">{accountEmail}</strong>. </> : null}
              To reset the other account&apos;s password, sign out, then ask for a new reset email.
            </p>
            <Link
              href="/dashboard"
              className="mt-6 block w-full rounded-xl bg-builder-accent px-4 py-2 text-center text-sm font-semibold text-white"
            >
              Stay in my account
            </Link>
            <SignOutForm className="mt-3">
              <button type="submit" className="w-full rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold">
                Sign out
              </button>
            </SignOutForm>
          </>
        ) : null}

        {!isRequestMode && state === "invalid" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Reset link unavailable</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">{errorMessage}</p>
            <div className="mt-8 flex flex-col gap-3">
              <Link
                href="/auth/reset-password?mode=code"
                className="rounded-xl bg-builder-accent px-4 py-2 text-center text-sm font-semibold text-white transition-opacity hover:bg-builder-accent-hover"
              >
                Enter a reset code
              </Link>
              <Link
                href="/auth/reset-password?mode=request"
                className="rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold text-builder-text transition-colors hover:border-builder-accent hover:text-white"
              >
                Request a new reset email
              </Link>
              <Link
                href="/login"
                className="rounded-xl border border-builder-border px-4 py-2 text-center text-sm font-semibold text-builder-text transition-colors hover:border-builder-accent hover:text-white"
              >
                Back to sign in
              </Link>
            </div>
          </>
        ) : null}
        {!isRequestMode && state === "signout-pending" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Finish securing your account</h1>
            <p role="alert" className="mt-4 text-sm text-builder-muted">{errorMessage}</p>
            <button onClick={() => { setState("submitting"); void finishSignOut(); }} className="mt-6 w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">End all sessions</button>
          </>
        ) : null}

        {!isRequestMode && state === "success" ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">Password reset complete</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              Your password has been reset. Please sign in with your new password.
              Reconnect your AI connections using the same AI login.
            </p>
            <Link
              href="/login"
              className="mt-8 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity hover:bg-builder-accent-hover"
            >
              Continue to sign in
            </Link>
          </>
        ) : null}
      </div>
    </div>
  );
}
