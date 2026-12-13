"use client";

import { useActionState } from "react";

import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import type { ReportActionState } from "@/app/ops/reports/action-state";
import { INITIAL_REPORT_ACTION_STATE } from "@/app/ops/reports/action-state";
import type { AdminReport } from "@/lib/admin/reports";

export default function ReportActionForm({
  title,
  description,
  action,
  report,
  noteRequired,
  targetId,
}: {
  title: string;
  description: string;
  action: (state: ReportActionState, formData: FormData) => Promise<ReportActionState>;
  report: AdminReport;
  noteRequired: boolean;
  targetId?: string | null;
}) {
  const resolvedTargetId = targetId ?? report.targetId;
  const [state, formAction] = useActionState(action, INITIAL_REPORT_ACTION_STATE);

  return (
    <form action={formAction} className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
      <input type="hidden" name="report_id" value={report.id} />
      <input type="hidden" name="report_reason" value={report.reason} />
      <input type="hidden" name="target_type" value={report.targetType} />
      <input type="hidden" name="target_id" value={resolvedTargetId ?? ""} />
      <input type="hidden" name="target_owner_user_id" value={report.targetOwnerUserId ?? ""} />
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold">{title}</h3>
          <p className="mt-1 text-sm text-builder-muted">{description}</p>
        </div>
      </div>
      <FormField label={noteRequired ? "Reviewer note" : "Reviewer note (optional)"} className="mt-4">
        <textarea
          name="note"
          required={noteRequired}
          rows={3}
          placeholder={noteRequired ? "Explain the action taken" : "Optional operator note"}
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
        />
      </FormField>
      {state.message ? (
        <p className={`mt-3 text-sm ${state.status === "error" ? "text-red-400" : "text-green-400"}`}>{state.message}</p>
      ) : null}
      <div className="mt-4 flex items-center justify-end">
        <SubmitButton idleLabel={title} pendingLabel="Saving..." />
      </div>
    </form>
  );
}