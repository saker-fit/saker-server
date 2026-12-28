import FilterBar from "@/app/ops/_components/filter-bar";
import PageHeader from "@/app/ops/_components/page-header";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import { requireAdminPage } from "@/lib/auth/admin";
import { getAuditLogs } from "@/lib/admin/queries";

// The payload is free-form JSON; only an object can carry the journal fields.
function needsReconciliation(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const journal = payload as { status?: unknown; needs_reconciliation?: unknown };
  return journal.status === "pending" || journal.needs_reconciliation === true;
}

export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/audit");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);

  const filters = {
    operationId: typeof resolvedSearchParams.operation_id === "string" ? resolvedSearchParams.operation_id : "",
    journalStatus: typeof resolvedSearchParams.journal_status === "string" ? resolvedSearchParams.journal_status : "",
    adminUserId:
      typeof resolvedSearchParams.admin_user_id === "string"
        ? resolvedSearchParams.admin_user_id
        : "",
    action:
      typeof resolvedSearchParams.action === "string" ? resolvedSearchParams.action : "",
    targetTable:
      typeof resolvedSearchParams.target_table === "string"
        ? resolvedSearchParams.target_table
        : "",
    dateFrom:
      typeof resolvedSearchParams.date_from === "string"
        ? resolvedSearchParams.date_from
        : "",
    dateTo:
      typeof resolvedSearchParams.date_to === "string" ? resolvedSearchParams.date_to : "",
  };

  const rows = await getAuditLogs({ ...filters, page });
  const logs = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <PageHeader
        eyebrow="System"
        title="Audit log"
        description="Every admin change, and every time an account was looked up or opened, with who did it and when. A change marked failed or pending may still have happened: check the target before trying again."
      />
      <FilterBar title="Filter">
        <form className="grid gap-3 md:grid-cols-5">
          <input name="operation_id" aria-label="Audit operation reference" defaultValue={filters.operationId} placeholder="Audit operation reference UUID" className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm" />
          <select name="journal_status" aria-label="Audit outcome" defaultValue={filters.journalStatus} className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm">
            <option value="">All outcomes</option><option value="pending">Pending reconciliation</option><option value="failed">Failed / uncertain</option><option value="succeeded">Succeeded</option>
          </select>
          <input
            name="admin_user_id"
            defaultValue={filters.adminUserId}
            placeholder="Admin user UUID"
            className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
          />
          <input
            name="action"
            defaultValue={filters.action}
            placeholder="Action"
            className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
          />
          <input
            name="target_table"
            defaultValue={filters.targetTable}
            placeholder="Target table"
            className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
          />
          <input
            type="date"
            name="date_from"
            defaultValue={filters.dateFrom}
            className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
          />
          <input
            type="date"
            name="date_to"
            defaultValue={filters.dateTo}
            className="rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text md:col-span-5"
          >
            Apply filters
          </button>
        </form>
      </FilterBar>

      <section className="space-y-4">
        {logs.map((log) => (
          <article
            key={log.id}
            className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold uppercase tracking-[0.3em] text-builder-muted">
                  {log.action} · {log.target_table}
                </h2>
                <p className="mt-2 font-mono text-xs text-builder-text">target_id: {log.target_id}</p>
                <p className="mt-1 font-mono text-xs text-builder-muted">
                  admin_user_id: {log.admin_user_id}
                </p>
              </div>
              <p className="text-sm text-builder-muted">{new Date(log.created_at).toLocaleString()}</p>
            </div>

            <pre className="mt-4 overflow-x-auto rounded-2xl bg-builder-bg p-4 text-xs text-builder-muted">
              {JSON.stringify(log.payload, null, 2)}
            </pre>
            {needsReconciliation(log.payload) && <p role="status" className="mt-3 text-sm text-amber-200">This operation requires reconciliation. Check the target state and audit reference before retrying; a failed response does not prove that no changes committed.</p>}
          </article>
        ))}
      </section>
      <OpsPagination path="/ops/audit" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
    </>
  );
}
