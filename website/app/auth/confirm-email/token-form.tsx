"use client";
import { useState } from "react";

import { PasswordChecklist } from "@/components/auth/CredentialFields";
import { MAX_PASSWORD_LENGTH, passwordPolicyError } from "@/lib/auth/password-policy";

/** `askPassword`: the link confirms a new account, which gets its password here. */
export default function ConfirmationTokenForm({ fields, askPassword }: { fields: Record<string, string>; askPassword: boolean }) {
  const [pending, setPending] = useState(false);
  const [password, setPassword] = useState("");
  const ready = !askPassword || passwordPolicyError(password) === null;
  return <form method="post" action="/auth/confirm" className="mt-6 space-y-4" onSubmit={() => setPending(true)}>
    {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    {askPassword ? <label className="block space-y-2">
      <span className="text-sm text-builder-muted">Password for your Saker account</span>
      <input type="password" name="password" autoComplete="new-password" required maxLength={MAX_PASSWORD_LENGTH} value={password} onChange={(event) => setPassword(event.target.value)} className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm" />
      <PasswordChecklist password={password} />
    </label> : null}
    <button type="submit" disabled={pending || !ready} className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{pending ? "Confirming..." : "Confirm email"}</button>
  </form>;
}
