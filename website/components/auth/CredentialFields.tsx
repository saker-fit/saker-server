"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { emailValidationError } from "@/lib/auth/auth-messages";
import {
  MAX_PASSWORD_LENGTH,
  NEW_PASSWORD_CHECKLIST,
  newPasswordChecks,
} from "@/lib/auth/password-policy";
import { holdTypedPassword } from "@/lib/auth/typed-password";

const inputClass = "w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm";

/** The new-password rules, ticked off as the person types. */
export function PasswordChecklist({ password }: { password: string }) {
  const checks = newPasswordChecks(password);
  return (
    <ul aria-label="Password requirements" className="space-y-1 pt-1 text-xs">
      {NEW_PASSWORD_CHECKLIST.map(({ key, label }) => (
        <li
          key={key}
          data-met={checks[key] ? "true" : "false"}
          className={checks[key] ? "text-green-300" : "text-builder-muted"}
        >
          <span aria-hidden="true">{checks[key] ? "✓" : "○"}</span> {label}
          <span className="sr-only">{checks[key] ? " (met)" : " (not met)"}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The email typed last in this tab. A refused sign-in redirects back to /login,
 * which rebuilds the fields; the address is then put back. Memory only.
 */
let lastEmail = "";

/**
 * Email and password inputs for the sign-in and create-account forms. Email
 * is checked inline after the field is left; create mode shows the
 * new-password checklist live.
 */
export default function CredentialFields({ mode, keepEmail = false }: { mode: "sign-in" | "create"; keepEmail?: boolean }) {
  const isCreate = mode === "create";
  const [email, setEmail] = useState(() => (keepEmail ? lastEmail : ""));
  const [emailTouched, setEmailTouched] = useState(false);
  const [password, setPassword] = useState("");
  // The code page after sign-up needs the password once more.
  useEffect(() => {
    if (isCreate) holdTypedPassword(email, password);
  }, [isCreate, email, password]);
  const emailError = emailTouched ? emailValidationError(email) : null;

  return (
    <>
      <label className="block space-y-2">
        <span className="text-sm text-builder-muted">Email</span>
        <input
          type="email"
          name="email"
          autoComplete="email"
          required
          maxLength={254}
          value={email}
          onChange={(event) => {
            lastEmail = event.target.value;
            setEmail(event.target.value);
          }}
          onBlur={() => setEmailTouched(true)}
          aria-invalid={emailError ? true : undefined}
          aria-describedby={emailError ? "email-error" : undefined}
          className={inputClass}
        />
        {emailError ? (
          <span id="email-error" role="alert" className="block text-xs text-red-400">
            {emailError}
          </span>
        ) : null}
      </label>
      <label className="block space-y-2">
        <span className="flex items-center justify-between gap-3 text-sm text-builder-muted">
          <span>Password</span>
          {isCreate ? null : (
            <Link
              href="/auth/reset-password?mode=request"
              prefetch={false}
              className="font-medium text-builder-accent transition-colors hover:text-builder-accent-hover"
            >
              Forgot password?
            </Link>
          )}
        </span>
        <input
          type="password"
          name="password"
          autoComplete={isCreate ? "new-password" : "current-password"}
          maxLength={MAX_PASSWORD_LENGTH}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          className={inputClass}
        />
      </label>
      {isCreate ? <PasswordChecklist password={password} /> : null}
    </>
  );
}
