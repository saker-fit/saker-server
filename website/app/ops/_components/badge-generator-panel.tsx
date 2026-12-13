"use client";

import { useDeferredValue, useEffect, useMemo, useState, startTransition } from "react";
import { useRouter } from "next/navigation";

import { generateEventBadgeSvg } from "@/lib/badges/generateEventBadgeSvg";
import {
  buildEventBadgeInput,
  inferDisciplineFromSportKey,
  inferStateCodeFromLocationText,
  prettifyBadgeCategory,
} from "@/lib/badges/resolveEventBadgeInput";
import { resolveDistanceLabel } from "@/lib/badges/resolveEventBadgeData";
import type { EventBadgeInput } from "@/lib/badges/types";

export type PreviewBgMode = "black" | "checkerboard";

interface BadgeGeneratorPanelProps {
  formId?: string;
  eventId?: string;
  initialSvgUrl?: string | null;
  initialBadgeHash?: string | null;
  initialStyleVersion?: number | null;
  initialPreviewInput: EventBadgeInput;
}

/** Classes, not an inline style: the CSP blocks style attributes in server HTML. */
function previewClass(mode: PreviewBgMode) {
  return mode === "black" ? "bg-black" : "bg-black saker-badge-checkerboard";
}

function stringValue(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function booleanValue(formData: FormData, name: string, fallback = false) {
  const values = formData.getAll(name);
  if (values.length === 0) return fallback;
  const normalized = String(values.at(-1) ?? "").trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "on";
}

function downloadFilename(input: EventBadgeInput) {
  const base = (input.eventName || "saker-event-badge")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "saker-event-badge"}-${input.variant}.svg`;
}

function previewInputFromForm(form: HTMLFormElement) {
  const formData = new FormData(form);
  const eventName = stringValue(formData.get("name"));
  const locationText = stringValue(formData.get("location_text"));
  const sportKey = stringValue(formData.get("sport_key"));
  const distanceCategory = stringValue(formData.get("distance_category"));
  const canonicalDistanceMeters = stringValue(formData.get("canonical_distance_meters"));
  const hasStateOutline = booleanValue(formData, "badge_has_state_outline", true);
  const verified = booleanValue(formData, "badge_verified", false);
  const fallbackResultLabel = resolveDistanceLabel({
    sportKey,
    distanceCategory,
    canonicalDistanceMeters,
    eventName,
    metadataDistanceLabel: null,
  });

  return buildEventBadgeInput({
    variant: stringValue(formData.get("badge_variant")) || "official_dark",
    eventName,
    subtitle: stringValue(formData.get("badge_subtitle")),
    fallbackSubtitle: locationText,
    date: stringValue(formData.get("date")) || null,
    dateLabel: stringValue(formData.get("badge_date_label")),
    personalizationMode: "template",
    fallbackResultLabel: "TIME TBD",
    fallbackResultTypeLabel: prettifyBadgeCategory(fallbackResultLabel) || "Event",
    accentColor: stringValue(formData.get("badge_accent_color")),
    borderColor: stringValue(formData.get("badge_border_color")),
    labelMode: stringValue(formData.get("badge_label_mode")),
    verified,
    footerDisclaimer: stringValue(formData.get("badge_footer_disclaimer")),
    stateCode: hasStateOutline
      ? stringValue(formData.get("badge_state_code")) || inferStateCodeFromLocationText(locationText)
      : null,
    discipline:
      stringValue(formData.get("badge_discipline")) || inferDisciplineFromSportKey(sportKey),
    showDisclaimer: booleanValue(formData, "badge_show_disclaimer", false),
  });
}

export default function BadgeGeneratorPanel({
  formId,
  eventId,
  initialSvgUrl,
  initialBadgeHash,
  initialStyleVersion,
  initialPreviewInput,
}: BadgeGeneratorPanelProps) {
  const router = useRouter();
  const [bgMode, setBgMode] = useState<PreviewBgMode>("black");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<string | null>(null);
  const [svgUrl, setSvgUrl] = useState(initialSvgUrl ?? "");
  const [badgeHash, setBadgeHash] = useState(initialBadgeHash ?? "");
  const [styleVersion, setStyleVersion] = useState<number>(initialStyleVersion ?? 1);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [previewInput, setPreviewInput] = useState<EventBadgeInput>(initialPreviewInput);
  const deferredPreviewInput = useDeferredValue(previewInput);

  useEffect(() => {
    if (!formId) return undefined;

    const form = document.getElementById(formId);
    if (!(form instanceof HTMLFormElement)) return undefined;

    let frameId = 0;

    const syncPreview = () => {
      cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(() => {
        const next = previewInputFromForm(form);
        startTransition(() => {
          setPreviewInput(next);
        });
      });
    };

    syncPreview();
    form.addEventListener("input", syncPreview);
    form.addEventListener("change", syncPreview);

    return () => {
      cancelAnimationFrame(frameId);
      form.removeEventListener("input", syncPreview);
      form.removeEventListener("change", syncPreview);
    };
  }, [formId]);

  const previewSvg = useMemo(
    () => generateEventBadgeSvg(deferredPreviewInput),
    [deferredPreviewInput],
  );
  const previewSrc = useMemo(
    () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewSvg)}`,
    [previewSvg],
  );
  const livePreviewUrl = eventId
    ? `/api/ops/events/${eventId}/generate-badge?preview=1&cb=${badgeHash || "live"}-${styleVersion}`
    : "";

  async function regenerateBadge() {
    if (!eventId || loading) return;

    setLoading(true);
    setError(null);
    setWarnings([]);

    try {
      const response = await fetch(`/api/ops/events/${eventId}/generate-badge`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({ force: true }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        official_svg_url?: string;
        badge_hash?: string;
        badge_style_version?: number;
        warnings?: string[];
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error || "Failed to regenerate badge");
      }

      if (payload.official_svg_url) setSvgUrl(payload.official_svg_url);
      if (payload.badge_hash) setBadgeHash(payload.badge_hash);
      if (typeof payload.badge_style_version === "number") {
        setStyleVersion(payload.badge_style_version);
      }
      setWarnings(Array.isArray(payload.warnings) ? payload.warnings : []);
      router.refresh();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unexpected error";
      setError(message);
    } finally {
      setLoading(false);
    }
  }

  async function copySvg() {
    try {
      await navigator.clipboard.writeText(previewSvg);
      setCopyState("SVG copied");
    } catch {
      setCopyState("Copy failed");
    }
  }

  function downloadSvg() {
    const blob = new Blob([previewSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = downloadFilename(previewInput);
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Badge Preview</h2>
          <p className="mt-1 max-w-3xl text-sm text-builder-muted">
            Live preview is generated locally as a reusable event template. Athlete name and result
            time stay as placeholders until a later personalized render step.
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-builder-border bg-builder-bg p-1">
          <button
            type="button"
            onClick={() => setBgMode("black")}
            aria-pressed={bgMode === "black"}
            className={`rounded-lg px-3 py-1.5 text-xs uppercase tracking-[0.18em] transition-colors ${
              bgMode === "black"
                ? "bg-builder-accent text-white"
                : "text-builder-muted hover:text-builder-text"
            }`}
          >
            Black
          </button>
          <button
            type="button"
            onClick={() => setBgMode("checkerboard")}
            aria-pressed={bgMode === "checkerboard"}
            className={`rounded-lg px-3 py-1.5 text-xs uppercase tracking-[0.18em] transition-colors ${
              bgMode === "checkerboard"
                ? "bg-builder-accent text-white"
                : "text-builder-muted hover:text-builder-text"
            }`}
          >
            Checkerboard
          </button>
        </div>
      </div>

      <div
        className={`relative flex aspect-[5/2] w-full items-center justify-center overflow-hidden rounded-2xl border border-builder-border ${previewClass(bgMode)}`}
      >
        <img
          src={previewSrc}
          alt="Event badge preview"
          className="h-full w-full object-contain"
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-2 text-sm text-builder-muted">
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">variant</span>
            <span className="text-builder-text">{previewInput.variant}</span>
          </p>
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">local export</span>
            <span className="text-builder-text">{downloadFilename(previewInput)}</span>
          </p>
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">preview_url</span>
            {livePreviewUrl ? (
              <a
                href={livePreviewUrl}
                target="_blank"
                rel="noreferrer"
                className="break-all text-builder-text"
              >
                {livePreviewUrl}
              </a>
            ) : (
              <span className="text-builder-muted">(create event first)</span>
            )}
          </p>
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">hosted_svg_url</span>
            {svgUrl ? (
              <a
                href={svgUrl}
                target="_blank"
                rel="noreferrer"
                className="break-all text-builder-text"
              >
                {svgUrl}
              </a>
            ) : (
              <span className="text-builder-muted">(not generated yet)</span>
            )}
          </p>
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">badge_hash</span>
            <span className="break-all text-builder-text">{badgeHash || "(pending regenerate)"}</span>
          </p>
          <p>
            <span className="mr-2 uppercase tracking-[0.18em] text-xs">badge_style_version</span>
            <span className="text-builder-text">{styleVersion}</span>
          </p>
        </div>

        <div className="space-y-3 rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
          <button
            type="button"
            onClick={copySvg}
            className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Copy SVG Output
          </button>
          <button
            type="button"
            onClick={downloadSvg}
            className="w-full rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Download SVG
          </button>
          <button
            type="button"
            onClick={regenerateBadge}
            disabled={!eventId || loading}
            className="w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Regenerating..." : "Regenerate Hosted Badge"}
          </button>
          {!eventId ? (
            <p className="text-xs uppercase tracking-[0.18em] text-builder-muted">
              Create event first to enable hosted generation
            </p>
          ) : null}
          {copyState ? <p className="text-xs text-builder-muted">{copyState}</p> : null}
        </div>
      </div>

      {error ? <p className="mt-3 text-sm text-red-400">{error}</p> : null}
      {warnings.length > 0 ? (
        <div className="mt-3 rounded-2xl border border-yellow-500/30 bg-yellow-500/10 p-4">
          <p className="text-xs uppercase tracking-[0.18em] text-yellow-300">SVG warnings</p>
          <ul className="mt-2 space-y-1 text-sm text-yellow-100">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
