"use client";

import { useActionState } from "react";

import SubmitButton from "@/app/ops/_components/form-state";
import TurnstileWidget from "@/components/auth/TurnstileWidget";

import { startAdminTotpEnrollment, verifyAdminTotp, type EnrollState, type VerifyState } from "./actions";

const input =
  "mt-2 w-40 rounded-xl border border-builder-border bg-builder-bg px-3 py-2 font-mono text-lg tracking-[0.3em] text-builder-text";

export function VerifyTotp({ factorId, nextPath, intro }: { factorId: string; nextPath: string; intro?: string }) {
  const [state, action] = useActionState<VerifyState, FormData>(verifyAdminTotp, { message: "" });
  return (
    <form action={action} className="space-y-4">
      <p className="text-sm text-builder-muted">{intro ?? "Enter the current 6-digit code from your authenticator app."}</p>
      <input type="hidden" name="factorId" value={factorId} />
      <input type="hidden" name="next" value={nextPath} />
      <label className="block text-sm text-builder-text">
        Code
        <input
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          className={input}
        />
      </label>
      {state.message ? (
        <p role="alert" className="text-sm text-red-400">
          {state.message}
        </p>
      ) : null}
      <SubmitButton idleLabel="Verify" pendingLabel="Checking..." />
    </form>
  );
}

export function EnrollTotp({ nextPath, additional = false }: { nextPath: string; additional?: boolean }) {
  const [state, action] = useActionState<EnrollState, FormData>(startAdminTotpEnrollment, { status: "idle", message: "" });
  if (state.status === "enrolling") {
    return (
      <div className="space-y-6">
        <p className="text-sm text-builder-muted">Scan this code with your authenticator app, or type the key by hand.</p>
        {/* Supabase returns the QR code as an SVG data URL. */}
        <img src={state.qrCode} alt="Authenticator QR code" width={192} height={192} className="rounded-xl bg-white p-2" />
        <p className="break-all font-mono text-xs text-builder-text">{state.secret}</p>
        <VerifyTotp factorId={state.factorId} nextPath={nextPath} intro="Then enter the 6-digit code it shows to finish." />
      </div>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <p className="text-sm text-builder-muted">
        {additional
          ? "Add another authenticator, for example a backup device. Confirm your password first."
          : "This account has no authenticator yet. Set one up once; you will be asked for a code each time you sign in to the console, and again every 12 hours. Confirm your password first."}
      </p>
      <label className="block text-sm text-builder-text">
        Current password
        <input
          type="password"
          name="password"
          required
          autoComplete="current-password"
          maxLength={256}
          className="mt-2 w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-builder-text"
        />
      </label>
      <TurnstileWidget className="min-h-[65px]" />
      {state.message ? (
        <p role="alert" className="text-sm text-red-400">
          {state.message}
        </p>
      ) : null}
      <SubmitButton idleLabel={additional ? "Add an authenticator" : "Set up an authenticator"} pendingLabel="Starting..." />
    </form>
  );
}
