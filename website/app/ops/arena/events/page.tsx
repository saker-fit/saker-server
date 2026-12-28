import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import FilterBar from "@/app/ops/_components/filter-bar";
import OpsPagination from "@/app/ops/_components/pagination";
import { opsPage, OPS_PAGE_SIZE } from "@/lib/admin/pagination";
import FormField from "@/app/ops/_components/form-field";
import SubmitButton from "@/app/ops/_components/form-state";
import {
  cancelArenaOfficialEventAction,
  createArenaEventWaveAction,
  createArenaOfficialEventAction,
  publishArenaOfficialEventAction,
  unpublishArenaOfficialEventAction,
  updateArenaEventWaveAction,
  updateArenaOfficialEventAction,
} from "@/app/ops/arena/events/actions";
import {
  ARENA_EVENT_ROLES,
  ARENA_EVENT_STATUSES,
  ARENA_EVENT_VISIBILITIES,
} from "@/lib/arena/worlds";
import { getArenaOfficialEvents, getArenaWorldOptions } from "@/lib/admin/arena-events";
import type { ArenaEventWaveRow, ArenaOfficialEventRow, ArenaWorldOption } from "@/lib/admin/arena-events";
import { requireAdminPage } from "@/lib/auth/admin";

const inputClass =
  "w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]";
const mutedButtonClass =
  "rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text transition-opacity disabled:cursor-not-allowed disabled:opacity-60";

function toDateTimeLocal(value: string | null | undefined) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().slice(0, 16);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "TBD";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "TBD";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
}

function formatDistance(meters: number | null | undefined) {
  if (!meters) return "TBD";
  if (meters >= 1000) return `${(meters / 1000).toFixed(meters % 1000 === 0 ? 0 : 1)} km`;
  return `${meters} m`;
}

function titleForValue(value: string) {
  return value
    .split(/[_-]/)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join(" ");
}

function RoleCheckboxes({
  name,
  selectedRoles,
}: {
  name: "supported_device_roles";
  selectedRoles: readonly string[];
}) {
  return (
    <div className="flex flex-wrap gap-3">
      {ARENA_EVENT_ROLES.map((role) => (
        <label key={role} className="flex items-center gap-2 text-sm text-builder-text">
          <input
            type="checkbox"
            name={name}
            value={role}
            defaultChecked={selectedRoles.includes(role)}
            className="size-4 rounded border-builder-border bg-builder-bg"
          />
          <span>{titleForValue(role)}</span>
        </label>
      ))}
    </div>
  );
}

function WorldSelect({
  worlds,
  defaultValue,
}: {
  worlds: ArenaWorldOption[];
  defaultValue?: string;
}) {
  return (
    <select name="world_id" defaultValue={defaultValue ?? ""} required className={inputClass}>
      <option value="">Select world</option>
      {worlds.map((world) => (
        <option key={world.key} value={world.key}>
          {world.display_name}
        </option>
      ))}
    </select>
  );
}

function EventFields({
  event,
  worlds,
}: {
  event?: ArenaOfficialEventRow;
  worlds: ArenaWorldOption[];
}) {
  return (
    <>
      <FormField label="Title">
        <input
          name="title"
          required
          defaultValue={event?.title ?? ""}
          placeholder="Saker Official 5K"
          className={inputClass}
        />
      </FormField>

      <FormField label="World">
        <WorldSelect worlds={worlds} defaultValue={event?.world_id} />
      </FormField>

      <FormField label="Official Distance (m)">
        <input
          type="number"
          name="distance_meters"
          min={100}
          max={1_000_000}
          step={1}
          required
          defaultValue={event?.distance_meters ?? 5000}
          className={inputClass}
        />
      </FormField>

      <FormField label="Target Duration (sec)">
        <input
          type="number"
          name="target_duration_seconds"
          min={60}
          max={604_800}
          step={1}
          defaultValue={event?.target_duration_seconds ?? ""}
          placeholder="Optional"
          className={inputClass}
        />
      </FormField>

      <FormField label="Scheduled Start (UTC)">
        <input
          type="datetime-local"
          name="scheduled_start_at"
          required
          defaultValue={toDateTimeLocal(event?.scheduled_start_at)}
          className={inputClass}
        />
      </FormField>

      <FormField label="Registration Opens (UTC)">
        <input
          type="datetime-local"
          name="registration_open_at"
          defaultValue={toDateTimeLocal(event?.registration_open_at)}
          className={inputClass}
        />
      </FormField>

      <FormField label="Lobby Opens (UTC)">
        <input
          type="datetime-local"
          name="lobby_open_at"
          defaultValue={toDateTimeLocal(event?.lobby_open_at)}
          className={inputClass}
        />
      </FormField>

      <FormField label="Visibility">
        <select name="visibility" defaultValue={event?.visibility ?? "private"} className={inputClass}>
          {ARENA_EVENT_VISIBILITIES.map((visibility) => (
            <option key={visibility} value={visibility}>
              {visibility}
            </option>
          ))}
        </select>
      </FormField>

      <FormField label="Status">
        <select name="status" defaultValue={event?.status ?? "draft"} className={inputClass}>
          {ARENA_EVENT_STATUSES.map((status) => (
            <option key={status} value={status}>
              {status}
            </option>
          ))}
        </select>
      </FormField>

      <FormField label="Max Active Participants">
        <input
          type="number"
          name="max_active_participants"
          min={1}
          max={10_000}
          step={1}
          required
          defaultValue={event?.max_active_participants ?? 200}
          className={inputClass}
        />
      </FormField>

      <FormField label="Max Spectators">
        <input
          type="number"
          name="max_spectators"
          min={0}
          max={100_000}
          step={1}
          required
          defaultValue={event?.max_spectators ?? 1000}
          className={inputClass}
        />
      </FormField>

      <FormField label="Supported Roles" className="md:col-span-2">
        <RoleCheckboxes
          name="supported_device_roles"
          selectedRoles={event?.supported_device_roles ?? ["bike", "treadmill", "spectator"]}
        />
      </FormField>

      <FormField label="Description" className="md:col-span-2 xl:col-span-3">
        <textarea
          name="description"
          rows={4}
          defaultValue={event?.description ?? ""}
          placeholder="Official event details shown when the event is published."
          className={inputClass}
        />
      </FormField>
    </>
  );
}

function WaveForm({
  action,
  event,
  wave,
}: {
  action: (formData: FormData) => Promise<void>;
  event: ArenaOfficialEventRow;
  wave?: ArenaEventWaveRow;
}) {
  return (
    <form action={action} className="grid gap-3 rounded-2xl border border-builder-border bg-builder-bg/50 p-4 md:grid-cols-2 xl:grid-cols-6">
      <input type="hidden" name="event_id" value={event.id} />
      {wave ? <input type="hidden" name="wave_id" value={wave.id} /> : null}

      <FormField label="Wave Title" className="xl:col-span-2">
        <input
          name="wave_label"
          required
          defaultValue={wave?.label ?? "Open wave"}
          className={inputClass}
        />
      </FormField>

      <FormField label="Wave Start (UTC)">
        <input
          type="datetime-local"
          name="wave_scheduled_start_at"
          required
          defaultValue={toDateTimeLocal(wave?.scheduled_start_at ?? event.scheduled_start_at)}
          className={inputClass}
        />
      </FormField>

      <FormField label="Distance (m)">
        <input
          type="number"
          name="wave_distance_meters"
          min={100}
          max={1_000_000}
          step={1}
          defaultValue={wave?.distance_meters ?? event.distance_meters}
          className={inputClass}
        />
      </FormField>

      <FormField label="Capacity">
        <input
          type="number"
          name="wave_participant_capacity"
          min={1}
          max={10_000}
          step={1}
          required
          defaultValue={wave?.participant_capacity ?? event.max_active_participants}
          className={inputClass}
        />
      </FormField>

      <FormField label="Spectator Capacity">
        <input
          type="number"
          name="wave_spectator_capacity"
          min={0}
          max={100_000}
          step={1}
          required
          defaultValue={wave?.spectator_capacity ?? event.max_spectators}
          className={inputClass}
        />
      </FormField>

      <FormField label="Sort Order">
        <input
          type="number"
          name="wave_sort_order"
          min={0}
          max={10_000}
          step={1}
          defaultValue={wave?.sort_order ?? 0}
          className={inputClass}
        />
      </FormField>

      <div className="flex items-end">
        <SubmitButton idleLabel={wave ? "Save Wave" : "Create Wave"} pendingLabel="Saving..." />
      </div>
    </form>
  );
}

function EventManagementForms({
  event,
  worlds,
}: {
  event: ArenaOfficialEventRow;
  worlds: ArenaWorldOption[];
}) {
  return (
    <article className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">{event.title}</h2>
          <p className="mt-1 text-xs uppercase tracking-[0.24em] text-builder-muted">
            {event.world_id} · {event.status} · {event.visibility}
          </p>
          <p className="mt-2 text-sm text-builder-muted">
            {formatDistance(event.distance_meters)} · starts {formatDateTime(event.scheduled_start_at)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <form action={publishArenaOfficialEventAction}>
            <input type="hidden" name="id" value={event.id} />
            <SubmitButton idleLabel="Publish" pendingLabel="Publishing..." className={mutedButtonClass} />
          </form>
          <form action={unpublishArenaOfficialEventAction}>
            <input type="hidden" name="id" value={event.id} />
            <SubmitButton idleLabel="Unpublish" pendingLabel="Unpublishing..." className={mutedButtonClass} />
          </form>
          <form action={cancelArenaOfficialEventAction}>
            <input type="hidden" name="id" value={event.id} />
            <SubmitButton idleLabel="Cancel" pendingLabel="Cancelling..." className={mutedButtonClass} />
          </form>
        </div>
      </div>

      <form action={updateArenaOfficialEventAction} className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <input type="hidden" name="id" value={event.id} />
        <EventFields event={event} worlds={worlds} />
        <div className="md:col-span-2 xl:col-span-3">
          <SubmitButton idleLabel="Save Event Metadata" pendingLabel="Saving..." />
        </div>
      </form>

      <div className="mt-6 space-y-3">
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-[0.24em] text-builder-muted">
            Waves
          </h3>
          <p className="mt-1 text-sm text-builder-muted">
            Waves are durable start metadata only. Live starts and ranking stay in arena-realtime.
          </p>
        </div>

        {event.waves.map((wave) => (
          <WaveForm key={wave.id} event={event} wave={wave} action={updateArenaEventWaveAction} />
        ))}

        <WaveForm event={event} action={createArenaEventWaveAction} />
      </div>
    </article>
  );
}

export default async function OpsArenaEventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPage("/ops/arena/events");
  const resolvedSearchParams = await searchParams;
  const page = opsPage(resolvedSearchParams.page);
  const status = typeof resolvedSearchParams.status === "string" ? resolvedSearchParams.status : "";
  const worldId = typeof resolvedSearchParams.world_id === "string" ? resolvedSearchParams.world_id : "";

  const [rows, worlds] = await Promise.all([
    getArenaOfficialEvents({ status, worldId, page }),
    getArenaWorldOptions(),
  ]);
  const events = rows.slice(0, OPS_PAGE_SIZE);

  return (
    <>
      <OpsPagination path="/ops/arena/events" params={resolvedSearchParams} page={page} hasMore={rows.length > OPS_PAGE_SIZE} />
      <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops / Arena</p>
        <h1 className="mt-3 font-headline text-3xl font-bold tracking-tight">Official Arena events</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-builder-muted">
          Create and manage official Arena event metadata for scheduled races. This creates an
          official Arena event visible to users when published. Live timing/rankings require
          arena-realtime.
        </p>
        {!isArenaEnabled() ? (
          <p
            role="status"
            className="mt-4 max-w-3xl rounded-2xl border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-sm leading-6 text-amber-100"
          >
            Arena is hidden from users on this site (NEXT_PUBLIC_SAKER_ARENA_ENABLED is not
            &quot;true&quot;). Events can still be edited here, but users cannot reach Arena from
            saker.fit. The separately deployed Arena app is not affected by this setting.
          </p>
        ) : null}
      </section>

      <FilterBar
        title="Create Official Arena Event"
        description="Admin-only durable metadata. No live state, device control, or service-role key is exposed to the browser."
      >
        <form action={createArenaOfficialEventAction} className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <EventFields worlds={worlds} />
          <div className="md:col-span-2 xl:col-span-3 flex items-center gap-3">
            <SubmitButton idleLabel="Create Official Event" pendingLabel="Creating..." />
            <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
              Draft until published
            </p>
          </div>
        </form>
      </FilterBar>

      <FilterBar title="Filters">
        <form className="grid gap-3 md:grid-cols-3">
          <FormField label="World">
            <select name="world_id" defaultValue={worldId} className={inputClass}>
              <option value="">All worlds</option>
              {worlds.map((world) => (
                <option key={world.key} value={world.key}>
                  {world.display_name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Status">
            <select name="status" defaultValue={status} className={inputClass}>
              <option value="">All statuses</option>
              {ARENA_EVENT_STATUSES.map((eventStatus) => (
                <option key={eventStatus} value={eventStatus}>
                  {eventStatus}
                </option>
              ))}
            </select>
          </FormField>
          <div className="flex items-end">
            <button type="submit" className={mutedButtonClass}>
              Apply filters
            </button>
          </div>
        </form>
      </FilterBar>

      <section className="space-y-4">
        {events.map((event) => (
          <EventManagementForms key={event.id} event={event} worlds={worlds} />
        ))}

        {events.length === 0 ? (
          <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-8">
            <p className="text-sm text-builder-muted">No Arena events matched the current filters.</p>
          </section>
        ) : null}
      </section>
    </>
  );
}
