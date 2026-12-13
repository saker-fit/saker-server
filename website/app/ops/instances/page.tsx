import FilterBar from "@/app/ops/_components/filter-bar";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import {
  archiveDuplicateInstanceAction,
  createEventInstanceAction,
  updateEventInstanceAction,
} from "@/app/ops/instances/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { getEventInstances, getOfficialEventById, getOfficialEventOptions, getSportTypes } from "@/lib/admin/queries";

export default async function AdminInstancesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/instances");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);

  const search =
    typeof resolvedSearchParams.search === "string" ? resolvedSearchParams.search : "";
  const status =
    typeof resolvedSearchParams.status === "string" ? resolvedSearchParams.status : "";
  const visibility =
    typeof resolvedSearchParams.visibility === "string" ? resolvedSearchParams.visibility : "";
  const selectedOfficialEventId =
    typeof resolvedSearchParams.official_event_id === "string"
      ? resolvedSearchParams.official_event_id
      : null;

  const [rows, officialEventOptions, selectedOfficialEvent, sportTypes] = await Promise.all([
    getEventInstances({ search, status, visibility, page }),
    getOfficialEventOptions(),
    getOfficialEventById(selectedOfficialEventId),
    getSportTypes(),
  ]);
  const instances = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <OpsPagination path="/ops/instances" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
      <FilterBar
        title="Event instances"
        description="Manage specific occurrences that can later be shared by opaque token."
      >
        <form className="grid gap-3 md:grid-cols-4">
          <FormField label="Search">
            <input
              type="text"
              name="search"
              placeholder="Search by instance name"
              defaultValue={search}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Status">
            <select
              name="status"
              defaultValue={status}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">All statuses</option>
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="archived">archived</option>
            </select>
          </FormField>
          <FormField label="Visibility">
            <select
              name="visibility"
              defaultValue={visibility}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">All visibilities</option>
              <option value="unlisted">unlisted</option>
              <option value="public">public</option>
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

      <FilterBar
        title="Create event instance"
        description="Use the official event query parameter to prefill a new instance from the canonical catalog. An instance linked to an official event takes that event's sport. The database allows one account 3 new instances an hour and 10 a day."
      >
        <form action={createEventInstanceAction} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <FormField label="Official Event">
            <select
              name="official_event_id"
              defaultValue={selectedOfficialEvent?.id ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">No linked official event</option>
              {officialEventOptions.map((event) => (
                <option key={event.id} value={event.id}>
                  {event.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Instance Name">
            <input
              name="name"
              required
              defaultValue={selectedOfficialEvent?.name ?? ""}
              placeholder="Instance name"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Sport">
            <select
              name="sport_key"
              required
              defaultValue={selectedOfficialEvent?.sport_key ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">Choose a sport</option>
              {sportTypes.map((sport) => (
                <option key={sport.key} value={sport.key}>
                  {sport.display_name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Date">
            <input
              type="date"
              name="date"
              required
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Location">
            <input
              name="location_string"
              placeholder="City, State or venue"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>
          <FormField label="Visibility">
            <select
              name="visibility"
              defaultValue="unlisted"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="unlisted">unlisted</option>
              <option value="public">public</option>
            </select>
          </FormField>
          <FormField label="Status">
            <select
              name="status"
              defaultValue="draft"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="draft">draft</option>
              <option value="published">published</option>
              <option value="archived">archived</option>
            </select>
          </FormField>
          <div className="flex items-end">
            <SubmitButton idleLabel="Create instance" pendingLabel="Creating..." />
          </div>
        </form>
      </FilterBar>

      <section className="space-y-4">
        {instances.map((instance) => (
          <article
            key={instance.id}
            className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6"
          >
            <div className="mb-4">
              <h2 className="text-lg font-semibold">{instance.name}</h2>
              <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">
                {instance.status} · {instance.visibility} · {instance.date} · {sportTypes.find((sport) => sport.key === instance.sport_key)?.display_name ?? instance.sport_key}
              </p>
            </div>

            <form action={updateEventInstanceAction} className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <input type="hidden" name="id" value={instance.id} />
              <FormField label="Official Event">
                <select
                  name="official_event_id"
                  defaultValue={instance.official_event_id ?? ""}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
                >
                  <option value="">No linked official event</option>
                  {officialEventOptions.map((event) => (
                    <option key={event.id} value={event.id}>
                      {event.name}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Instance Name">
                <input name="name" defaultValue={instance.name ?? ""} required className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]" />
              </FormField>
              <FormField label="Sport">
                <select
                  name="sport_key"
                  required
                  defaultValue={instance.sport_key ?? ""}
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
                >
                  <option value="">Choose a sport</option>
                  {/* A sport that was switched off after this instance was made stays selectable, so the instance can still be saved without being reclassified. */}
                  {instance.sport_key && !sportTypes.some((sport) => sport.key === instance.sport_key) ? (
                    <option value={instance.sport_key}>{instance.sport_key} (no longer offered)</option>
                  ) : null}
                  {sportTypes.map((sport) => (
                    <option key={sport.key} value={sport.key}>
                      {sport.display_name}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Date">
                <input type="date" name="date" defaultValue={instance.date ?? ""} required className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]" />
              </FormField>
              <FormField label="Location">
                <input name="location_string" defaultValue={instance.location_string ?? ""} placeholder="City, State or venue" className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]" />
              </FormField>
              <FormField label="Visibility">
                <select name="visibility" defaultValue={instance.visibility ?? "unlisted"} className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]">
                  <option value="unlisted">unlisted</option>
                  <option value="public">public</option>
                </select>
              </FormField>
              <FormField label="Status">
                <select name="status" defaultValue={instance.status ?? "draft"} className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]">
                  <option value="draft">draft</option>
                  <option value="published">published</option>
                  <option value="archived">archived</option>
                </select>
              </FormField>
              <FormField label="Duplicate Of (Instance UUID)" className="md:col-span-2">
                <input
                  name="duplicate_of_event_instance_id"
                  defaultValue={instance.duplicate_of_event_instance_id ?? ""}
                  placeholder="UUID of duplicate instance"
                  className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
                />
              </FormField>
              <div className="flex items-end">
                <SubmitButton idleLabel="Save changes" pendingLabel="Saving..." />
              </div>
            </form>

            <form action={archiveDuplicateInstanceAction} className="mt-4 flex flex-wrap items-end gap-3">
              <input type="hidden" name="id" value={instance.id} />
              <FormField label="Archive as Duplicate Of">
                <input
                  name="duplicate_of_event_instance_id"
                  defaultValue={instance.duplicate_of_event_instance_id ?? ""}
                  placeholder="UUID of original instance"
                  className="min-w-[260px] rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
                />
              </FormField>
              <SubmitButton
                idleLabel="Archive duplicate"
                pendingLabel="Archiving..."
                className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
              />
            </form>
          </article>
        ))}
      </section>
    </>
  );
}
