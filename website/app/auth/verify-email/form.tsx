"use client";

import { useActionState } from "react";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { sendEmailOwnershipLink } from "./actions";

export default function VerifyEmailForm() {
  const [state, action, pending] = useActionState(sendEmailOwnershipLink, { ok: false, message: "" });
  return <form action={action} className="mt-6 space-y-4">
    <TurnstileWidget />
    {state.message && <p role="status" className={state.ok ? "text-green-300" : "text-red-300"}>{state.message}</p>}
    <button disabled={pending} className="w-full rounded-xl bg-builder-accent px-4 py-3 font-semibold disabled:opacity-50">{pending ? "Sending…" : "Send verification link"}</button>
  </form>;
}
