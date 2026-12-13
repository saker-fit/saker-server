import Link from "next/link";

import BadgeGeneratorPanel from "@/app/ops/_components/badge-generator-panel";
import EventBadgeFields from "@/app/ops/_components/event-badge-fields";
import FilterBar from "@/app/ops/_components/filter-bar";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import LocationEditor from "@/app/ops/_components/location-editor";
import MetadataEditor from "@/app/ops/_components/metadata-editor";
import { createOfficialEventAction } from "@/app/ops/events/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { getOfficialEventOptions, getSportTypes } from "@/lib/admin/queries";
import { buildEventBadgeInput } from "@/lib/badges/resolveEventBadgeInput";

export default async function NewOfficialEventPage() {
  await requireAdminPage("/ops/events/new");

  const [sportTypes, parentEventOptions] = await Promise.all([
    getSportTypes(),
    getOfficialEventOptions(),
  ]);
  const initialPreviewInput = buildEventBadgeInput({
    variant: "official_dark",
    eventName: "",
    date: null,
    fallbackSubtitle: "",
    personalizationMode: "template",
    fallbackResultLabel: "TIME TBD",
    fallbackResultTypeLabel: "Event",
    verified: false,
    discipline: null,
    showDisclaimer: false,
  });

  return (
    <>
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops / Events</p>
        <h1 className="mt-3 text-3xl font-semibold">Create official event</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-builder-muted">
          Create a canonical event row, then run deterministic SVG generation to populate
          <code className="mx-1 rounded bg-builder-bg px-1.5 py-0.5">official_svg_url</code>.
          Badge assets are now hosted-only and cannot be entered manually.
        </p>
        <div className="mt-4">
          <Link
            href="/ops/events"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Back to Events
          </Link>
        </div>
      </section>

      <FilterBar
        title="Event Details"
        description="Includes passport timing/location fields, badge controls, and metadata payload."
      >
        <form
          id="official-event-form"
          action={createOfficialEventAction}
          className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
        >
          <FormField label="Name">
            <input
              name="name"
              required
              placeholder="Event name"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Sport">
            <select
              name="sport_key"
              required
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">Select sport</option>
              {sportTypes.map((st) => (
                <option key={st.key} value={st.key}>
                  {st.display_name}
                </option>
              ))}
            </select>
          </FormField>

          <FormField label="Date">
            <input
              type="date"
              name="date"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Local Start Time">
            <div className="space-y-1">
              <input
                type="time"
                name="start_local_time"
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
              <p className="text-xs text-builder-muted">Leave blank for date-only events.</p>
            </div>
          </FormField>

          <FormField label="Timezone">
            <div className="space-y-1">
              <input
                name="timezone_name"
                placeholder="America/Phoenix"
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
              <p className="text-xs text-builder-muted">Required if a local start time is set.</p>
            </div>
          </FormField>

          <FormField label="Parent Event">
            <select
              name="parent_event_id"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">No parent (top-level)</option>
              {parentEventOptions
                .filter((event) => !event.parent_event_id)
                .map((event) => (
                  <option key={event.id} value={event.id}>
                    {event.name}
                  </option>
                ))}
            </select>
          </FormField>

          <FormField label="Distance Category">
            <input
              name="distance_category"
              placeholder="road"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Canonical Distance (m)">
            <input
              type="number"
              name="canonical_distance_meters"
              min={1}
              step={1}
              placeholder="42195"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Website URL">
            <input
              name="website_url"
              type="url"
              placeholder="https://..."
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Status">
            <select
              name="status"
              defaultValue="active"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="active">active</option>
              <option value="archived">archived</option>
            </select>
          </FormField>

          <FormField label="Badge Style Version">
            <input
              type="number"
              name="badge_style_version"
              min={1}
              max={99}
              defaultValue={1}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <EventBadgeFields />

          <FormField label="Location" className="md:col-span-2 xl:col-span-2">
            <LocationEditor />
          </FormField>

          <FormField label="Latitude">
            <input
              type="number"
              name="latitude"
              step="any"
              placeholder="33.4484"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Longitude">
            <input
              type="number"
              name="longitude"
              step="any"
              placeholder="-112.0740"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Metadata" className="md:col-span-2 xl:col-span-3">
            <MetadataEditor />
          </FormField>

          <div className="md:col-span-2 xl:col-span-3 flex items-center gap-3">
            <SubmitButton idleLabel="Create Event" pendingLabel="Creating..." />
            <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
              Badge generation available after create
            </p>
          </div>
        </form>
      </FilterBar>

      <BadgeGeneratorPanel formId="official-event-form" initialPreviewInput={initialPreviewInput} />
    </>
  );
}
