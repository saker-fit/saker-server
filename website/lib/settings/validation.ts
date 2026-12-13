import type { ActivityVisibility } from "@/lib/app-hub/types";
import { normalizeTimeZone } from "@/lib/plans/planDates.ts";
import type {
  SettingsDateFormat,
  SettingsDistanceUnit,
  SettingsFriendSearchState,
  SettingsHeightUnit,
  SettingsPreferredEffortMode,
  SettingsSex,
  SettingsTemperatureUnit,
  SettingsTheme,
  SettingsUnitSystem,
  SettingsWeightUnit,
} from "@/lib/settings/types";

export const SETTINGS_ACTION_INITIAL_STATE = {
  ok: false,
  message: "",
};

export const SETTINGS_FRIEND_SEARCH_INITIAL_STATE: SettingsFriendSearchState = {
  ok: false,
  message: "",
  query: "",
  results: [],
};

export const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;
export const PROFILE_BIO_MAX_LENGTH = 300;
// Matches the database check user_profiles_display_name_length_chk (40 characters).
export const PROFILE_DISPLAY_NAME_MAX_LENGTH = 40;
export const PROFILE_LOCATION_MAX_LENGTH = 120;
export const PROFILE_MANUAL_CONTEXT_MAX_LENGTH = 2000;
export const PROFILE_EXPERIENCE_LEVEL_MAX_LENGTH = 80;
export const PROFILE_AVATAR_MAX_BYTES = 4 * 1024 * 1024;
// Profile photos share the app's post-images bucket and its owner-visibility policy.
export const PROFILE_AVATAR_BUCKET = "post-images";

export const activityVisibilityValues = ["private", "friends", "followers", "public"] as const;
export const unitSystemValues = ["imperial", "metric"] as const;
export const weightUnitValues = ["lbs", "kg"] as const;
export const distanceUnitValues = ["mi", "km"] as const;
export const heightUnitValues = ["ft_in", "cm"] as const;
export const temperatureUnitValues = ["F", "C"] as const;
export const themeValues = ["system", "light", "dark"] as const;
export const dateFormatValues = ["YYYY-MM-DD", "MM/DD/YYYY", "DD/MM/YYYY"] as const;
export const sexValues = ["male", "female", "other", "prefer_not_to_say"] as const;
export const preferredEffortModeValues = ["none", "rpe", "rir"] as const;
export const profileAvatarMimeTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export function isAllowedAvatarMimeType(value: string) {
  return profileAvatarMimeTypes.includes(value as (typeof profileAvatarMimeTypes)[number]);
}

function isOneOf<T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && values.includes(value);
}

export function formText(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function nullableFormText(formData: FormData, key: string) {
  const value = formText(formData, key);
  return value.length > 0 ? value : null;
}

export function normalizeActivityVisibility(value: unknown): ActivityVisibility {
  return isOneOf(value, activityVisibilityValues) ? value : "private";
}

export function normalizeUnitSystem(value: unknown): SettingsUnitSystem {
  return isOneOf(value, unitSystemValues) ? value : "imperial";
}

export function normalizeWeightUnit(value: unknown): SettingsWeightUnit {
  return isOneOf(value, weightUnitValues) ? value : "lbs";
}

export function normalizeDistanceUnit(value: unknown): SettingsDistanceUnit {
  return isOneOf(value, distanceUnitValues) ? value : "mi";
}

export function normalizeHeightUnit(value: unknown): SettingsHeightUnit {
  return isOneOf(value, heightUnitValues) ? value : "ft_in";
}

export function normalizeTemperatureUnit(value: unknown): SettingsTemperatureUnit {
  return isOneOf(value, temperatureUnitValues) ? value : "F";
}

export function normalizeTheme(value: unknown): SettingsTheme {
  return isOneOf(value, themeValues) ? value : "system";
}

export function normalizeDateFormat(value: unknown): SettingsDateFormat {
  return isOneOf(value, dateFormatValues) ? value : "YYYY-MM-DD";
}

export function normalizePreferredEffortMode(value: unknown): SettingsPreferredEffortMode {
  return isOneOf(value, preferredEffortModeValues) ? value : "none";
}

export function normalizeSex(value: unknown): SettingsSex | null {
  return isOneOf(value, sexValues) ? value : null;
}

export function normalizeHeightCm(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") {
    return null;
  }

  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!raw) {
    return null;
  }

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 50 || parsed > 260) {
    return null;
  }

  return Math.round(parsed * 10) / 10;
}

export function isValidHeightCmInput(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") {
    return true;
  }
  const raw = typeof value === "number" ? String(value) : value.trim();
  return raw.length === 0 || normalizeHeightCm(raw) != null;
}

export function manualContextText(formData: FormData, key: string, _maxLength = PROFILE_MANUAL_CONTEXT_MAX_LENGTH) {
  return formText(formData, key);
}

export function normalizeUsername(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }

  const username = value.trim().toLowerCase();
  if (!username) {
    return null;
  }

  return username;
}

export function isValidUsername(value: string | null) {
  return value == null || USERNAME_PATTERN.test(value);
}

export function normalizeFriendSearchQuery(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }

  const query = value.trim();
  if (!query) {
    return null;
  }

  const handle = query.startsWith("@") ? query.slice(1) : query;
  const normalizedHandle = handle.trim().toLowerCase();
  return USERNAME_PATTERN.test(normalizedHandle) ? `@${normalizedHandle}` : null;
}

export function isValidDateOnly(value: string | null) {
  if (value == null) {
    return true;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function normalizeSettingsTimeZone(value: unknown) {
  return normalizeTimeZone(value) ?? "UTC";
}

export function hostedProfileAvatarPath(url: string | null | undefined) {
  if (!url) {
    return null;
  }

  const marker = `/storage/v1/object/public/${PROFILE_AVATAR_BUCKET}/`;
  const markerIndex = url.indexOf(marker);
  if (markerIndex < 0) {
    return null;
  }

  const rawPath = url.slice(markerIndex + marker.length).split("?")[0];
  try { return rawPath ? decodeURIComponent(rawPath) : null; } catch { return null; }
}

// The per-account photo quota (post-images plus private-post-passport-media)
// is enforced by a database trigger that raises SQLSTATE 53400. Storage passes
// it on as an HTTP 500 whose message reads "database error, code: 53400".
export const MEDIA_QUOTA_SQLSTATE = "53400";
export const MEDIA_QUOTA_FULL_MESSAGE =
  "Your photo storage is full. Delete some posts with photos in the Saker app to free up space, then try again.";

const MEDIA_QUOTA_PATTERN = /(^|\D)53400(\D|$)/;

export function isMediaQuotaExceededError(error: unknown) {
  if (error == null || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  for (const key of ["code", "message", "error", "details"]) {
    const value = record[key];
    if (typeof value === "string" && MEDIA_QUOTA_PATTERN.test(value)) return true;
  }
  return false;
}

export function fileExtensionForAvatarMimeType(mimeType: string) {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  return null;
}
