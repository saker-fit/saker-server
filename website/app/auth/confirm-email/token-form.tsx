"use client";
import { useState } from "react";

export default function ConfirmationTokenForm({ fields }: { fields: Record<string, string> }) {
  const [pending, setPending] = useState(false);
  return <form method="post" action="/auth/confirm" className="mt-6" onSubmit={() => setPending(true)}>
    {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    <button type="submit" disabled={pending} className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{pending ? "Confirming..." : "Confirm email"}</button>
  </form>;
}
