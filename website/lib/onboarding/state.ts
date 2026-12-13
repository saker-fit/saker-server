import "server-only";

import { privacyPresetFromProfile, type PrivacyPreset } from "@/lib/onboarding/rules";

type QueryClient = { from: (table: string) => any };

export type OnboardingProfile = {
  displayName: string;
  username: string;
  timezone: string | null;
  unitSystem: "imperial" | "metric";
  language: string | null;
  dateOfBirth: string;
  sex: string;
  heightCm: number | null;
  activityTier: string;
  maxHeartRate: number | null;
  location: string;
  trainingStart: string;
  trainingEnd: string;
  privacyPreset: PrivacyPreset;
  completedAt: string | null;
};

export type OnboardingModules = {
  food: boolean;
  water: boolean;
  fasting: boolean;
  social: boolean;
  dailyRecap: boolean;
};

export type OnboardingState = { profile: OnboardingProfile; modules: OnboardingModules };

const PROFILE_COLUMNS =
  "display_name, username, timezone, unit_system, language, date_of_birth, sex, height_cm, baseline_activity_tier, " +
  "max_heart_rate_bpm, location, training_window_start, training_window_end, is_public, privacy_settings, onboarding_completed_at";

// Older schemas may lack the granular or Social columns; each retry drops one
// group, as the app's UserSettingsModuleColumns does.
const SETTINGS_COLUMN_SETS = [
  "nutrition_module_enabled, food_logging_enabled, hydration_logging_enabled, fasting_enabled, social_enabled, daily_recap_post_enabled",
  "nutrition_module_enabled, food_logging_enabled, hydration_logging_enabled, fasting_enabled, daily_recap_post_enabled",
  "nutrition_module_enabled, daily_recap_post_enabled",
];

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const hhmm = (value: unknown) => (typeof value === "string" && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : "");

/** Loads the signed-in account's setup state; throws when the profile can't be read. */
export async function loadOnboardingState(client: QueryClient, userId: string): Promise<OnboardingState> {
  const profileResponse = await client.from("user_profiles").select(PROFILE_COLUMNS).eq("id", userId).maybeSingle();
  if (profileResponse.error) throw new Error("Profile is unavailable.");
  const row = (profileResponse.data ?? {}) as Record<string, unknown>;

  let settings: Record<string, unknown> = {};
  for (const columns of SETTINGS_COLUMN_SETS) {
    const response = await client.from("user_settings").select(columns).eq("user_id", userId).limit(1);
    if (!response.error) {
      settings = ((response.data as Record<string, unknown>[] | null) ?? [])[0] ?? {};
      break;
    }
  }
  const legacy = typeof settings.nutrition_module_enabled === "boolean" ? settings.nutrition_module_enabled : true;
  const flag = (key: string, fallback: boolean) => (typeof settings[key] === "boolean" ? (settings[key] as boolean) : fallback);

  return {
    profile: {
      displayName: text(row.display_name),
      username: text(row.username).toLowerCase(),
      timezone: text(row.timezone) || null,
      unitSystem: row.unit_system === "metric" ? "metric" : "imperial",
      language: text(row.language) || null,
      dateOfBirth: text(row.date_of_birth).slice(0, 10),
      sex: text(row.sex),
      heightCm: typeof row.height_cm === "number" ? row.height_cm : null,
      activityTier: text(row.baseline_activity_tier),
      maxHeartRate: typeof row.max_heart_rate_bpm === "number" ? row.max_heart_rate_bpm : null,
      location: text(row.location),
      trainingStart: hhmm(row.training_window_start) || "06:00",
      trainingEnd: hhmm(row.training_window_end),
      privacyPreset: privacyPresetFromProfile(row.privacy_settings, row.is_public === true),
      completedAt: text(row.onboarding_completed_at) || null,
    },
    modules: {
      food: flag("food_logging_enabled", legacy),
      water: flag("hydration_logging_enabled", legacy),
      fasting: flag("fasting_enabled", legacy),
      social: flag("social_enabled", true),
      dailyRecap: flag("daily_recap_post_enabled", false),
    },
  };
}
