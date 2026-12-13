"use client";

import Link from "next/link";
import { useActionState } from "react";

import SubmitButton from "@/app/ops/_components/form-state";
import TurnstileWidget from "@/components/auth/TurnstileWidget";
import { deleteAccountAction } from "@/app/delete-account/actions";

type DeleteAccountFormState = {
  ok: boolean;
  message: string;
};

const initialState: DeleteAccountFormState = {
  ok: false,
  message: "",
};

export default function DeleteAccountForm({ initialError = "" }: { initialError?: string }) {
  const [state, formAction] = useActionState(deleteAccountAction, {
    ...initialState,
    message: initialError,
  });
  const message = state.message.trim();

  return (
    <form action={formAction} className="mt-6 rounded-3xl border border-builder-border bg-builder-surface/80 p-6">
      <label className="flex items-start gap-3 text-sm leading-6 text-builder-muted">
        <input
          type="checkbox"
          name="acknowledge"
          required
          className="mt-1 h-4 w-4 rounded border border-builder-border bg-builder-bg text-red-500"
        />
        <span>
          I understand this permanently deletes my Saker account and app-controlled cloud data.
        </span>
      </label>

      <label className="mt-5 block space-y-2">
        <span className="text-sm text-builder-muted">Current password</span>
        <input type="password" name="password" required autoComplete="current-password" maxLength={256}
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm" />
      </label>
      <p className="mt-2 text-sm text-builder-muted">Confirm your password to authorize this permanent deletion.</p>
      <TurnstileWidget className="mt-4 min-h-[65px]" />

      <label className="mt-5 block space-y-2">
        <span className="text-sm text-builder-muted">Type DELETE to confirm</span>
        <input
          type="text"
          name="confirmation"
          required
          autoComplete="off"
          autoCapitalize="characters"
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm tracking-[0.2em]"
        />
      </label>

      {message ? (
        <p className="mt-4 text-sm text-red-400" role="alert" aria-live="polite">
          {message}
        </p>
      ) : null}

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Link href="/account-deletion" className="text-sm text-builder-muted hover:text-builder-text">
          Review the public deletion details
        </Link>
        <SubmitButton
          idleLabel="Delete account"
          pendingLabel="Deleting..."
          className="rounded-xl bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-opacity hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-60"
        />
      </div>
    </form>
  );
}
