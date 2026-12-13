"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import FormField from "@/app/ops/_components/form-field";
import { INITIAL_REPORT_ACTION_STATE } from "@/app/ops/reports/action-state";
import { resolveFederationReportAction } from "@/app/ops/reports/actions";

function ActionButton({ value, label, danger }: { value: string; label: string; danger?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      name="fed_action"
      value={value}
      disabled={pending}
      className={
        danger
          ? "rounded-xl border border-red-500/50 px-4 py-2 text-sm font-semibold text-red-400 disabled:cursor-not-allowed disabled:opacity-60"
          : "rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text disabled:cursor-not-allowed disabled:opacity-60"
      }
    >
      {label}
    </button>
  );
}

/** Resolve, dismiss or block the whole server, for one report from another server. */
export default function FederationReportForm({ reportId, server }: { reportId: string; server: string }) {
  const [state, formAction] = useActionState(resolveFederationReportAction, INITIAL_REPORT_ACTION_STATE);

  return (
    <form action={formAction} className="mt-4 rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
      <input type="hidden" name="report_id" value={reportId} />
      <FormField label="Reviewer note">
        <textarea
          name="note"
          required
          maxLength={1000}
          rows={2}
          placeholder="What you did, for example: told the other server's operator"
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
        />
      </FormField>
      {state.message ? (
        <p className={`mt-3 text-sm ${state.status === "error" ? "text-red-400" : "text-green-400"}`}>{state.message}</p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <ActionButton value="dismiss" label="Dismiss" />
        <ActionButton value="resolve" label="Resolve" />
        <ActionButton value="block_server" label={`Block ${server}`} danger />
      </div>
    </form>
  );
}
