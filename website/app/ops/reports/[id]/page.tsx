import Link from "next/link";
import { notFound } from "next/navigation";

import FilterBar from "@/app/ops/_components/filter-bar";
import ReportActionForm from "@/app/ops/reports/[id]/ReportActionForm";
import {
  dismissReportAction,
  hideCommentAction,
  hideMemberEventAction,
  hidePostAction,
  liftSocialSuspensionAction,
  markReportUnderReviewAction,
  resolveReportNoActionAction,
  restoreCommentAction,
  restorePostAction,
  showMemberEventAction,
  suspendSocialAccountAction,
} from "@/app/ops/reports/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { getReportDetail, reportTargetLabel, type AdminReport } from "@/lib/admin/reports";

type SnapshotValue = string | number | boolean | null | SnapshotValue[] | { [key: string]: SnapshotValue };

function statusBadge(status: string | null) {
  const normalized = status ?? "open";
  const colors: Record<string, string> = {
    open: "border-yellow-500/40 text-yellow-400",
    under_review: "border-blue-500/40 text-blue-400",
    resolved: "border-green-500/40 text-green-400",
  };

  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] ${colors[normalized] ?? colors.open}`}
    >
      {normalized.replaceAll("_", " ")}
    </span>
  );
}

function formatDate(value: string | null) {
  return value ? new Date(value).toLocaleString() : "—";
}

function asObject(value: SnapshotValue | null | undefined): Record<string, SnapshotValue> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as Record<string, SnapshotValue>;
}

function asScalarText(value: SnapshotValue | null | undefined) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return null;
}

function pickText(snapshot: SnapshotValue | null | undefined, keys: string[], depth = 0): string | null {
  if (!snapshot || depth > 4) {
    return null;
  }

  const object = asObject(snapshot);
  if (object) {
    for (const key of keys) {
      const value = object[key];
      const text = asScalarText(value);
      if (text) {
        return text;
      }
    }

    for (const value of Object.values(object)) {
      const nested = pickText(value, keys, depth + 1);
      if (nested) {
        return nested;
      }
    }
  }

  if (Array.isArray(snapshot)) {
    for (const item of snapshot) {
      const nested = pickText(item, keys, depth + 1);
      if (nested) {
        return nested;
      }
    }
  }

  return null;
}

function collectFallbackText(snapshot: SnapshotValue | null | undefined, depth = 0, results = new Set<string>()) {
  if (!snapshot || depth > 3 || results.size >= 4) {
    return results;
  }

  const scalarText = asScalarText(snapshot);
  if (scalarText) {
    results.add(scalarText);
    return results;
  }

  if (Array.isArray(snapshot)) {
    snapshot.forEach((item) => collectFallbackText(item, depth + 1, results));
    return results;
  }

  const object = asObject(snapshot);
  if (!object) {
    return results;
  }

  Object.values(object).forEach((value) => collectFallbackText(value, depth + 1, results));
  return results;
}

function getPreviewFieldDefinitions(targetType: string) {
  if (targetType === "comment") {
    return [
      { label: "Comment", keys: ["body", "text", "content", "comment", "message", "caption"] },
      { label: "Context", keys: ["post_title", "parent_post_title", "thread_title", "reply_to_text"] },
    ];
  }

  if (targetType === "user_profile" || targetType === "user") {
    return [
      { label: "Display name", keys: ["display_name", "name"] },
      { label: "Username", keys: ["username", "handle"] },
      { label: "Bio", keys: ["bio", "about", "summary", "headline", "description"] },
    ];
  }

  if (targetType === "member_event") {
    return [
      { label: "Event", keys: ["name"] },
      { label: "Date", keys: ["date"] },
      { label: "Place", keys: ["location"] },
      { label: "Kind", keys: ["sport_key"] },
      { label: "Event page", keys: ["official_url"] },
    ];
  }

  return [
    { label: "Title", keys: ["title", "headline"] },
    { label: "Body", keys: ["body", "text", "content", "caption", "message", "description"] },
  ];
}

function buildPreviewFields(report: AdminReport) {
  const fields = getPreviewFieldDefinitions(report.targetType)
    .map((field) => ({
      label: field.label,
      value: pickText(report.targetPreviewPayload, field.keys),
    }))
    .filter((field) => field.value);

  if (fields.length > 0) {
    return fields;
  }

  return Array.from(collectFallbackText(report.targetPreviewPayload)).map((value, index) => ({
    label: index === 0 ? "Preview" : `Preview ${index + 1}`,
    value,
  }));
}

function isProfileReportTargetType(targetType: string) {
  return targetType === "user_profile" || targetType === "user";
}

export default async function ReportDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireAdminPage(`/ops/reports/${id}`);

  const detail = await getReportDetail(id);
  if (!detail) {
    notFound();
  }

  const { report, sameTargetHistory, moderationLogs, adminAuditLogs, media } = detail;
  const isProfileReport = isProfileReportTargetType(report.targetType);
  const ownerDisplay = pickText(report.targetOwnerPayload ?? report.targetPreviewPayload, [
    "display_name",
    "username",
    "name",
    "handle",
  ]);
  const previewFields = buildPreviewFields(report);
  const accountTargetId = isProfileReport ? report.targetId : report.targetOwnerUserId;
  const suspendDescription = isProfileReport
    ? "Suspend the reported profile at the account level. This does not hide content or resolve the report by itself."
    : "Suspend the owner account behind this reported post/comment. This is an account-level action and does not hide or resolve the reported content by itself.";

  return (
    <>
      <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops / Reports</p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="font-headline text-3xl font-bold tracking-tight capitalize">{reportTargetLabel(report.targetType)} report</h1>
          {statusBadge(report.status)}
          <span className="inline-block rounded-full border border-builder-border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-builder-muted">
            {report.reason}
          </span>
        </div>
        <p className="mt-2 text-xs uppercase tracking-[0.28em] text-builder-muted">
          report {report.id} · target {report.targetId}
        </p>
        <div className="mt-4 flex gap-3">
          <Link
            href="/ops/reports"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Back to Reports
          </Link>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-2">
        <FilterBar title="Report Metadata" description="Core report state and reviewer metadata.">
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-builder-muted">Status</dt>
              <dd className="mt-1 text-builder-text">{report.status}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Resolution</dt>
              <dd className="mt-1 text-builder-text">{report.resolutionState ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Created</dt>
              <dd className="mt-1 text-builder-text">{formatDate(report.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Updated</dt>
              <dd className="mt-1 text-builder-text">{formatDate(report.updatedAt)}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Reviewed</dt>
              <dd className="mt-1 text-builder-text">{formatDate(report.reviewedAt)}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Reviewer</dt>
              <dd className="mt-1 break-all text-builder-text">{report.reviewerUserId ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Reporter</dt>
              <dd className="mt-1 break-all text-builder-text">{report.reporterUserId ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-builder-muted">Same-target history</dt>
              <dd className="mt-1 text-builder-text">{sameTargetHistory.length}</dd>
            </div>
          </dl>
          <div className="mt-4 space-y-3">
            <div>
              <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Reporter note</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-builder-text">{report.reporterNote ?? "—"}</p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Reviewer note</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-builder-text">{report.reviewerNote ?? "—"}</p>
            </div>
          </div>
        </FilterBar>

        <FilterBar title="Target Owner" description="Owner snapshot captured by the backend control-plane.">
          <p className="text-sm text-builder-text">
            {ownerDisplay ?? "Unknown owner"}
            {report.targetOwnerUserId ? ` · ${report.targetOwnerUserId}` : ""}
          </p>
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-builder-bg p-4 text-xs text-builder-muted">
            {JSON.stringify(report.targetOwnerPayload ?? {}, null, 2)}
          </pre>
        </FilterBar>
      </section>

      <section className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <FilterBar title="Target Preview" description="Snapshot captured at report time.">
          {previewFields.length === 0 ? (
            <p className="text-sm text-builder-muted">No safe preview fields were included in the backend snapshot.</p>
          ) : (
            <div className="space-y-4">
              {previewFields.map((field) => (
                <div key={field.label}>
                  <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">{field.label}</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm text-builder-text">{field.value}</p>
                </div>
              ))}
            </div>
          )}
          <pre className="mt-4 overflow-x-auto rounded-2xl bg-builder-bg p-4 text-xs text-builder-muted">
            {JSON.stringify(report.targetPreviewPayload ?? {}, null, 2)}
          </pre>
        </FilterBar>

        <FilterBar
          title="Media Preview"
          description="Signed for 5 minutes for this view only, and recorded in the admin audit log. Reload to sign again."
        >
          {media.error ? (
            <p className="text-sm text-red-300">{media.error}</p>
          ) : media.previews.length === 0 ? (
            <p className="text-sm text-builder-muted">No media preview available.</p>
          ) : (
            <div className="space-y-4">
              {media.previews.map((preview) => (
                <div key={`${preview.bucket}/${preview.path}`} className="space-y-2">
                  <img
                    src={preview.url}
                    alt="Reported content preview"
                    referrerPolicy="no-referrer"
                    className="max-h-80 w-full rounded-2xl border border-builder-border object-contain"
                  />
                  <a
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="block break-all text-xs text-blue-300 underline"
                  >
                    {preview.bucket}/{preview.path}
                  </a>
                </div>
              ))}
            </div>
          )}
          {media.unavailable > 0 ? (
            <p className="mt-3 text-xs text-builder-muted">
              {media.unavailable} media reference{media.unavailable === 1 ? "" : "s"} could not be previewed.
            </p>
          ) : null}
        </FilterBar>
      </section>

      <FilterBar title="Same-Target Reason History" description="All report rows for this target when available from the backend.">
        <div className="space-y-3">
          {sameTargetHistory.length === 0 ? (
            <p className="text-sm text-builder-muted">No same-target history found.</p>
          ) : (
            sameTargetHistory.map((item) => (
              <article key={item.id} className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
                <div className="flex flex-wrap items-center gap-3">
                  {statusBadge(item.status)}
                  <span className="text-sm font-semibold text-builder-text">{item.reason}</span>
                  <span className="text-xs text-builder-muted">{formatDate(item.createdAt)}</span>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm text-builder-muted">{item.reporterNote ?? "No reporter note."}</p>
              </article>
            ))
          )}
        </div>
      </FilterBar>

      <FilterBar title="Actions" description="Privileged moderation and report workflow actions stay server-side.">
        <div className="grid gap-4 lg:grid-cols-2">
          <ReportActionForm
            title="Mark Under Review"
            description="Claim the report for manual review without resolving it."
            action={markReportUnderReviewAction}
            report={report}
            noteRequired={false}
          />
          <ReportActionForm
            title="Resolve No Action"
            description="Close the report without changing post, comment, or account state."
            action={resolveReportNoActionAction}
            report={report}
            noteRequired={true}
          />
          <ReportActionForm
            title="Dismiss Report"
            description="Dismiss the report when it should not remain in the active queue."
            action={dismissReportAction}
            report={report}
            noteRequired={true}
          />
          {report.targetType === "post" ? (
            <>
              <ReportActionForm
                title="Hide Post"
                description="Hide the reported post through the moderation backend RPC."
                action={hidePostAction}
                report={report}
                noteRequired={true}
              />
              <ReportActionForm
                title="Restore Post"
                description="Restore a previously hidden post."
                action={restorePostAction}
                report={report}
                noteRequired={true}
              />
            </>
          ) : null}
          {report.targetType === "comment" ? (
            <>
              <ReportActionForm
                title="Hide Comment"
                description="Hide the reported comment through the moderation backend RPC."
                action={hideCommentAction}
                report={report}
                noteRequired={true}
              />
              <ReportActionForm
                title="Restore Comment"
                description="Restore a previously hidden comment."
                action={restoreCommentAction}
                report={report}
                noteRequired={true}
              />
            </>
          ) : null}
          {report.targetType === "member_event" ? (
            <>
              <ReportActionForm
                title="Hide Event"
                description="Take the event out of everyone's search. People who logged it keep it in their Passport."
                action={hideMemberEventAction}
                report={report}
                noteRequired={true}
              />
              <ReportActionForm
                title="Show Event Again"
                description="Put back an event that reports or an admin hid. Reports made before now stop counting. Do not use it when the person who added the event took it down."
                action={showMemberEventAction}
                report={report}
                noteRequired={true}
              />
            </>
          ) : null}
          {accountTargetId ? (
            <>
              <ReportActionForm
                title="Suspend Social Account"
                description={suspendDescription}
                action={suspendSocialAccountAction}
                report={report}
                noteRequired={true}
                targetId={accountTargetId}
              />
              <ReportActionForm
                title="Lift Social Suspension"
                description="Lift an existing social-account restriction for the target owner."
                action={liftSocialSuspensionAction}
                report={report}
                noteRequired={true}
                targetId={accountTargetId}
              />
            </>
          ) : null}
        </div>
      </FilterBar>

      <section className="grid gap-6 lg:grid-cols-2">
        <FilterBar title="Moderation Action Log" description="Backend moderation events related to this report or target.">
          <div className="space-y-3">
            {moderationLogs.length === 0 ? (
              <p className="text-sm text-builder-muted">No moderation action log entries found.</p>
            ) : (
              moderationLogs.map((entry) => (
                <article key={entry.id} className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-builder-text">{entry.action}</p>
                      <p className="mt-1 text-xs text-builder-muted">
                        reviewer {entry.reviewerUserId ?? "—"} · {formatDate(entry.createdAt)}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm text-builder-muted">{entry.note ?? "No note captured."}</p>
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-builder-bg p-4 text-xs text-builder-muted">
                    {JSON.stringify(entry.payload ?? entry.raw, null, 2)}
                  </pre>
                </article>
              ))
            )}
          </div>
        </FilterBar>

        <FilterBar title="Admin Audit Entries" description="UI-side admin audit trail for actions triggered from ops.">
          <div className="space-y-3">
            {adminAuditLogs.length === 0 ? (
              <p className="text-sm text-builder-muted">No related admin audit entries found.</p>
            ) : (
              adminAuditLogs.map((entry) => (
                <article key={entry.id} className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
                  <p className="text-sm font-semibold uppercase tracking-[0.2em] text-builder-text">{entry.action}</p>
                  <p className="mt-1 text-xs text-builder-muted">
                    admin {entry.adminUserId} · {formatDate(entry.createdAt)}
                  </p>
                  <pre className="mt-3 overflow-x-auto rounded-2xl bg-builder-bg p-4 text-xs text-builder-muted">
                    {JSON.stringify(entry.payload ?? {}, null, 2)}
                  </pre>
                </article>
              ))
            )}
          </div>
        </FilterBar>
      </section>
    </>
  );
}