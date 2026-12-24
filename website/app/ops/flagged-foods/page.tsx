import Link from "next/link";

import FilterBar from "@/app/ops/_components/filter-bar";
import PageHeader from "@/app/ops/_components/page-header";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import { requireAdminPage } from "@/lib/auth/admin";
import { getFlaggedFoodsSummary } from "@/lib/admin/food-flags";

function statusBadge(status: string | null) {
  const s = status ?? "open";
  const colors: Record<string, string> = {
    open: "border-yellow-500/40 text-yellow-400",
    resolved: "border-green-500/40 text-green-400",
    ignored: "border-neutral-500/40 text-neutral-400",
  };
  return (
    <span
      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] ${colors[s] ?? colors.open}`}
    >
      {s}
    </span>
  );
}

export default async function FlaggedFoodsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/flagged-foods");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);

  const search =
    typeof resolvedSearchParams.search === "string" ? resolvedSearchParams.search : "";
  // Opens on the foods nobody has looked at; "All statuses" shows the rest.
  const statusParam = typeof resolvedSearchParams.status === "string" ? resolvedSearchParams.status : "open";
  const status = statusParam === "all" ? "" : statusParam;

  let rows: Awaited<ReturnType<typeof getFlaggedFoodsSummary>> | null = null;
  try { rows = await getFlaggedFoodsSummary({ search, status, page }); } catch { /* Show unavailable, never fabricated empty data. */ }
  const summaries = rows?.slice(0, OPS_PAGE_SIZE) ?? [];

  return (
    <>
      <PageHeader
        eyebrow="Moderation"
        title="Food flags"
        description="Barcoded foods people reported as wrong (bad calories, wrong name, wrong serving). Open one, compare with the label, fix the numbers or mark it verified, then resolve or ignore the flags."
      />
      <FilterBar title="Filter">
        <form className="grid gap-3 md:grid-cols-3">
          <FormField label="Search">
            <input
              type="text"
              name="search"
              maxLength={100}
              placeholder="Barcode or food name"
              defaultValue={search}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Review Status">
            <select
              name="status"
              defaultValue={statusParam}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="all">All statuses</option>
              <option value="open">Open</option>
              <option value="resolved">Resolved</option>
              <option value="ignored">Ignored</option>
            </select>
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

      {rows && <OpsPagination path="/ops/flagged-foods" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />}
      <section className="space-y-4">
        {!rows ? <p role="alert" className="rounded-xl border border-amber-400/30 p-5">Flagged-food summaries could not be loaded. Retry this page when the server is available; no empty or partial summary is being presented.</p> : summaries.length === 0 ? (
          <div className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8 text-center text-sm text-builder-muted">
            {status === "open" ? "No open food flags. Nothing is waiting." : "No flagged foods match these filters."}
          </div>
        ) : (
          summaries.map((item) => (
            <article
              key={item.barcode}
              className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-3">
                    <h2 className="truncate text-lg font-semibold">
                      {item.food_name ?? "Unknown food"}
                    </h2>
                    {statusBadge(item.review_status)}
                    {item.is_verified && (
                      <span className="inline-block rounded-full border border-blue-500/40 px-2 py-0.5 text-[10px] uppercase tracking-[0.2em] text-blue-400">
                        verified
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs uppercase tracking-[0.28em] text-builder-muted">
                    {item.barcode}
                    {item.food_brand ? ` · ${item.food_brand}` : ""}
                  </p>
                  <p className="mt-2 text-xs text-builder-muted">
                    <span className="font-semibold text-builder-text">{item.flag_count}</span>{" "}
                    flag{item.flag_count === 1 ? "" : "s"} · first{" "}
                    {new Date(item.first_flagged_at).toLocaleDateString()} · last{" "}
                    {new Date(item.last_flagged_at).toLocaleDateString()}
                  </p>
                </div>
                <Link
                  href={`/ops/flagged-foods/${encodeURIComponent(item.barcode)}`}
                  className="shrink-0 rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-colors hover:bg-builder-surface-hover"
                >
                  Review
                </Link>
              </div>
            </article>
          ))
        )}
      </section>
    </>
  );
}
