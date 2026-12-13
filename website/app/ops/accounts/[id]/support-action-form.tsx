"use client";

import { useActionState } from "react";

import SubmitButton from "@/app/ops/_components/form-state";
import { runSupportAction, type SupportActionResult } from "@/app/ops/accounts/[id]/actions";
import { DELETION_CONFIRM_WORD, REASON_MAX_LENGTH, REASON_MIN_LENGTH, type SupportAction } from "@/lib/admin/support-rules";

const INITIAL: SupportActionResult = { ok: false, message: "" };
const FIELD = "w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]";
const LABEL = "mb-1 block text-xs uppercase tracking-[0.3em] text-builder-muted";

/**
 * The form for one support action. It stays closed until opened, asks for a
 * reason every time, and for an action that cannot be undone also asks the
 * admin to type a word.
 */
export default function SupportActionForm({
  accountId,
  action,
  submitLabel,
  categories,
}: {
  accountId: string;
  action: SupportAction;
  submitLabel: string;
  /** Options for "what is this for", when the action needs one. */
  categories?: ReadonlyArray<{ value: string; label: string }>;
}) {
  const [result, formAction] = useActionState(runSupportAction, INITIAL);
  const irreversible = action === "retry_deletion";

  return (
    <details className="mt-3 rounded-2xl border border-builder-border">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-semibold text-builder-text">{submitLabel}…</summary>
      <form action={formAction} className="space-y-3 border-t border-builder-border p-4">
        <input type="hidden" name="account_id" value={accountId} />
        <input type="hidden" name="action" value={action} />
        {categories ? (
          <label className="block">
            <span className={LABEL}>What is it for</span>
            <select name="category" required defaultValue="" className={FIELD}>
              <option value="" disabled>
                Choose one
              </option>
              {categories.map((category) => (
                <option key={category.value} value={category.value}>
                  {category.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="block">
          <span className={LABEL}>Reason (kept in the audit log)</span>
          <textarea name="reason" required minLength={REASON_MIN_LENGTH} maxLength={REASON_MAX_LENGTH} rows={2} className={FIELD} />
        </label>
        {irreversible ? (
          <label className="block">
            <span className={LABEL}>Type {DELETION_CONFIRM_WORD} to confirm. This cannot be undone.</span>
            <input name="confirm" required autoComplete="off" className={FIELD} />
          </label>
        ) : null}
        <SubmitButton
          idleLabel={submitLabel}
          pendingLabel="Working…"
          className={
            irreversible
              ? "rounded-xl border border-red-400/50 bg-red-500/15 px-4 py-2 text-sm font-semibold text-red-100 transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              : undefined
          }
        />
        {result.message ? (
          <p role={result.ok ? "status" : "alert"} className={"text-sm " + (result.ok ? "text-emerald-200" : "text-red-200")}>
            {result.message}
          </p>
        ) : null}
      </form>
    </details>
  );
}
