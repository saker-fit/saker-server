import Link from "next/link";
import { opsPageHref } from "@/lib/admin/pagination";

export default function OpsPagination({ path, params, page, hasMore }: { path: string; params: Record<string, string | string[] | undefined>; page: number; hasMore: boolean }) {
  return <nav aria-label="Results pagination" className="my-6 flex flex-wrap items-center gap-5 text-sm">
    {page > 1 && <Link className="text-builder-accent" href={opsPageHref(path, params, page - 1)}>← Previous</Link>}
    <span className="text-builder-muted">Page {page}</span>
    {hasMore && page < 1000000 && <Link className="text-builder-accent" href={opsPageHref(path, params, page + 1)}>Next →</Link>}
    {hasMore && page === 1000000 && <span>Refine filters to view a smaller result set.</span>}
  </nav>;
}
