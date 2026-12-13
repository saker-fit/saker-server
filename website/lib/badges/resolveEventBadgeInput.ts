import { cleanBadgeText, truncateText } from "./badgeText.ts";
import type {
  BadgeLabelMode,
  BadgePersonalizationMode,
  BadgeVariant,
  EventBadgeInput,
} from "./types.ts";
import { normalizeStateCode } from "./usStates.ts";

export interface EventBadgeInputContext {
  variant?: string | null;
  eventName?: string | null;
  subtitle?: string | null;
  fallbackSubtitle?: string | null;
  date?: string | null;
  dateLabel?: string | null;
  personalizationMode?: BadgePersonalizationMode | string | null;
  athleteName?: string | null;
  resultLabel?: string | null;
  fallbackResultLabel?: string | null;
  resultTypeLabel?: string | null;
  fallbackResultTypeLabel?: string | null;
  accentColor?: string | null;
  borderColor?: string | null;
  labelMode?: string | null;
  verified?: boolean;
  footerDisclaimer?: string | null;
  stateCode?: string | null;
  stateOutlineSvg?: string | null;
  discipline?: string | null;
  showDisclaimer?: boolean;
}

function normalizeVariant(value: string | null | undefined): BadgeVariant {
  return value === "external_dark" ? "external_dark" : "official_dark";
}

function normalizePersonalizationMode(
  value: BadgePersonalizationMode | string | null | undefined,
): BadgePersonalizationMode {
  return value === "filled" ? "filled" : "template";
}

function normalizeLabelMode(value: string | null | undefined): BadgeLabelMode | undefined {
  if (value === "official" || value === "event_record" || value === "verified_result") {
    return value;
  }

  if (value === "logged_in_saker" || value === "recorded_in_saker") {
    return "event_record";
  }

  return undefined;
}

function parseIsoDateParts(date: string | null | undefined) {
  const normalized = cleanBadgeText(date);
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return null;
  }

  return { year, month, day };
}

export function formatBadgeDateLabel(
  date: string | null | undefined,
  variant: BadgeVariant = "official_dark",
) {
  const parts = parseIsoDateParts(date);
  if (!parts) return "DATE TBD";

  if (variant === "official_dark") {
    const shortYear = String(parts.year).slice(-2);
    return `${parts.month}.${parts.day}.${shortYear}`;
  }

  const shortMonths = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  return `${shortMonths[Math.max(0, Math.min(shortMonths.length - 1, parts.month - 1))]} ${parts.day}, ${parts.year}`;
}

export function inferStateCodeFromLocationText(locationText: string | null | undefined) {
  const normalized = cleanBadgeText(locationText);
  if (!normalized) return null;

  const parts = normalized
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length < 2) return null;
  return normalizeStateCode(parts.at(-1) ?? null);
}

export function inferDisciplineFromSportKey(sportKey: string | null | undefined) {
  const normalized = cleanBadgeText(sportKey).toLowerCase();
  if (!normalized) return null;
  if (normalized.includes("run")) return "run";
  if (normalized.includes("hyrox") || normalized.includes("hybrid")) return "hyrox";
  if (normalized.includes("cycle") || normalized.includes("bike")) return "cycle";
  if (normalized.includes("swim")) return "swim";
  if (
    normalized.includes("lift") ||
    normalized.includes("weight") ||
    normalized.includes("power") ||
    normalized.includes("strong")
  ) {
    return "lift";
  }
  if (normalized.includes("tactical")) return "tactical";
  return null;
}

export function prettifySportKey(sportKey: string | null | undefined) {
  const normalized = cleanBadgeText(sportKey);
  if (!normalized) return "";

  return normalized
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (part) => part.toUpperCase());
}

export function prettifyBadgeCategory(value: string | null | undefined) {
  const normalized = cleanBadgeText(value)
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return "";

  const stripped = normalized.replace(/^(run|running)\s+/i, "");
  if (!stripped) return "";

  return stripped
    .split(" ")
    .map((token) => {
      const upper = token.toUpperCase();
      if (
        /^(\d+(?:\.\d+)?)(K|M|MI)$/.test(upper) ||
        upper === "HYROX" ||
        upper === "OCR" ||
        upper === "TT" ||
        upper === "CX" ||
        upper === "MTB"
      ) {
        return upper;
      }

      return upper.charAt(0) + upper.slice(1).toLowerCase();
    })
    .join(" ");
}

export function buildEventBadgeInput(context: EventBadgeInputContext): EventBadgeInput {
  const variant = normalizeVariant(context.variant);
  const personalizationMode = normalizePersonalizationMode(context.personalizationMode);
  const eventName = truncateText(context.eventName ?? "UNTITLED EVENT", 120) || "UNTITLED EVENT";
  const subtitle = cleanBadgeText(context.subtitle) || cleanBadgeText(context.fallbackSubtitle);
  const labelMode = normalizeLabelMode(context.labelMode);
  // Event setup produces reusable templates. Per-user fields only survive when a later filled
  // render explicitly opts in.
  const resultLabel = personalizationMode === "filled"
    ? (
        cleanBadgeText(context.resultLabel) ||
        cleanBadgeText(context.fallbackResultLabel) ||
        "TIME TBD"
      )
    : "";
  const resultTypeLabel = personalizationMode === "filled"
    ? prettifyBadgeCategory(
        cleanBadgeText(context.resultTypeLabel) || cleanBadgeText(context.fallbackResultTypeLabel),
      )
    : "";
  const athleteName = personalizationMode === "filled" ? cleanBadgeText(context.athleteName) : "";
  const verified = context.verified === true;
  const footerDisclaimer = cleanBadgeText(context.footerDisclaimer) || null;
  const stateCode = normalizeStateCode(context.stateCode);
  const stateOutlineSvg = cleanBadgeText(context.stateOutlineSvg) || null;
  const discipline = cleanBadgeText(context.discipline).toLowerCase() || null;
  const explicitDateLabel = cleanBadgeText(context.dateLabel);

  return {
    variant,
    eventName,
    subtitle: subtitle || undefined,
    dateLabel: explicitDateLabel || formatBadgeDateLabel(context.date, variant),
    personalizationMode,
    athleteName: athleteName || undefined,
    resultLabel: resultLabel || undefined,
    resultTypeLabel: resultTypeLabel || undefined,
    accentColor: cleanBadgeText(context.accentColor) || undefined,
    borderColor: cleanBadgeText(context.borderColor) || undefined,
    labelMode,
    verified,
    footerDisclaimer,
    stateCode,
    stateOutlineSvg,
    discipline,
    showDisclaimer: context.showDisclaimer === true,
  };
}
