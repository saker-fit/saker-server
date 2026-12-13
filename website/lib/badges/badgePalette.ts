import type { BadgeVariant, EventBadgeInput } from "./types.ts";

export interface BadgePalette {
  background: string;
  surface: string;
  border: string;
  divider: string;
  labelBorder: string;
  accent: string;
  accentSoft: string;
  stateOutline: string;
  accentMuted: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  disclaimerRule: string;
}

export const badgeDisciplineOptions = [
  { value: "", label: "auto" },
  { value: "run", label: "run" },
  { value: "lift", label: "lift" },
  { value: "hyrox", label: "hyrox / hybrid" },
  { value: "tactical", label: "tactical" },
  { value: "cycle", label: "cycle" },
  { value: "swim", label: "swim" },
] as const;

const OFFICIAL_ACCENT = "#4A9DFF";
const EXTERNAL_ACCENT = "#6F90B7";
const FALLBACK_BORDER = "#565656";

const DISCIPLINE_ACCENTS: Record<string, string> = {
  cycle: "#43B8F4",
  hyrox: "#53ABFF",
  lift: "#C95A5A",
  run: "#4A88F0",
  swim: "#33AFA6",
  tactical: "#8F8069",
};

const STATE_ACCENTS: Record<string, string> = {
  AZ: "#B48752",
  CA: "#4D7EE0",
  CO: "#8F7FC4",
  DC: "#52B2FF",
  FL: "#3E9AD0",
  IL: "#7390C8",
  NV: "#8C89C6",
  NY: "#4F8CC8",
  OR: "#4C96B7",
  TX: "#668BC0",
  WA: "#4697C7",
};

function normalizeHexColor(value: string | null | undefined) {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed) || /^#[0-9a-fA-F]{4}$/.test(trimmed)) {
    const hex = trimmed.slice(1);
    const expanded = hex
      .split("")
      .map((part) => `${part}${part}`)
      .join("");
    return `#${expanded.toUpperCase()}`;
  }
  return null;
}

function hexToRgb(hexColor: string) {
  const hex = hexColor.replace("#", "");
  const width = hex.length >= 8 ? 2 : 2;
  const r = Number.parseInt(hex.slice(0, width), 16);
  const g = Number.parseInt(hex.slice(width, width * 2), 16);
  const b = Number.parseInt(hex.slice(width * 2, width * 3), 16);
  return { r, g, b };
}

function toHex(value: number) {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
}

function mixHexColors(first: string, second: string, ratio: number) {
  const clampedRatio = Math.max(0, Math.min(1, ratio));
  const a = hexToRgb(first);
  const b = hexToRgb(second);

  return `#${toHex(a.r + (b.r - a.r) * clampedRatio)}${toHex(a.g + (b.g - a.g) * clampedRatio)}${toHex(a.b + (b.b - a.b) * clampedRatio)}`.toUpperCase();
}

export function resolveDisciplineAccent(
  discipline: string | null | undefined,
  variant: BadgeVariant,
) {
  const normalized = discipline?.trim().toLowerCase() ?? "";
  if (normalized && DISCIPLINE_ACCENTS[normalized]) {
    return DISCIPLINE_ACCENTS[normalized];
  }
  return variant === "official_dark" ? OFFICIAL_ACCENT : EXTERNAL_ACCENT;
}

function resolveStateAccent(stateCode: string | null | undefined) {
  const normalized = stateCode?.trim().toUpperCase() ?? "";
  return normalized ? STATE_ACCENTS[normalized] ?? null : null;
}

function resolveBaseAccent(input: EventBadgeInput) {
  const override = normalizeHexColor(input.accentColor);
  if (override) return override;

  const disciplineKey = input.discipline?.trim().toLowerCase() ?? "";
  if (disciplineKey && DISCIPLINE_ACCENTS[disciplineKey]) {
    return DISCIPLINE_ACCENTS[disciplineKey];
  }

  const variantAccent = resolveDisciplineAccent(null, input.variant);
  const stateAccent = resolveStateAccent(input.stateCode);
  if (stateAccent) {
    return mixHexColors(variantAccent, stateAccent, 0.34);
  }

  return variantAccent;
}

export function resolveBadgePalette(input: EventBadgeInput): BadgePalette {
  const accent = resolveBaseAccent(input);
  const stateAccent = resolveStateAccent(input.stateCode) ?? accent;
  const coordinatedAccent = mixHexColors(accent, stateAccent, 0.28);
  const border =
    normalizeHexColor(input.borderColor) ?? mixHexColors(FALLBACK_BORDER, coordinatedAccent, 0.18);

  return {
    background: "#0A0A0A",
    surface: "#121212",
    border,
    // The accent rule, divider, and state outline all derive from the same
    // resolved palette family so event-to-event variation stays deterministic.
    divider: mixHexColors("#323840", coordinatedAccent, 0.34),
    labelBorder: mixHexColors("#4A4A4A", coordinatedAccent, 0.14),
    accent,
    accentSoft: mixHexColors("#161B22", accent, 0.52),
    stateOutline: mixHexColors(accent, stateAccent, 0.6),
    accentMuted: mixHexColors("#151A20", coordinatedAccent, 0.36),
    textPrimary: "#F5F5F5",
    textSecondary: "#A0A0A0",
    textTertiary: "#7E7E7E",
    disclaimerRule: mixHexColors("#34383E", coordinatedAccent, 0.18),
  };
}
