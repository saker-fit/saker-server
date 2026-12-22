"use client";

import { useActionState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { INITIAL_OPS_ACTION_STATE, type OpsActionState } from "@/app/ops/_components/action-state";
import { buttonDanger, buttonPrimary, buttonSecondary } from "@/app/ops/_components/page-header";

type Action = (state: OpsActionState, formData: FormData) => Promise<OpsActionState>;

/**
 * A form that runs one admin server action and says what happened beside its
 * buttons, without leaving the page.
 */
export function ActionForm({
  action,
  hidden,
  children,
  className,
}: {
  action: Action;
  hidden?: Record<string, string>;
  children: ReactNode;
  className?: string;
}) {
  const [state, formAction] = useActionState(action, INITIAL_OPS_ACTION_STATE);
  return (
    <form action={formAction} className={className}>
      {hidden ? Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />) : null}
      {children}
      {state.message ? (
        <p role="status" className={`mt-2 text-sm ${state.status === "error" ? "text-red-300" : "text-emerald-300"}`}>
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

/** A submit button that knows when its form is busy. Several can share a form through name and value. */
export function ActionButton({
  label,
  pendingLabel,
  name,
  value,
  tone = "secondary",
  className,
}: {
  label: string;
  pendingLabel?: string;
  name?: string;
  value?: string;
  tone?: "primary" | "secondary" | "danger";
  className?: string;
}) {
  const { pending, data } = useFormStatus();
  const mine = pending && (!name || data?.get(name) === value);
  const style = tone === "primary" ? buttonPrimary : tone === "danger" ? buttonDanger : buttonSecondary;
  return (
    <button type="submit" name={name} value={value} disabled={pending} className={[style, className].filter(Boolean).join(" ")}>
      {mine ? pendingLabel ?? "Working…" : label}
    </button>
  );
}
