import Link from "next/link";

import BadgeGeneratorPanel from "@/app/ops/_components/badge-generator-panel";
import EventBadgeFields from "@/app/ops/_components/event-badge-fields";
import FilterBar from "@/app/ops/_components/filter-bar";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import LocationEditor from "@/app/ops/_components/location-editor";
import MetadataEditor from "@/app/ops/_components/metadata-editor";
import { archiveOfficialEventAction, updateOfficialEventAction } from "@/app/ops/events/actions";
import { formatEventStartSummary, getEventStartFormValues } from "@/lib/admin/event-passport";
import { requireAdminPage } from "@/lib/auth/admin";
import { isHostedBadgeUrl } from "@/lib/badges/storage";
import { getOfficialEventById, getOfficialEventOptions, getSportTypes } from "@/lib/admin/queries";
import {
  buildEventBadgeInput,
  inferDisciplineFromSportKey,
  prettifyBadgeCategory,
} from "@/lib/badges/resolveEventBadgeInput";
import { parseLocationValue, resolveDistanceLabel } from "@/lib/badges/resolveEventBadgeData";

function toRecord(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function toLocationText(value: unknown) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const city = typeof parsed.city === "string" ? parsed.city : "";
        const state = typeof parsed.state === "string" ? parsed.state : "";
        const country = typeof parsed.country === "string" ? parsed.country : "";
        const second = state || country;
        return [city, second].filter(Boolean).join(", ") || trimmed;
      } catch {
        return trimmed;
      }
    }

    return trimmed;
  }

  if (value && typeof value === "object") {
    const parsed = value as Record<string, unknown>;
    const city = typeof parsed.city === "string" ? parsed.city : "";
    const state = typeof parsed.state === "string" ? parsed.state : "";
    const country = typeof parsed.country === "string" ? parsed.country : "";
    const second = state || country;
    return [city, second].filter(Boolean).join(", ") || null;
  }

  return null;
}

function formatCoordinate(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value.toFixed(6);
}

export default async function OfficialEventDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await requireAdminPage(`/ops/events/${id}`);

  const [event, sportTypes, parentEventOptions] = await Promise.all([
    getOfficialEventById(id),
    getSportTypes(),
    getOfficialEventOptions(),
  ]);

  if (!event) {
    return (
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-10">
        <h1 className="text-2xl font-semibold">Event not found</h1>
        <p className="mt-3 text-sm text-builder-muted">
          This official event does not exist or is no longer accessible.
        </p>
        <div className="mt-5">
          <Link
            href="/ops/events"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Back to Events
          </Link>
        </div>
      </section>
    );
  }

  const metadata = toRecord(event.metadata);
  const badgeConfig = toRecord(event.badge_config);

  const startFormValues = getEventStartFormValues({
    date: event.date,
    startAtUtc: event.start_at_utc,
    timezoneName: event.timezone_name,
  });
  const startSummary = formatEventStartSummary({
    date: event.date,
    startAtUtc: event.start_at_utc,
    timezoneName: event.timezone_name,
  });
  const locationText = toLocationText(event.location);
  const locationParts = parseLocationValue(event.location);
  const fallbackResultLabel = resolveDistanceLabel({
    sportKey: event.sport_key,
    distanceCategory: event.distance_category,
    canonicalDistanceMeters: event.canonical_distance_meters,
    eventName: event.name,
    metadataDistanceLabel:
      typeof metadata.distance_label === "string" ? metadata.distance_label : null,
  });
  const initialPreviewInput = buildEventBadgeInput({
    variant: typeof badgeConfig.variant === "string" ? badgeConfig.variant : "official_dark",
    eventName: event.name ?? "",
    subtitle: typeof badgeConfig.subtitle === "string" ? badgeConfig.subtitle : null,
    fallbackSubtitle: locationText,
    date: event.date,
    dateLabel: typeof badgeConfig.date_label === "string" ? badgeConfig.date_label : null,
    personalizationMode: "template",
    fallbackResultLabel: "TIME TBD",
    fallbackResultTypeLabel: prettifyBadgeCategory(fallbackResultLabel) || "Event",
    accentColor:
      typeof badgeConfig.accent_color === "string" ? badgeConfig.accent_color : null,
    borderColor:
      typeof badgeConfig.border_color === "string" ? badgeConfig.border_color : null,
    labelMode: typeof badgeConfig.label_mode === "string" ? badgeConfig.label_mode : null,
    verified: badgeConfig.verified === true,
    footerDisclaimer:
      typeof badgeConfig.footer_disclaimer === "string" ? badgeConfig.footer_disclaimer : null,
    stateCode:
      badgeConfig.has_state_outline === false
        ? null
        : (typeof badgeConfig.state_code === "string" ? badgeConfig.state_code : locationParts?.state ?? null),
    discipline:
      typeof badgeConfig.discipline === "string"
        ? badgeConfig.discipline
        : inferDisciplineFromSportKey(event.sport_key),
    showDisclaimer: badgeConfig.show_disclaimer === true,
  });
  const latitude = formatCoordinate(event.latitude);
  const longitude = formatCoordinate(event.longitude);
  const hostedBadgeUrl =
    event.official_svg_url && isHostedBadgeUrl(event.official_svg_url)
      ? event.official_svg_url
      : null;

  return (
    <>
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops / Events</p>
        <h1 className="mt-3 text-3xl font-semibold">{event.name}</h1>
        <p className="mt-2 text-xs uppercase tracking-[0.28em] text-builder-muted">
          {event.sport_key} · {event.status}
          {event.date ? ` · ${event.date}` : " · TBD"}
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
        title="Passport Snapshot"
        description="Current official-event timing, location, coordinates, and badge linkage."
      >
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Location</p>
            <p className="mt-2 text-sm text-builder-text">{locationText ?? "(none)"}</p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Timezone</p>
            <p className="mt-2 text-sm text-builder-text">{event.timezone_name ?? "(none)"}</p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Coordinates</p>
            <p className="mt-2 text-sm text-builder-text">
              {latitude && longitude ? `${latitude}, ${longitude}` : "(none)"}
            </p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Local Start</p>
            <p className="mt-2 text-sm text-builder-text">
              {startSummary.localStartText ?? "(no local start time)"}
            </p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">UTC Start</p>
            <p className="mt-2 text-sm text-builder-text">
              {startSummary.utcStartText ?? "(none)"}
            </p>
          </div>
          <div className="rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Badge URL</p>
            {hostedBadgeUrl ? (
              <a
                href={hostedBadgeUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 block break-all text-sm text-builder-text"
              >
                {hostedBadgeUrl}
              </a>
            ) : (
              <p className="mt-2 text-sm text-builder-text">
                {event.official_svg_url
                  ? "Legacy external badge URL detected. Regenerate this badge to host it in Saker storage."
                  : "(none)"}
              </p>
            )}
          </div>
        </div>
      </FilterBar>

      <FilterBar
        title="Edit Event"
        description="Update canonical fields, passport timing/location, and badge configuration."
      >
        <form
          id="official-event-form"
          action={updateOfficialEventAction}
          className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
        >
          <input type="hidden" name="id" value={event.id} />

          <FormField label="Name">
            <input
              name="name"
              required
              defaultValue={event.name ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Sport">
            <select
              name="sport_key"
              required
              defaultValue={event.sport_key ?? ""}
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
              defaultValue={startFormValues.localDate ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Local Start Time">
            <div className="space-y-1">
              <input
                type="time"
                name="start_local_time"
                defaultValue={startFormValues.localStartTime}
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
              <p className="text-xs text-builder-muted">Leave blank to keep this event date-only.</p>
            </div>
          </FormField>

          <FormField label="Timezone">
            <div className="space-y-1">
              <input
                name="timezone_name"
                defaultValue={event.timezone_name ?? ""}
                placeholder="America/Phoenix"
                className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
              />
              <p className="text-xs text-builder-muted">IANA timezone used to derive UTC start time.</p>
            </div>
          </FormField>

          <FormField label="Parent Event">
            <select
              name="parent_event_id"
              defaultValue={event.parent_event_id ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            >
              <option value="">No parent (top-level)</option>
              {parentEventOptions
                .filter((option) => !option.parent_event_id && option.id !== event.id)
                .map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
            </select>
          </FormField>

          <FormField label="Distance Category">
            <input
              name="distance_category"
              defaultValue={event.distance_category ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Canonical Distance (m)">
            <input
              type="number"
              name="canonical_distance_meters"
              min={1}
              step={1}
              defaultValue={event.canonical_distance_meters ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Website URL">
            <input
              name="website_url"
              type="url"
              defaultValue={event.website_url ?? ""}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <div className="md:col-span-2 xl:col-span-3 rounded-2xl border border-builder-border bg-builder-bg/40 p-4">
            <p className="text-xs uppercase tracking-[0.24em] text-builder-muted">Badge asset policy</p>
            <p className="mt-2 text-sm text-builder-text">
              Official badge URLs are generated and hosted in the Saker storage bucket only. Use
              the badge generator below to regenerate any missing or migrated assets.
            </p>
          </div>

          <FormField label="Status">
            <select
              name="status"
              defaultValue={event.status ?? "active"}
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
              defaultValue={event.badge_style_version ?? 1}
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <EventBadgeFields
            badgeConfig={badgeConfig}
            fallbackStateCode={locationParts?.state ?? null}
          />

          <FormField label="Location" className="md:col-span-2 xl:col-span-2">
            <LocationEditor initialValue={event.location} />
          </FormField>

          <FormField label="Latitude">
            <input
              type="number"
              name="latitude"
              step="any"
              defaultValue={event.latitude ?? ""}
              placeholder="33.4484"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Longitude">
            <input
              type="number"
              name="longitude"
              step="any"
              defaultValue={event.longitude ?? ""}
              placeholder="-112.0740"
              className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
            />
          </FormField>

          <FormField label="Metadata" className="md:col-span-2 xl:col-span-3">
            <MetadataEditor initialData={metadata} />
          </FormField>

          <div className="md:col-span-2 xl:col-span-3 flex items-center gap-3">
            <SubmitButton idleLabel="Save Changes" pendingLabel="Saving..." />
            <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
              Save before regenerating if you changed badge controls
            </p>
          </div>
        </form>

        <form action={archiveOfficialEventAction} className="mt-4">
          <input type="hidden" name="id" value={event.id} />
          <SubmitButton
            idleLabel="Archive Event"
            pendingLabel="Archiving..."
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
          />
        </form>
      </FilterBar>

      <BadgeGeneratorPanel
        formId="official-event-form"
        eventId={event.id}
        initialSvgUrl={hostedBadgeUrl}
        initialBadgeHash={event.badge_hash}
        initialStyleVersion={event.badge_style_version}
        initialPreviewInput={initialPreviewInput}
      />
    </>
  );
}
