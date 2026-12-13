import FormField from "@/app/ops/_components/form-field";
import { badgeDisciplineOptions } from "@/lib/badges/badgePalette";
import { US_STATE_OPTIONS } from "@/lib/badges/usStates";

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function booleanValue(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "on") return true;
    if (normalized === "false" || normalized === "0" || normalized === "off") return false;
  }
  return fallback;
}

export default function EventBadgeFields({
  badgeConfig,
  fallbackStateCode,
}: {
  badgeConfig?: Record<string, unknown>;
  fallbackStateCode?: string | null;
}) {
  const variant = badgeConfig?.variant === "external_dark" ? "external_dark" : "official_dark";
  const subtitle = stringValue(badgeConfig?.subtitle);
  const dateLabel = stringValue(badgeConfig?.date_label);
  const accentColor = stringValue(badgeConfig?.accent_color);
  const borderColor = stringValue(badgeConfig?.border_color);
  const footerDisclaimer = stringValue(badgeConfig?.footer_disclaimer);
  const stateCode = stringValue(badgeConfig?.state_code) || fallbackStateCode || "";
  const discipline = stringValue(badgeConfig?.discipline);
  const hasStateOutline = booleanValue(badgeConfig?.has_state_outline, true);
  const showDisclaimer = booleanValue(badgeConfig?.show_disclaimer, false);

  return (
    <>
      <FormField label="Badge Variant">
        <select
          name="badge_variant"
          defaultValue={variant}
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
        >
          <option value="official_dark">official_dark</option>
          <option value="external_dark">external_dark</option>
        </select>
      </FormField>

      <FormField label="Badge Subtitle">
        <input
          name="badge_subtitle"
          defaultValue={subtitle}
          placeholder="Washington, DC"
          className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
        />
      </FormField>

      <FormField label="Badge Date Label">
        <div className="space-y-1">
          <input
            name="badge_date_label"
            defaultValue={dateLabel}
            placeholder="Blank = derive from event date"
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
          />
          <p className="text-xs text-builder-muted">
            Leave blank to auto-format from the canonical event date.
          </p>
        </div>
      </FormField>

      <FormField label="Personalization" className="md:col-span-2 xl:col-span-3">
        <div className="rounded-2xl border border-builder-border bg-builder-bg/60 px-4 py-3 text-sm text-builder-text">
          Event setup now saves a reusable badge template. The right-side fields render as
          <code className="mx-1 rounded bg-builder-bg px-1.5 py-0.5 text-xs">
            {`{{athleteName}}`}
          </code>
          ,
          <code className="mx-1 rounded bg-builder-bg px-1.5 py-0.5 text-xs">
            {`{{resultTime}}`}
          </code>
          until a later user-specific render step. Result type can still be carried in downstream
          personalization data, but this template no longer renders it on the badge face.
        </div>
      </FormField>

      <FormField label="Badge State">
        <div className="space-y-1">
          <select
            name="badge_state_code"
            defaultValue={stateCode}
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
          >
            {US_STATE_OPTIONS.map((state) => (
              <option key={state.code || "none"} value={state.code}>
                {state.name}
              </option>
            ))}
          </select>
          <p className="text-xs text-builder-muted">
            Used for the optional outline behind the logo when that state is mapped.
          </p>
        </div>
      </FormField>

      <FormField label="Discipline">
        <div className="space-y-1">
          <select
            name="badge_discipline"
            defaultValue={discipline}
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
          >
            {badgeDisciplineOptions.map((option) => (
              <option key={option.value || "auto"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-builder-muted">
            Drives the restrained accent color when no custom hex is set.
          </p>
        </div>
      </FormField>

      <FormField label="Accent Color">
        <div className="space-y-1">
          <input
            name="badge_accent_color"
            defaultValue={accentColor}
            placeholder="#4A9DFF"
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm uppercase text-builder-text [color-scheme:dark]"
          />
          <p className="text-xs text-builder-muted">
            Hex only. Leave blank to use the discipline or variant default.
          </p>
        </div>
      </FormField>

      <FormField label="Border Color">
        <div className="space-y-1">
          <input
            name="badge_border_color"
            defaultValue={borderColor}
            placeholder="#565656"
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm uppercase text-builder-text [color-scheme:dark]"
          />
          <p className="text-xs text-builder-muted">
            Optional override for the subtle shell border.
          </p>
        </div>
      </FormField>

      <FormField label="State Outline" group>
        <label className="inline-flex items-center gap-2 rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text">
          <input type="hidden" name="badge_has_state_outline" value="false" />
          <input
            type="checkbox"
            name="badge_has_state_outline"
            value="true"
            defaultChecked={hasStateOutline}
          />
          Enable outline behind logo
        </label>
      </FormField>

      <FormField label="Show Disclaimer" group>
        <label className="inline-flex items-center gap-2 rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text">
          <input type="hidden" name="badge_show_disclaimer" value="false" />
          <input
            type="checkbox"
            name="badge_show_disclaimer"
            value="true"
            defaultChecked={showDisclaimer}
          />
          Render footer disclaimer
        </label>
      </FormField>

      <FormField label="Footer Disclaimer" className="md:col-span-2 xl:col-span-3">
        <div className="space-y-1">
          <textarea
            name="badge_footer_disclaimer"
            defaultValue={footerDisclaimer}
            rows={3}
            placeholder="Independent event record in Saker. Not affiliated with or endorsed by the event organizer."
            className="w-full rounded-xl border border-builder-border bg-builder-bg px-3 py-2 text-sm text-builder-text [color-scheme:dark]"
          />
          <p className="text-xs text-builder-muted">
            External badges only. In-app previews can leave the toggle off for a cleaner badge.
          </p>
        </div>
      </FormField>
    </>
  );
}
