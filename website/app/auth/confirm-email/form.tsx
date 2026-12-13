"use client";
import { useActionState } from "react";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { resendConfirmation } from "./actions";

export default function ConfirmationForm({ origin }: { origin: string }) {
  const [state, action, pending] = useActionState(resendConfirmation, { ok: false, message: "" });
  return <form action={action} className="mt-6 space-y-4">
    <input type="hidden" name="authOrigin" value={origin} />
    <label className="block space-y-2"><span>Email address</span>
      <input type="email" name="email" autoComplete="email" required maxLength={254} className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2" />
    </label>
    <TurnstileWidget />
    {state.message && <p role="status" className={state.ok ? "text-green-300" : "text-red-300"}>{state.message}</p>}
    <button disabled={pending} className="w-full rounded-xl bg-builder-accent px-4 py-3 font-semibold disabled:opacity-50">{pending ? "Sending…" : "Send a new code"}</button>
  </form>;
}
