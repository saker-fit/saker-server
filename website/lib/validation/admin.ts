import { z } from "zod";

import {
  deriveStartAtUtc,
  isValidTimeZone,
  validateLatitude,
  validateLongitude,
} from "@/lib/admin/event-passport";
import { parseHttpsUrl } from "@/lib/security/url";

function emptyToNull(value: FormDataEntryValue | null | undefined) {
  if (value == null) return null;
  const normalized = String(value).trim();
  return normalized === "" ? null : normalized;
}

function optionalText(maxLength: number) {
  return z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.string().max(maxLength).nullable(),
  );
}

function checkboxValue(formData: FormData, name: string, fallback = "false") {
  const values = formData.getAll(name);
  if (values.length === 0) return fallback;
  return values.at(-1);
}

function optionalHttpsUrl(fieldName: string) {
  return z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z
      .string()
      .refine((value) => parseHttpsUrl(value) !== null, `${fieldName} must be a valid HTTPS URL`)
      .max(500, `${fieldName} must be 500 characters or fewer`)
      .nullable(),
  );
}

function optionalUuid(fieldName: string) {
  return z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.string().uuid(`${fieldName} must be a valid UUID`).nullable(),
  );
}

function optionalNumber<T extends z.ZodNumber>(fieldName: string, schema: T) {
  return z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      if (normalized === "") return null;
      const parsed = Number(normalized);
      if (!Number.isFinite(parsed)) return normalized;
      return parsed;
    },
    schema.nullable(),
  );
}

function parseMetadata(value: unknown) {
  if (value == null) return {};
  const normalized = String(value).trim();
  if (normalized === "") return {};

  try {
    const parsed = JSON.parse(normalized);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function normalizeLocationParts(parts: Partial<{ city: string; state: string; country: string }>) {
  const city = typeof parts.city === "string" ? parts.city.trim() : "";
  const state = typeof parts.state === "string" ? parts.state.trim().toUpperCase() : "";
  const country = typeof parts.country === "string" ? parts.country.trim().toUpperCase() : "";

  if (!city && !state && !country) return null;

  return {
    city: city || "UNKNOWN",
    state,
    country: country || "US",
  };
}

function locationPartsToText(parts: { city: string; state: string; country: string } | null) {
  if (!parts) return null;

  const first = parts.city === "UNKNOWN" ? "" : parts.city;
  const second = parts.state || parts.country;
  const segments = [first, second].filter(Boolean);
  return segments.length > 0 ? segments.join(", ") : null;
}

function parseTextLocation(text: string | null) {
  if (!text) return null;
  const cleaned = text.trim();
  if (!cleaned) return null;

  const parts = cleaned
    .split(",")
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    const city = parts[0];
    const stateOrCountry = parts[1].toUpperCase();
    if (stateOrCountry.length <= 3) {
      return {
        city,
        state: stateOrCountry,
        country: "US",
      };
    }

    return {
      city,
      state: "",
      country: stateOrCountry,
    };
  }

  return {
    city: cleaned,
    state: "",
    country: "US",
  };
}

function parseJsonLocation(text: string | null) {
  if (!text) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("Location JSON must be a valid object");
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Location JSON must be a valid object");
  }

  const locationObj = raw as Record<string, unknown>;
  return normalizeLocationParts({
    city: typeof locationObj.city === "string" ? locationObj.city : "",
    state: typeof locationObj.state === "string" ? locationObj.state : "",
    country: typeof locationObj.country === "string" ? locationObj.country : "",
  });
}

const officialEventSchema = z.object({
  name: z.string().trim().min(2).max(160),
  sport_key: z.string().trim().min(2).max(64),
  date: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD").nullable(),
  ),
  canonical_distance_meters: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      if (normalized === "") return null;
      const parsed = Number.parseInt(normalized, 10);
      if (!Number.isFinite(parsed)) return normalized;
      return parsed;
    },
    z.number().int().min(1).max(1_000_000).nullable(),
  ),
  website_url: optionalHttpsUrl("Website URL"),
  start_local_time: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z
      .string()
      .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Start time must be HH:MM")
      .nullable(),
  ),
  timezone_name: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.string().max(120).nullable(),
  ),
  latitude: optionalNumber("Latitude", z.number()),
  longitude: optionalNumber("Longitude", z.number()),
  status: z.enum(["active", "archived"]),
  parent_event_id: optionalUuid("Parent event"),
  distance_category: optionalText(80),
  metadata: z.preprocess(parseMetadata, z.record(z.string(), z.unknown()).default({})),
  location_mode: z.enum(["text", "json"]).default("text"),
  location_text: optionalText(240),
  location_json: optionalText(4000),
  badge_style_version: z.preprocess(
    (value) => {
      if (value == null) return 1;
      const normalized = String(value).trim();
      if (normalized === "") return 1;
      const parsed = Number(normalized);
      if (!Number.isFinite(parsed)) return normalized;
      return parsed;
    },
    z.number().int().min(1).max(99),
  ),
  badge_variant: z.enum(["official_dark", "external_dark"]).default("official_dark"),
  badge_label_mode: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.enum(["official", "event_record", "verified_result"]).nullable(),
  ),
  badge_verified: z.preprocess(
    (value) => {
      const normalized = String(value ?? "false").trim().toLowerCase();
      return normalized === "true" || normalized === "1" || normalized === "on";
    },
    z.boolean(),
  ),
  badge_subtitle: optionalText(120),
  badge_date_label: optionalText(40),
  badge_athlete_name: optionalText(80),
  badge_result_label: optionalText(80),
  badge_result_type_label: optionalText(80),
  badge_state_code: optionalText(2),
  badge_discipline: optionalText(32),
  badge_accent_color: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z
      .string()
      .regex(/^#[0-9a-fA-F]{3,8}$/, "Accent color must be a hex value like #4A9DFF")
      .nullable(),
  ),
  badge_border_color: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z
      .string()
      .regex(/^#[0-9a-fA-F]{3,8}$/, "Border color must be a hex value like #565656")
      .nullable(),
  ),
  badge_footer_disclaimer: optionalText(320),
  badge_has_state_outline: z.preprocess(
    (value) => {
      const normalized = String(value ?? "true").trim().toLowerCase();
      return normalized === "true" || normalized === "1" || normalized === "on";
    },
    z.boolean(),
  ),
  badge_show_disclaimer: z.preprocess(
    (value) => {
      const normalized = String(value ?? "false").trim().toLowerCase();
      return normalized === "true" || normalized === "1" || normalized === "on";
    },
    z.boolean(),
  ),
});

export const eventInstanceSchema = z.object({
  official_event_id: optionalUuid("Official event"),
  name: z.string().trim().min(2).max(160),
  // Required by the database, which also checks it against sport_types.
  sport_key: z.string().trim().regex(/^[a-z0-9_]{2,64}$/, "Choose a sport"),
  date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  location_string: z.preprocess(
    (value) => {
      if (value == null) return null;
      const normalized = String(value).trim();
      return normalized === "" ? null : normalized;
    },
    z.string().max(200).nullable(),
  ),
  visibility: z.enum(["unlisted", "public"]),
  status: z.enum(["draft", "published", "archived"]),
  duplicate_of_event_instance_id: optionalUuid("Duplicate of"),
});

export const shareTokenCreateSchema = z.object({
  event_instance_id: z.string().uuid("Event instance must be a valid UUID"),
  expires_at: z.preprocess(
    (value) => {
      const normalized = emptyToNull(value as FormDataEntryValue | null | undefined);
      if (!normalized) return null;
      const date = new Date(normalized);
      if (Number.isNaN(date.getTime())) return normalized;
      return date.toISOString();
    },
    z.string().datetime().nullable(),
  ),
});

export function parseOfficialEventForm(formData: FormData) {
  const hasCanonicalDistance = formData.has("canonical_distance_meters");

  const parsed = officialEventSchema.parse({
    name: formData.get("name"),
    sport_key: formData.get("sport_key"),
    date: formData.get("date"),
    canonical_distance_meters: hasCanonicalDistance
      ? formData.get("canonical_distance_meters")
      : undefined,
    website_url: formData.get("website_url"),
    start_local_time: formData.get("start_local_time"),
    timezone_name: formData.get("timezone_name"),
    latitude: formData.get("latitude"),
    longitude: formData.get("longitude"),
    status: formData.get("status") ?? "active",
    parent_event_id: formData.get("parent_event_id"),
    distance_category: formData.get("distance_category"),
    metadata: formData.get("metadata"),
    location_mode: formData.get("location_mode") ?? "text",
    location_text: formData.get("location_text"),
    location_json: formData.get("location_json"),
    badge_style_version: formData.get("badge_style_version") ?? 1,
    badge_variant: formData.get("badge_variant") ?? "official_dark",
    badge_label_mode: formData.get("badge_label_mode"),
    badge_verified: checkboxValue(formData, "badge_verified", "false"),
    badge_subtitle: formData.get("badge_subtitle"),
    badge_date_label: formData.get("badge_date_label"),
    badge_athlete_name: formData.get("badge_athlete_name"),
    badge_result_label: formData.get("badge_result_label"),
    badge_result_type_label: formData.get("badge_result_type_label"),
    badge_state_code: formData.get("badge_state_code"),
    badge_discipline: formData.get("badge_discipline"),
    badge_accent_color: formData.get("badge_accent_color"),
    badge_border_color: formData.get("badge_border_color"),
    badge_footer_disclaimer: formData.get("badge_footer_disclaimer"),
    badge_has_state_outline: checkboxValue(formData, "badge_has_state_outline", "true"),
    badge_show_disclaimer: checkboxValue(formData, "badge_show_disclaimer", "false"),
  });

  const timezoneName = parsed.timezone_name;
  if (timezoneName && !isValidTimeZone(timezoneName)) {
    throw new Error(`Timezone must be a valid IANA zone: ${timezoneName}`);
  }

  let location: string | null = null;
  let metadataLocation: Record<string, string> | null = null;

  if (parsed.location_text) {
    location = parsed.location_text;
    metadataLocation = parseTextLocation(parsed.location_text);
  } else if (parsed.location_json) {
    const normalizedLocation = parseJsonLocation(parsed.location_json);
    if (normalizedLocation) {
      metadataLocation = normalizedLocation;
      location = locationPartsToText(normalizedLocation);
    }
  }

  const latitude = validateLatitude(parsed.latitude);
  const longitude = validateLongitude(parsed.longitude);
  const startAtUtc = deriveStartAtUtc({
    date: parsed.date,
    localStartTime: parsed.start_local_time,
    timezoneName,
  });

  const metadata = {
    ...parsed.metadata,
    ...(metadataLocation ? { location: metadataLocation } : {}),
  };

  const badgeConfig = {
    variant: parsed.badge_variant,
    label_mode: parsed.badge_label_mode,
    subtitle: parsed.badge_subtitle,
    date_label: parsed.badge_date_label,
    athlete_name: parsed.badge_athlete_name,
    result_label: parsed.badge_result_label,
    result_type_label: parsed.badge_result_type_label,
    accent_color: parsed.badge_accent_color,
    border_color: parsed.badge_border_color,
    footer_disclaimer: parsed.badge_footer_disclaimer,
    verified: parsed.badge_verified,
    state_code: parsed.badge_state_code?.toUpperCase() ?? null,
    discipline: parsed.badge_discipline?.toLowerCase() ?? null,
    show_disclaimer: parsed.badge_show_disclaimer,
    has_state_outline: parsed.badge_has_state_outline,
  };

  const payload: {
    name: string;
    sport_key: string;
    date: string | null;
    start_at_utc: string | null;
    timezone_name: string | null;
    latitude: number | null;
    longitude: number | null;
    website_url: string | null;
    status: "active" | "archived";
    parent_event_id: string | null;
    distance_category: string | null;
    location: string | null;
    metadata: Record<string, unknown>;
    badge_style_version: number;
    badge_config: {
      variant: "official_dark" | "external_dark";
      label_mode: "official" | "event_record" | "verified_result" | null;
      subtitle: string | null;
      date_label: string | null;
      athlete_name: string | null;
      result_label: string | null;
      result_type_label: string | null;
      accent_color: string | null;
      border_color: string | null;
      footer_disclaimer: string | null;
      verified: boolean;
      state_code: string | null;
      discipline: string | null;
      show_disclaimer: boolean;
      has_state_outline: boolean;
    };
    canonical_distance_meters?: number | null;
  } = {
    name: parsed.name,
    sport_key: parsed.sport_key,
    date: parsed.date,
    start_at_utc: startAtUtc,
    timezone_name: timezoneName,
    latitude,
    longitude,
    website_url: parsed.website_url,
    status: parsed.status,
    parent_event_id: parsed.parent_event_id,
    distance_category: parsed.distance_category,
    location,
    metadata,
    badge_style_version: parsed.badge_style_version,
    badge_config: badgeConfig,
  };

  if (hasCanonicalDistance) {
    payload.canonical_distance_meters = parsed.canonical_distance_meters;
  }

  return payload;
}

export function parseEventInstanceForm(formData: FormData) {
  return eventInstanceSchema.parse({
    official_event_id: formData.get("official_event_id"),
    name: formData.get("name"),
    sport_key: formData.get("sport_key") ?? "",
    date: formData.get("date"),
    location_string: formData.get("location_string"),
    visibility: formData.get("visibility") ?? "unlisted",
    status: formData.get("status") ?? "draft",
    duplicate_of_event_instance_id: formData.get("duplicate_of_event_instance_id"),
  });
}

export function parseShareTokenCreateForm(formData: FormData) {
  return shareTokenCreateSchema.parse({
    event_instance_id: formData.get("event_instance_id"),
    expires_at: formData.get("expires_at"),
  });
}
