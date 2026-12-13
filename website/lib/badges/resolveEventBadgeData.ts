import {
  buildEventBadgeInput,
  inferDisciplineFromSportKey,
  prettifyBadgeCategory,
} from "./resolveEventBadgeInput.ts";
import type { EventBadgeInput, StoredEventBadgeConfig } from "./types.ts";

export interface LocationParts {
  city: string;
  state: string;
  country: string;
}

export interface OfficialEventBadgeRow {
  id: string;
  name: string | null;
  date: string | null;
  sport_key: string;
  location?: unknown;
  distance_category?: string | null;
  official_svg_url?: string | null;
  canonical_distance_meters?: unknown;
  website_url?: string | null;
  status?: string | null;
  parent_event_id?: string | null;
  metadata?: unknown;
  badge_hash?: string | null;
  badge_style_version?: number | null;
  badge_config?: unknown;
}

export interface ResolvedBadgeData {
  eventId: string;
  sportKey: string;
  sportLabel: string;
  dateOrTbd: string;
  location: LocationParts;
  distanceLabel: string;
  styleVersion: number;
  badgeInput: EventBadgeInput;
  badgeConfig: StoredEventBadgeConfig;
}

function normalizeText(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function toRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function parseJsonString(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value);
    return toRecord(parsed);
  } catch {
    return null;
  }
}

function cleanLocation(parts: Partial<LocationParts>): LocationParts {
  const city = normalizeText(parts.city).toUpperCase() || "UNKNOWN";
  const state = normalizeText(parts.state).toUpperCase();
  const country = normalizeText(parts.country).toUpperCase() || "US";
  return { city, state, country };
}

function parseLocationText(text: string): LocationParts {
  const cleaned = text.trim();
  if (!cleaned) return cleanLocation({});

  const segments = cleaned
    .split(",")
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length >= 2) {
    const city = segments[0];
    const stateOrCountry = segments[1].toUpperCase();
    if (stateOrCountry.length <= 3) {
      return cleanLocation({ city, state: stateOrCountry, country: "US" });
    }
    return cleanLocation({ city, country: stateOrCountry });
  }

  return cleanLocation({ city: cleaned });
}

export function parseLocationValue(value: unknown): LocationParts | null {
  if (value == null) return null;

  const asObject = toRecord(value);
  if (asObject) {
    return cleanLocation({
      city: normalizeText(asObject.city),
      state: normalizeText(asObject.state),
      country: normalizeText(asObject.country),
    });
  }

  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;
    if (text.startsWith("{")) {
      const parsed = parseJsonString(text);
      if (parsed) {
        return cleanLocation({
          city: normalizeText(parsed.city),
          state: normalizeText(parsed.state),
          country: normalizeText(parsed.country),
        });
      }
    }

    return parseLocationText(text);
  }

  return null;
}

function extractMetadataLocation(metadata: unknown): LocationParts | null {
  const record = toRecord(metadata);
  if (!record) return null;
  return parseLocationValue(record.location);
}

function extractMetadataDistanceLabel(metadata: unknown): string | null {
  const record = toRecord(metadata);
  if (!record) return null;

  const value = record.distance_label;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeDistanceToken(raw: number, unit: "k" | "m") {
  if (unit === "k") {
    const km = Math.round(raw * 10) / 10;
    return `${Number.isInteger(km) ? km.toFixed(0) : km.toFixed(1)}K`;
  }
  return `${Math.round(raw)}m`;
}

function parseMeters(value: unknown) {
  if (typeof value === "number") {
    if (Number.isFinite(value) && value > 0) return value;
    return null;
  }

  if (typeof value === "string") {
    const cleaned = value.trim().replaceAll(",", "");
    if (!cleaned) return null;
    const parsed = Number.parseFloat(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

function normalizeCategory(value: string | null | undefined) {
  return normalizeText(value).toLowerCase();
}

function normalizeSearchText(...values: Array<string | null | undefined>) {
  return values
    .map((value) => normalizeCategory(value))
    .filter(Boolean)
    .join(" ");
}

function formatCompactNumber(value: number) {
  return Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
}

function extractDistanceFromText(text: string): string | null {
  if (!text) return null;

  if (
    /\bhalf[-\s]*marathon\b/.test(text) ||
    /\b13(?:\.1)?\s*(?:mi|mile|miles)\b/.test(text) ||
    /\b21(?:\.0|\.1)?\s*k(?:m)?\b/.test(text)
  ) {
    return "HALF MARATHON";
  }

  if (
    /\b(?:full\s+)?marathon\b/.test(text) ||
    /\b26(?:\.2)?\s*(?:mi|mile|miles)\b/.test(text) ||
    /\b42(?:\.0|\.1|\.2)?\s*k(?:m)?\b/.test(text)
  ) {
    return "MARATHON";
  }

  if (/\bultra(?:\s*marathon)?\b/.test(text)) return "ULTRA";

  const kMatch = text.match(/\b(\d{1,3}(?:\.\d)?)\s*(?:k|km)\b/);
  if (kMatch) {
    const value = Number.parseFloat(kMatch[1]);
    if (Number.isFinite(value) && value > 0) {
      return `${formatCompactNumber(value)}K`;
    }
  }

  const mMatch = text.match(/\b(\d{2,5})\s*m\b/);
  if (mMatch) {
    const value = Number.parseInt(mMatch[1], 10);
    if (Number.isFinite(value) && value > 0) {
      return `${value}M`;
    }
  }

  const milesMatch = text.match(/\b(\d{1,3}(?:\.\d)?)\s*(?:mi|mile|miles)\b/);
  if (milesMatch) {
    const value = Number.parseFloat(milesMatch[1]);
    if (Number.isFinite(value) && value > 0) {
      return `${formatCompactNumber(value)} MI`;
    }
  }

  return null;
}

function upperCategory(value: string) {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function isNearDistance(actualMeters: number | null, targetMeters: number, toleranceMeters: number) {
  if (!actualMeters) return false;
  return Math.abs(actualMeters - targetMeters) <= toleranceMeters;
}

function resolveRunningDistanceLabel(
  distanceCategoryRaw: string | null | undefined,
  meters: number | null,
  eventNameRaw: string | null | undefined,
) {
  const distanceCategory = normalizeCategory(distanceCategoryRaw);
  const context = normalizeSearchText(distanceCategoryRaw, eventNameRaw);

  const textDistance = extractDistanceFromText(context);
  if (textDistance) return textDistance;

  if (distanceCategory.includes("half") && distanceCategory.includes("marathon")) return "HALF MARATHON";
  if (distanceCategory.includes("marathon")) return "MARATHON";
  if (distanceCategory.includes("10k") || distanceCategory.includes("10 km")) return "10K";
  if (distanceCategory.includes("5k") || distanceCategory.includes("5 km")) return "5K";
  if (distanceCategory.includes("ultra")) return "ULTRA";

  if (isNearDistance(meters, 5000, 250)) return "5K";
  if (isNearDistance(meters, 10000, 350)) return "10K";
  if (isNearDistance(meters, 21097.5, 500)) return "HALF MARATHON";
  if (isNearDistance(meters, 42195, 700)) return "MARATHON";
  if (meters && meters >= 1000 && meters < 100000) return normalizeDistanceToken(meters / 1000, "k");
  if (meters && meters > 0 && meters < 1000) return normalizeDistanceToken(meters, "m").toUpperCase();

  if (distanceCategory) return upperCategory(distanceCategory);
  return "RUN";
}

function resolveTriathlonDistanceLabel(
  distanceCategoryRaw: string | null | undefined,
  meters: number | null,
  eventNameRaw: string | null | undefined,
) {
  const distanceCategory = normalizeCategory(distanceCategoryRaw);
  const context = normalizeSearchText(distanceCategoryRaw, eventNameRaw);

  if (context.includes("70.3") || context.includes("half")) return "70.3";
  if (context.includes("140.6") || context.includes("iron")) return "IRON DISTANCE";
  if (context.includes("super sprint")) return "SUPER SPRINT";
  if (context.includes("sprint")) return "SPRINT";
  if (context.includes("olympic")) return "OLYMPIC";

  if (isNearDistance(meters, 113000, 6000)) return "70.3";
  if (isNearDistance(meters, 226000, 12000)) return "IRON DISTANCE";

  if (distanceCategory) return upperCategory(distanceCategory);
  return "TRIATHLON";
}

function resolveCyclingDistanceLabel(
  distanceCategoryRaw: string | null | undefined,
  meters: number | null,
  eventNameRaw: string | null | undefined,
) {
  const distanceCategory = normalizeCategory(distanceCategoryRaw);
  const context = normalizeSearchText(distanceCategoryRaw, eventNameRaw);

  if (
    context.includes("century") ||
    isNearDistance(meters, 160934, 5000) ||
    isNearDistance(meters, 160000, 5000)
  ) {
    return "CENTURY RIDE";
  }

  if (context.includes("fondo")) return "GRAN FONDO";
  if (context.includes("gravel")) return "GRAVEL RIDE";
  if (context.includes("time trial") || /\btt\b/.test(context)) return "TIME TRIAL";
  if (context.includes("criterium") || /\bcrit\b/.test(context)) return "CRIT";
  if (context.includes("cyclocross") || /\bcx\b/.test(context)) return "CYCLOCROSS";
  if (context.includes("mountain") || context.includes("mtb")) return "MTB RACE";
  if (context.includes("stage")) return "STAGE RACE";
  if (context.includes("tour")) return "TOUR RIDE";
  if (context.includes("charity")) return "CHARITY RIDE";

  const textDistance = extractDistanceFromText(context);
  if (textDistance?.endsWith("K")) return `${textDistance} RIDE`;
  if (textDistance?.endsWith("MI")) return `${textDistance} RIDE`;

  if (distanceCategory) {
    const upper = upperCategory(distanceCategory);
    if (/\b(RIDE|RACE|TOUR|TRIAL|FONDO|CRIT|CROSS)\b/.test(upper)) {
      return upper;
    }
    return `${upper} RIDE`;
  }

  return "RIDE";
}

function defaultDistanceLabelForSport(params: {
  sportKeyRaw: string | null | undefined;
  distanceCategoryRaw: string | null | undefined;
  canonicalDistanceMeters: unknown;
  eventNameRaw?: string | null | undefined;
  metadataDistanceLabelRaw?: string | null | undefined;
}) {
  const {
    sportKeyRaw,
    distanceCategoryRaw,
    canonicalDistanceMeters,
    eventNameRaw,
    metadataDistanceLabelRaw,
  } = params;
  const sportKey = normalizeText(sportKeyRaw).toLowerCase();
  const distanceCategory = normalizeCategory(distanceCategoryRaw);
  const meters = parseMeters(canonicalDistanceMeters);
  const metadataDistanceLabel = normalizeText(metadataDistanceLabelRaw);
  const context = normalizeSearchText(distanceCategoryRaw, eventNameRaw);

  if (metadataDistanceLabel) return upperCategory(metadataDistanceLabel);

  if (sportKey.includes("hyrox")) {
    if (context.includes("open")) return "OPEN";
    if (context.includes("pro")) return "PRO";
    if (context.includes("relay")) return "RELAY";
    if (context.includes("double")) return "DOUBLES";
    return "HYROX";
  }

  if (
    sportKey.includes("powerlift") ||
    sportKey.includes("power_lift")
  ) {
    return "POWERLIFT";
  }

  if (sportKey.includes("run")) return resolveRunningDistanceLabel(distanceCategoryRaw, meters, eventNameRaw);
  if (sportKey.includes("tri")) return resolveTriathlonDistanceLabel(distanceCategoryRaw, meters, eventNameRaw);
  if (sportKey.includes("cycle") || sportKey.includes("bike")) {
    return resolveCyclingDistanceLabel(distanceCategoryRaw, meters, eventNameRaw);
  }
  if (sportKey.includes("swim")) {
    if (context.includes("open")) return "OPEN WATER";
    const textDistance = extractDistanceFromText(context);
    if (textDistance) return textDistance;
    if (meters && meters > 0) return normalizeDistanceToken(meters, "m").toUpperCase();
    return "SWIM";
  }
  if (sportKey.includes("obstacle")) return "OCR";
  if (sportKey.includes("crossfit")) return "CROSSFIT";
  if (sportKey.includes("weightlift")) return "WEIGHTLIFT";
  if (sportKey.includes("strongman")) return "STRONGMAN";
  if (sportKey.includes("power") || sportKey.includes("weight") || sportKey.includes("strongman")) {
    return "LIFT";
  }

  if (distanceCategory) return upperCategory(distanceCategory);
  return upperCategory(sportKey || "race");
}

export function resolveDistanceLabel(
  params: {
    sportKey: string | null | undefined;
    distanceCategory: string | null | undefined;
    canonicalDistanceMeters: unknown;
    eventName?: string | null;
    metadataDistanceLabel?: string | null;
  },
) {
  return defaultDistanceLabelForSport({
    sportKeyRaw: params.sportKey,
    distanceCategoryRaw: params.distanceCategory,
    canonicalDistanceMeters: params.canonicalDistanceMeters,
    eventNameRaw: params.eventName,
    metadataDistanceLabelRaw: params.metadataDistanceLabel,
  });
}

function normalizeBoolean(value: unknown, fallback: boolean) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1" || normalized === "on") return true;
    if (normalized === "false" || normalized === "0" || normalized === "off") return false;
  }
  return fallback;
}

function normalizeBadgeConfig(config: unknown): StoredEventBadgeConfig {
  const raw = toRecord(config) ?? {};

  return {
    variant: raw.variant === "external_dark" ? "external_dark" : "official_dark",
    label_mode:
      raw.label_mode === "official" ||
      raw.label_mode === "event_record" ||
      raw.label_mode === "verified_result"
        ? raw.label_mode
        : raw.label_mode === "logged_in_saker" || raw.label_mode === "recorded_in_saker"
          ? "event_record"
          : undefined,
    subtitle: normalizeText(raw.subtitle) || undefined,
    date_label: normalizeText(raw.date_label) || undefined,
    athlete_name: normalizeText(raw.athlete_name) || undefined,
    result_label: normalizeText(raw.result_label) || undefined,
    result_type_label: normalizeText(raw.result_type_label) || undefined,
    accent_color: normalizeText(raw.accent_color) || undefined,
    border_color: normalizeText(raw.border_color) || undefined,
    footer_disclaimer: normalizeText(raw.footer_disclaimer) || undefined,
    verified: normalizeBoolean(raw.verified, false),
    state_code: normalizeText(raw.state_code).toUpperCase() || undefined,
    state_outline_svg: normalizeText(raw.state_outline_svg) || undefined,
    discipline: normalizeText(raw.discipline).toLowerCase() || undefined,
    show_disclaimer: normalizeBoolean(raw.show_disclaimer, false),
    has_state_outline: normalizeBoolean(raw.has_state_outline, true),
  };
}

export async function resolveEventBadgeData(params: {
  event: OfficialEventBadgeRow;
  getParentEvent: (eventId: string) => Promise<OfficialEventBadgeRow | null>;
  getSportLabel: (sportKey: string) => Promise<string | null>;
}) {
  const visited = new Set<string>([params.event.id]);

  let cursor: OfficialEventBadgeRow | null = params.event;
  let resolvedLocation = parseLocationValue(params.event.location);

  if (!resolvedLocation) {
    resolvedLocation = extractMetadataLocation(params.event.metadata);
  }

  while (!resolvedLocation && cursor?.parent_event_id) {
    if (visited.has(cursor.parent_event_id)) break;
    visited.add(cursor.parent_event_id);
    const parent = await params.getParentEvent(cursor.parent_event_id);
    if (!parent) break;

    resolvedLocation = parseLocationValue(parent.location) ?? extractMetadataLocation(parent.metadata);
    cursor = parent;
  }

  const location = resolvedLocation ?? cleanLocation({ city: "UNKNOWN", country: "US" });

  const sportLabel = (await params.getSportLabel(params.event.sport_key)) || params.event.sport_key;
  const dateOrTbd = params.event.date ?? "TBD";
  const distanceLabel = resolveDistanceLabel({
    sportKey: params.event.sport_key,
    distanceCategory: params.event.distance_category,
    canonicalDistanceMeters: params.event.canonical_distance_meters,
    eventName: params.event.name,
    metadataDistanceLabel: extractMetadataDistanceLabel(params.event.metadata),
  });

  const badgeConfig = normalizeBadgeConfig(params.event.badge_config);
  const styleVersion = Math.max(1, Math.min(99, Number(params.event.badge_style_version ?? 1) || 1));
  const locationText = location.state
    ? `${location.city.replaceAll("_", " ")}, ${location.state}`
    : location.city.replaceAll("_", " ");
  const stateCode = badgeConfig.has_state_outline === false
    ? null
    : badgeConfig.state_code ?? location.state ?? null;
  const badgeInput = buildEventBadgeInput({
    variant: badgeConfig.variant,
    eventName: params.event.name,
    subtitle: badgeConfig.subtitle,
    fallbackSubtitle: locationText,
    date: params.event.date,
    dateLabel: badgeConfig.date_label,
    personalizationMode: "template",
    fallbackResultLabel: "TIME TBD",
    fallbackResultTypeLabel: prettifyBadgeCategory(distanceLabel),
    accentColor: badgeConfig.accent_color,
    borderColor: badgeConfig.border_color,
    labelMode: badgeConfig.label_mode,
    verified: badgeConfig.verified === true,
    footerDisclaimer: badgeConfig.footer_disclaimer,
    stateCode,
    stateOutlineSvg:
      badgeConfig.has_state_outline === false ? null : badgeConfig.state_outline_svg ?? null,
    discipline: badgeConfig.discipline ?? inferDisciplineFromSportKey(params.event.sport_key),
    showDisclaimer: badgeConfig.show_disclaimer === true,
  });

  return {
    eventId: params.event.id,
    sportKey: params.event.sport_key,
    sportLabel,
    dateOrTbd,
    location,
    distanceLabel,
    styleVersion,
    badgeInput,
    badgeConfig,
  } satisfies ResolvedBadgeData;
}
