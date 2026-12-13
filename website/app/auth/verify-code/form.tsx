"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { SIGNUP_CODE_LENGTH } from "@/lib/auth/auth-messages";
import { TURNSTILE_SITE_KEY } from "@/lib/auth/turnstile";
import {
  forgetPendingSignup,
  resendSignupCode,
  verifySignupCode,
  type ResendCodeResult,
} from "./actions";

function VerifyButton({ disabled }: { disabled: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      className="w-full rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
    >
      {pending ? "Verifying..." : "Verify"}
    </button>
  );
}

/**
 * Enter the 6-digit code from the sign-up email (the app's VerifyEmailScreen).
 * A sixth digit submits. "Resend code" waits 60 s between sends and passes a
 * fresh Turnstile token; `sendOnOpen` requests one code as soon as the check
 * is ready (sign-in found the email unconfirmed).
 */
export default function VerifyCodeForm({
  next,
  initialCooldown,
  sendOnOpen,
}: {
  next: string;
  initialCooldown: number;
  sendOnOpen: boolean;
}) {
  const [verifyState, verifyAction] = useActionState(verifySignupCode, { message: "" });
  const [resendState, resendAction, resending] = useActionState<ResendCodeResult, FormData>(resendSignupCode, {
    ok: false,
    message: "",
    cooldown: initialCooldown,
    attempt: 0,
  });
  const [code, setCode] = useState("");
  const [secondsLeft, setSecondsLeft] = useState(initialCooldown);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const verifyForm = useRef<HTMLFormElement>(null);
  const resendForm = useRef<HTMLFormElement>(null);
  const autoSent = useRef(false);

  const [notice, setNotice] = useState<{ error?: string; info?: string }>({});

  // Restart the countdown from each completed resend; its result is the latest notice.
  useEffect(() => {
    if (resendState.attempt === 0) return;
    setSecondsLeft(resendState.cooldown);
    setNotice(resendState.ok ? { info: resendState.message } : { error: resendState.message });
    if (resendState.ok) setCode("");
  }, [resendState]);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = window.setTimeout(() => setSecondsLeft((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [secondsLeft]);

  // A failed check clears the field, as in the app.
  useEffect(() => {
    if (!verifyState.message) return;
    setCode("");
    setNotice({ error: verifyState.message });
  }, [verifyState]);

  const captchaReady = !TURNSTILE_SITE_KEY || Boolean(captchaToken);
  useEffect(() => {
    if (!sendOnOpen || autoSent.current || !captchaReady) return;
    autoSent.current = true;
    resendForm.current?.requestSubmit();
  }, [sendOnOpen, captchaReady]);

  const { error, info } = notice;
  const codeComplete = code.length === SIGNUP_CODE_LENGTH;

  return (
    <>
      <form ref={verifyForm} action={verifyAction} className="mt-6 space-y-4">
        <input type="hidden" name="next" value={next} />
        <label className="block space-y-2">
          <span className="sr-only">6-digit code</span>
          <input
            name="code"
            value={code}
            onChange={(event) => {
              const digits = event.target.value.replace(/\D/g, "").slice(0, SIGNUP_CODE_LENGTH);
              setCode(digits);
              if (notice.error) setNotice({});
              if (digits.length === SIGNUP_CODE_LENGTH) {
                // Submit after React commits the sixth digit.
                window.setTimeout(() => verifyForm.current?.requestSubmit(), 0);
              }
            }}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            placeholder="000000"
            maxLength={SIGNUP_CODE_LENGTH}
            pattern={`\\d{${SIGNUP_CODE_LENGTH}}`}
            required
            aria-label="6-digit code"
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-3 text-center text-2xl font-bold tracking-[0.5em]"
          />
        </label>
        {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}
        {info ? <p role="status" className="text-sm text-green-300">{info}</p> : null}
        <VerifyButton disabled={!codeComplete || resending} />
      </form>

      <form ref={resendForm} action={resendAction} className="mt-4 space-y-3">
        <TurnstileWidget onToken={setCaptchaToken} />
        <button
          type="submit"
          disabled={resending || secondsLeft > 0 || !captchaReady}
          className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {resending ? "Sending..." : secondsLeft > 0 ? `Resend code in ${secondsLeft}s` : "Resend code"}
        </button>
      </form>

      <form action={forgetPendingSignup} className="mt-2">
        <input type="hidden" name="next" value={next} />
        <button type="submit" className="w-full px-4 py-2 text-sm text-builder-muted hover:text-white">
          Use a different email
        </button>
      </form>

      <p className="mt-4 text-center text-xs leading-5 text-builder-muted">
        Can&apos;t find it? Check your spam folder. Codes expire after one hour.
      </p>
    </>
  );
}
