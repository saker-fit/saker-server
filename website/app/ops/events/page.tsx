import Link from "next/link";

import FilterBar from "@/app/ops/_components/filter-bar";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import { requireAdminPage } from "@/lib/auth/admin";
import { getOfficialEvents, getSportTypes } from "@/lib/admin/queries";

export default async function AdminEventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/events");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);

  const search =
    typeof resolvedSearchParams.search === "string" ? resolvedSearchParams.search : "";
  const sportKey =
    typeof resolvedSearchParams.sport_key === "string" ? resolvedSearchParams.sport_key : "";
  const status =
    typeof resolvedSearchParams.status === "string" ? resolvedSearchParams.status : "";

  const [rows, sportTypes] = await Promise.all([
    getOfficialEvents({ search, sportKey, status, page }),
    getSportTypes(),
  ]);
  const events = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <OpsPagination path="/ops/events" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
      <FilterBar
        title="Official events"
        description="Catalog index for canonical events and SVG badge generation."
      >
        <div className="mb-4 flex flex-wrap gap-3">
          <Link
            href="/ops/events/new"
            className="rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white"
          >
            Create Event
          </Link>
        </div>

        <form className="grid gap-3 md:grid-cols-4">
          <FormField label="Search">
            <input
              type="text"
              name="search"
              placeholder="Search by name"
              defaultValue={search}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Sport">
            <select
              name="sport_key"
              defaultValue={sportKey}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">All sports</option>
              {sportTypes.map((st) => (
                <option key={st.key} value={st.key}>
                  {st.display_name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Status">
            <select
              name="status"
              defaultValue={status}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">All statuses</option>
              <option value="active">active</option>
              <option value="archived">archived</option>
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

      <section className="space-y-4">
        {events.map((event) => (
          <article
            key={event.id}
            className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6"
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">{event.name}</h2>
                <p className="mt-1 text-xs uppercase tracking-[0.28em] text-builder-muted">
                  {event.sport_key} · {event.status}
                  {event.date ? ` · ${event.date}` : " · TBD"}
                </p>
                <p className="mt-2 text-xs text-builder-muted">
                  badge_hash: {event.badge_hash ?? "(none)"}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/ops/events/${event.id}`}
                  className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
                >
                  Edit Event
                </Link>
                <Link
                  href={`/ops/instances?official_event_id=${event.id}`}
                  className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
                >
                  Create Instance
                </Link>
              </div>
            </div>

            {event.official_svg_url ? (
              <div className="mt-4 rounded-2xl border border-builder-border bg-black p-3">
                <img
                  src={`/api/ops/events/${event.id}/generate-badge?preview=1&cb=${event.badge_hash ?? "badge"}-${event.badge_style_version ?? 1}-live`}
                  alt={`${event.name} badge`}
                  className="aspect-[5/2] w-full object-contain"
                />
              </div>
            ) : null}
          </article>
        ))}

        {events.length === 0 ? (
          <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8">
            <p className="text-sm text-builder-muted">No events matched the current filters.</p>
          </section>
        ) : null}
      </section>
    </>
  );
}
