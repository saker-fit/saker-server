// First-run setup on the website, mirroring the Saker app's
// FirstRunOnboardingScreen (sakerpro-android lib/screens/
// first_run_onboarding_screen.dart and lib/services/onboarding_service.dart).
// Both write the same columns, and finishing on either sets
// user_profiles.onboarding_completed_at, so setup is done once per account.

export const ONBOARDING_STEPS = ["profile", "modules", "privacy", "about", "finish"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ONBOARDING_PATH = "/onboarding";

/** The `user_profiles.timezone` column default; detection replaces it. */
export const DEFAULT_TIMEZONE = "America/New_York";
export const DEFAULT_LANGUAGE = "en";
export const SUPPORTED_LANGUAGES = ["en", "es", "fr", "de", "pt"] as const;
/** Countries that use US customary units for body measurements (app DeviceDefaults). */
const IMPERIAL_COUNTRIES = new Set(["US", "LR", "MM"]);

// Matches the database check user_profiles_display_name_length_chk (40 characters).
export const DISPLAY_NAME_MAX_LENGTH = 40;
export const LOCATION_MAX_LENGTH = 120;
export const USERNAME_PATTERN = /^[a-z0-9_]{3,24}$/;
export const MIN_MAX_HEART_RATE = 80;
export const MAX_MAX_HEART_RATE = 240;
export const MIN_HEIGHT_CM = 100;
export const MAX_HEIGHT_CM = 260;
export const MINIMUM_AGE = 13;
export const DEFAULT_TRAINING_START = "06:00";

export const OnboardingMessages = {
  displayNameRequired: "Enter the name people will see.",
  displayNameTooLong: `Use ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`,
  usernameInvalid: "3-24 chars: lowercase letters, numbers, underscores.",
  usernameTaken: "Username already taken.",
  usernameSaveFailed: "Could not save that username. Choose another or retry.",
  saveFailed: "Could not save setup. Your changes are retained; please retry.",
  ageRefusal: "Saker is for people 13 and older.",
  heightMetric: "Enter a height between 100 and 260 cm, or leave it empty.",
  heightImperial: "Enter a height between 3'3\" and 8'6\", or leave it empty.",
  maxHeartRate: `Enter a max heart rate between ${MIN_MAX_HEART_RATE} and ${MAX_MAX_HEART_RATE} bpm.`,
  dateOfBirth: "Enter a valid date of birth, or leave it empty.",
  timezone: "Choose a valid time zone.",
  location: `Use ${LOCATION_MAX_LENGTH} characters or fewer for your location.`,
  trainingWindow: "Latest must be after earliest.",
  signInAgain: "Your session ended. Sign in again to continue setup.",
} as const;

export const SEX_OPTIONS = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "intersex", label: "Intersex" },
  { value: "prefer_not_to_say", label: "Prefer not to say" },
] as const;

export const ACTIVITY_OPTIONS = [
  { value: "sedentary", label: "Sedentary" },
  { value: "light", label: "Light" },
  { value: "moderate", label: "Moderate" },
  { value: "high", label: "High" },
] as const;

export type PrivacyPreset = "private" | "followers" | "public";
export const PRIVACY_KEYS = ["show_workouts", "show_routines", "show_nutrition", "show_sleep", "allow_compare"] as const;
/** The settings a preset opens to its audience. */
const PRESET_KEYS = ["show_workouts", "show_routines", "allow_compare"] as const;
/**
 * Health data stays private under every preset (OPE-03): sharing sleep or
 * nutrition is a separate, explicit choice in Settings.
 */
const PRIVATE_HEALTH_KEYS = ["show_nutrition", "show_sleep"] as const;

/** What a privacy preset writes, as the app's privacy step does. */
export function privacyPresetValues(preset: PrivacyPreset) {
  const content = preset === "private" ? "nobody" : preset;
  return {
    settings: Object.fromEntries([
      ...PRESET_KEYS.map((key) => [key, content]),
      ...PRIVATE_HEALTH_KEYS.map((key) => [key, "nobody"]),
    ]) as Record<string, string>,
    isPublic: preset === "public",
    showHardware: preset,
    levelSharing: preset !== "private",
  };
}

/** The preset a saved profile matches; anything mixed reads as Followers. Sleep and nutrition do not tell presets apart. */
export function privacyPresetFromProfile(privacySettings: unknown, isPublic: boolean): PrivacyPreset {
  const settings = privacySettings && typeof privacySettings === "object" ? (privacySettings as Record<string, unknown>) : {};
  const values = PRESET_KEYS.map((key) => settings[key] ?? "followers");
  if (values.every((value) => value === "nobody")) return "private";
  if (values.every((value) => value === "public") && isPublic) return "public";
  return "followers";
}

export function isPrivacyPreset(value: unknown): value is PrivacyPreset {
  return value === "private" || value === "followers" || value === "public";
}

/** Imperial for the US, Liberia and Myanmar; metric elsewhere; imperial with no region. */
export function unitSystemForLocale(locale: string | null | undefined): "imperial" | "metric" {
  if (!locale) return "imperial";
  try {
    const region = new Intl.Locale(locale).region;
    if (!region) return "imperial";
    return IMPERIAL_COUNTRIES.has(region.toUpperCase()) ? "imperial" : "metric";
  } catch {
    return "imperial";
  }
}

export function languageForLocale(locale: string | null | undefined): string | null {
  if (!locale) return null;
  try {
    const language = new Intl.Locale(locale).language.toLowerCase();
    return (SUPPORTED_LANGUAGES as readonly string[]).includes(language) ? language : null;
  } catch {
    return null;
  }
}

function parseDateOnly(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { year, month, day };
}

export function isValidDateOnly(value: string): boolean {
  return parseDateOnly(value) !== null;
}

/** Whole years between a YYYY-MM-DD birth date and a YYYY-MM-DD day, by calendar date. */
export function ageOn(dateOfBirth: string, today: string): number | null {
  const born = parseDateOnly(dateOfBirth);
  const now = parseDateOnly(today);
  if (!born || !now) return null;
  let age = now.year - born.year;
  if (now.month < born.month || (now.month === born.month && now.day < born.day)) age -= 1;
  return age;
}

/** A 13th birthday counts. */
export function isOldEnough(dateOfBirth: string, today: string): boolean {
  const age = ageOn(dateOfBirth, today);
  return age !== null && age >= MINIMUM_AGE;
}

/** 220 − age when a birth date is known (the app's HrZoneCalculator estimate). */
export function estimateMaxHeartRate(dateOfBirth: string | null | undefined, today: string): number | null {
  if (!dateOfBirth) return null;
  const age = ageOn(dateOfBirth, today);
  if (age === null || age < 0) return null;
  const estimate = 220 - age;
  return estimate >= MIN_MAX_HEART_RATE && estimate <= MAX_MAX_HEART_RATE ? estimate : null;
}

export function heightCmFromFeetInches(feet: number, inches: number): number | null {
  if (!Number.isInteger(feet) || !Number.isInteger(inches) || feet < 0 || inches < 0 || inches >= 12) return null;
  return (feet * 12 + inches) * 2.54;
}

export function isValidHeightCm(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value >= MIN_HEIGHT_CM && value <= MAX_HEIGHT_CM;
}

/** "HH:MM" → minutes since midnight, or null. */
export function minutesOfDay(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function isOnboardingStep(value: unknown): value is OnboardingStep {
  return typeof value === "string" && (ONBOARDING_STEPS as readonly string[]).includes(value);
}

/** The steps shown for this account: Privacy only when Social is on. */
export function visibleSteps(socialEnabled: boolean): OnboardingStep[] {
  return ONBOARDING_STEPS.filter((step) => step !== "privacy" || socialEnabled);
}

/**
 * Where setup opens. A missing display name always starts at Your profile;
 * with no step asked for, a named profile starts at the module choices (the
 * app's resume rule with no saved progress).
 */
export function resolveOnboardingStep(
  requested: unknown,
  context: { hasDisplayName: boolean; socialEnabled: boolean },
): OnboardingStep {
  if (!context.hasDisplayName) return "profile";
  if (!isOnboardingStep(requested)) return "modules";
  if (requested === "privacy" && !context.socialEnabled) return "about";
  return requested;
}

export function stepAfter(step: OnboardingStep, socialEnabled: boolean): OnboardingStep | null {
  const steps = visibleSteps(socialEnabled);
  const index = steps.indexOf(step);
  return index >= 0 && index < steps.length - 1 ? steps[index + 1] : null;
}

export function stepBefore(step: OnboardingStep, socialEnabled: boolean): OnboardingStep | null {
  const steps = visibleSteps(socialEnabled);
  const index = steps.indexOf(step);
  return index > 0 ? steps[index - 1] : null;
}

export function onboardingUrl(step: OnboardingStep | null, next: string): string {
  const params = new URLSearchParams();
  if (step) params.set("step", step);
  params.set("next", next);
  return `${ONBOARDING_PATH}?${params.toString()}`;
}

/** The "You're all set" screen shown once after setup is finished. */
export function onboardingDoneUrl(next: string): string {
  return `${ONBOARDING_PATH}?${new URLSearchParams({ done: "1", next }).toString()}`;
}
