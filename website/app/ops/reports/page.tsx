import Link from "next/link";

import FilterBar from "@/app/ops/_components/filter-bar";
import PageHeader from "@/app/ops/_components/page-header";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import { requireAdminPage } from "@/lib/auth/admin";
import { getReportsQueue, reportTargetLabel } from "@/lib/admin/reports";
import { createGuardedAdminClient } from "@/lib/admin/client";
import { readFederationReports, type FederationReport } from "@/lib/admin/federation-reports";
import FederationReportForm from "@/app/ops/reports/FederationReportForm";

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

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/reports");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);

  // The queue opens on what needs a decision; "All statuses" shows the history.
  const statusParam = typeof resolvedSearchParams.status === "string" ? resolvedSearchParams.status : "open";
  const status = statusParam === "all" ? "" : statusParam;
  const targetType = typeof resolvedSearchParams.target_type === "string" ? resolvedSearchParams.target_type : "";
  const reason = typeof resolvedSearchParams.reason === "string" ? resolvedSearchParams.reason : "";

  const fedStatus = resolvedSearchParams.fed_status === "all" ? "all" : "open";
  const [rows, federation] = await Promise.all([
    getReportsQueue({ status, targetType, reason, page }),
    createGuardedAdminClient().then((client) => readFederationReports(client, fedStatus)),
  ]);
  const reports = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <PageHeader
        eyebrow="Moderation"
        title="Reports"
        description="Posts, comments and accounts people reported, on Saker Cloud and from other servers. Open one to see what was reported and decide: hide it, suspend the account, or dismiss the report. Aim to decide within a day."
      />
      <FilterBar title="Filter">
        <form className="grid gap-3 md:grid-cols-4">
          <FormField label="Review Status">
            <select
              name="status"
              defaultValue={statusParam}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="under_review">Under review</option>
              <option value="resolved">Resolved</option>
            </select>
          </FormField>
          <FormField label="Target Type">
            <select
              name="target_type"
              defaultValue={targetType}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">All target types</option>
              <option value="post">Post</option>
              <option value="comment">Comment</option>
              <option value="user_profile">User</option>
              <option value="club">Club</option>
              <option value="club_post">Club post</option>
              <option value="member_event">Event</option>
            </select>
          </FormField>
          <FormField label="Reason">
            <input
              type="text"
              name="reason"
              defaultValue={reason}
              placeholder="Reason contains..."
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <div className="flex items-end">
            <button
              type="submit"
              className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
            >
              Apply filters
            </button>
          </div>
        </form>
      </FilterBar>

      <OpsPagination path="/ops/reports" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
      <section className="space-y-4">
        {reports.length === 0 ? (
          <div className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8 text-center text-sm text-builder-muted">
            {status === "open" ? "No open reports. Nothing is waiting." : "No reports match these filters."}
          </div>
        ) : (
          reports.map((report) => (
            <article
              key={report.id}
              className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg font-semibold capitalize">{reportTargetLabel(report.targetType)} report</h2>
                    {statusBadge(report.status)}
                    <span className="inline-block rounded-full border border-builder-border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-builder-muted">
                      {report.reason}
                    </span>
                  </div>
                  <p className="mt-1 text-xs uppercase tracking-[0.28em] text-builder-muted">
                    report {report.id} · target {report.targetId}
                  </p>
                  <p className="mt-2 text-sm text-builder-muted">
                    {report.sameTargetReportCount} same-target report{report.sameTargetReportCount === 1 ? "" : "s"}
                    {report.targetOwnerUserId ? ` · owner ${report.targetOwnerUserId}` : ""}
                  </p>
                  <p className="mt-2 text-xs text-builder-muted">
                    Newest first · opened {new Date(report.createdAt).toLocaleString()}
                    {report.reviewedAt ? ` · reviewed ${new Date(report.reviewedAt).toLocaleString()}` : ""}
                  </p>
                </div>
                <Link
                  href={`/ops/reports/${encodeURIComponent(report.id)}`}
                  className="shrink-0 rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-colors hover:bg-builder-surface-hover"
                >
                  Review
                </Link>
              </div>
            </article>
          ))
        )}
      </section>

      <FederationReportsSection read={federation} status={fedStatus} />
    </>
  );
}

function FederationReportsSection({
  read,
  status,
}: {
  read: Awaited<ReturnType<typeof readFederationReports>>;
  status: "open" | "all";
}) {
  return (
    <section className="mt-10 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Reports from other servers</h2>
          <p className="mt-1 text-sm text-builder-muted">
            Posts and comments from people on other Saker servers, as the reporter saw them. The post itself lives on
            that server: tell its operator, or block the whole server here.
          </p>
        </div>
        <Link
          href={status === "all" ? "/ops/reports" : "/ops/reports?fed_status=all"}
          className="shrink-0 rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          {status === "all" ? "Show open only" : "Show all"}
        </Link>
      </div>
      {read.kind === "missing" ? (
        <div className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8 text-center text-sm text-builder-muted">
          Not available until the database update for these reports is applied.
        </div>
      ) : read.kind === "failed" ? (
        <div className="rounded-2xl border border-red-500/40 bg-builder-surface/40 p-8 text-center text-sm text-red-400">
          Could not load reports from other servers. Please refresh.
        </div>
      ) : read.reports.length === 0 ? (
        <div className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8 text-center text-sm text-builder-muted">
          {status === "all" ? "No reports from other servers." : "No open reports from other servers."}
        </div>
      ) : (
        read.reports.map((report) => <FederationReportCard key={report.id} report={report} />)
      )}
    </section>
  );
}

function FederationReportCard({ report }: { report: FederationReport }) {
  return (
    <article className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-lg font-semibold">
          {report.targetType === "remote_post" ? "Post" : "Comment"} by {report.handle}
        </h3>
        {statusBadge(report.status === "dismissed" ? "resolved" : report.status)}
        <span className="inline-block rounded-full border border-builder-border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-builder-muted">
          {report.reason}
        </span>
        {report.serverBlocked ? (
          <span className="inline-block rounded-full border border-red-500/40 px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-red-400">
            server blocked
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs uppercase tracking-[0.28em] text-builder-muted">
        report {report.id} · post {report.postId}
        {report.commentId ? ` · comment ${report.commentId}` : ""}
      </p>
      {report.postServer ? (
        <p className="mt-2 text-sm text-builder-text">
          On a post from {report.postServer}, which sent this text and the name under it.
          {report.handle.endsWith(`@${report.postServer}`)
            ? ""
            : ` Saker can't check that ${report.handle} wrote it. Blocking here blocks ${report.postServer}.`}
        </p>
      ) : null}
      <div className="mt-3 space-y-1 whitespace-pre-wrap break-words rounded-2xl border border-builder-border bg-builder-bg/60 p-4 text-sm">
        {report.shownText.length === 0 ? <p className="text-builder-muted">No text.</p> : null}
        {report.shownText.map((line, index) => (
          <p key={index}>{line}</p>
        ))}
        {report.pictureCount > 0 ? (
          <p className="text-xs text-builder-muted">
            {report.pictureCount} picture{report.pictureCount === 1 ? "" : "s"} on the post (not loaded here).
          </p>
        ) : null}
        {report.commentFrom === "reporter" ? (
          <p className="text-xs text-builder-muted">Comment text as the reporter&apos;s app showed it.</p>
        ) : null}
      </div>
      <p className="mt-2 text-sm text-builder-muted">
        {report.reporterNote ? `Reporter note: ${report.reporterNote} · ` : ""}
        reporter {report.reporterUserId ?? "deleted account"} · {report.openReportsForServer} open report
        {report.openReportsForServer === 1 ? "" : "s"} for {report.server}
      </p>
      <p className="mt-1 text-xs text-builder-muted">
        opened {report.createdAt ? new Date(report.createdAt).toLocaleString() : "unknown"}
        {report.resolvedAt ? ` · closed ${new Date(report.resolvedAt).toLocaleString()}` : ""}
        {report.resolution ? ` · ${report.resolution}` : ""}
      </p>
      {report.status === "open" ? <FederationReportForm reportId={report.id} server={report.server} /> : null}
    </article>
  );
}
