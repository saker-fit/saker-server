"use server";

import { redirect } from "next/navigation";

import { getSessionUser } from "@/lib/auth/session";
import { normalizeInternalRedirectPath } from "@/lib/auth/redirect";
import {
  DEFAULT_LANGUAGE,
  DEFAULT_TIMEZONE,
  DISPLAY_NAME_MAX_LENGTH,
  LOCATION_MAX_LENGTH,
  MAX_MAX_HEART_RATE,
  MIN_MAX_HEART_RATE,
  OnboardingMessages,
  SEX_OPTIONS,
  ACTIVITY_OPTIONS,
  SUPPORTED_LANGUAGES,
  USERNAME_PATTERN,
  estimateMaxHeartRate,
  heightCmFromFeetInches,
  isOldEnough,
  isPrivacyPreset,
  isValidDateOnly,
  isValidHeightCm,
  minutesOfDay,
  onboardingDoneUrl,
  onboardingUrl,
  privacyPresetValues,
  stepAfter,
} from "@/lib/onboarding/rules";
import { loadOnboardingState } from "@/lib/onboarding/state";
import { normalizeTimeZone } from "@/lib/plans/planDates";
import { PROFILE_REFUSAL_MESSAGES, profileWriteRefusal } from "@/lib/profile/write-refusals";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type OnboardingStepResult = { message: string; field?: string };
export type UsernameCheck = "available" | "taken" | "invalid" | "unknown";

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

function field(form: FormData, key: string, maxLength = 256): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function nextPathFor(form: FormData) {
  return normalizeInternalRedirectPath(field(form, "next", 2048) || null, "/dashboard");
}

function todayIn(timezone: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone ?? "UTC" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function signedIn(): Promise<{ client: Client; userId: string } | null> {
  try {
    const user = await getSessionUser();
    if (!user) return null;
    return { client: await createSupabaseServerClient(), userId: user.id };
  } catch {
    return null;
  }
}

function logFailure(_stage: string, error: unknown) {
  // Never logs field values; the diagnostic keeps only a classification.
  reportDiagnostic("onboarding.save", "failed", error);
}

async function updateProfile(client: Client, userId: string, payload: Record<string, unknown>) {
  const { error } = await client.from("user_profiles").update(payload).eq("id", userId);
  return error;
}

async function upsertSettings(client: Client, userId: string, payload: Record<string, unknown>) {
  let row: Record<string, unknown> = { id: userId, user_id: userId, ...payload };
  for (;;) {
    const { error } = await client.from("user_settings").upsert(row, { onConflict: "user_id" });
    if (!error) return null;
    // An older schema without the Social column still saves the rest.
    if ("social_enabled" in row && `${error.message ?? ""}`.includes("social_enabled")) {
      const { social_enabled: _dropped, ...rest } = row;
      row = rest;
      continue;
    }
    return error;
  }
}

async function usernameStatus(client: Client, username: string): Promise<UsernameCheck> {
  if (!USERNAME_PATTERN.test(username)) return "invalid";
  // The database answers for every account, including private ones a table
  // read cannot see, and treats the caller's own current username as available.
  // Anything but a yes/no answer is "unknown": a table read would miss private
  // accounts and could call a taken name available.
  const answer = await client.rpc("is_username_available", { p_username: username });
  if (answer.error) return "unknown";
  return answer.data === true ? "available" : answer.data === false ? "taken" : "unknown";
}

/** Live availability for the optional username field. */
export async function checkUsernameAvailability(raw: string): Promise<UsernameCheck> {
  const session = await signedIn();
  if (!session) return "unknown";
  const username = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  try {
    return await usernameStatus(session.client, username);
  } catch {
    return "unknown";
  }
}

/** Step 1, Your profile: display name (required) and an optional username. */
export async function saveProfileStep(_: OnboardingStepResult, form: FormData): Promise<OnboardingStepResult> {
  const next = nextPathFor(form);
  const displayName = field(form, "display_name", 400);
  if (!displayName) return { message: OnboardingMessages.displayNameRequired, field: "display_name" };
  if (displayName.length > DISPLAY_NAME_MAX_LENGTH) return { message: OnboardingMessages.displayNameTooLong, field: "display_name" };
  const username = field(form, "username", 64).toLowerCase();
  if (username && !USERNAME_PATTERN.test(username)) return { message: OnboardingMessages.usernameInvalid, field: "username" };

  const session = await signedIn();
  if (!session) return { message: OnboardingMessages.signInAgain };
  const { client, userId } = session;
  let socialEnabled = true;
  try {
    const state = await loadOnboardingState(client, userId);
    socialEnabled = state.modules.social;
    const usernameLocked = Boolean(state.profile.username);
    if (username && !usernameLocked && username !== state.profile.username) {
      const status = await usernameStatus(client, username);
      if (status === "taken") return { message: OnboardingMessages.usernameTaken, field: "username" };
    }

    // Units are chosen on this step (prefilled from the browser). Time zone and
    // language come from the browser, written now (as the app writes the
    // phone's) only over the column defaults, so later steps see them.
    const payload: Record<string, unknown> = {
      display_name: displayName,
      unit_system: form.get("unit_system") === "metric" ? "metric" : "imperial",
    };
    const timezone = normalizeTimeZone(field(form, "device_timezone", 64));
    if (timezone && (!state.profile.timezone || state.profile.timezone === DEFAULT_TIMEZONE)) payload.timezone = timezone;
    const language = field(form, "device_language", 8);
    if (
      (SUPPORTED_LANGUAGES as readonly string[]).includes(language) &&
      (state.profile.language ?? DEFAULT_LANGUAGE) === DEFAULT_LANGUAGE &&
      language !== DEFAULT_LANGUAGE
    ) {
      payload.language = language;
    }
    const error = await updateProfile(client, userId, payload);
    if (error) {
      logFailure("profile", error);
      // The only text this step writes is the display name.
      if (profileWriteRefusal(error) === "prohibited_language") {
        return { message: PROFILE_REFUSAL_MESSAGES.prohibited_language, field: "display_name" };
      }
      return { message: OnboardingMessages.saveFailed };
    }
    if (username && !usernameLocked && username !== state.profile.username) {
      const usernameError = await updateProfile(client, userId, { username });
      if (usernameError) {
        logFailure("username", usernameError);
        return {
          message: usernameError.code === "23505" ? OnboardingMessages.usernameTaken : OnboardingMessages.usernameSaveFailed,
          field: "username",
        };
      }
    }
  } catch (error) {
    logFailure("profile", error);
    return { message: OnboardingMessages.saveFailed };
  }
  redirect(onboardingUrl(stepAfter("profile", socialEnabled), next));
}

/** Step 2, What will you use Saker for? "Skip" turns every module on. */
export async function saveModulesStep(_: OnboardingStepResult, form: FormData): Promise<OnboardingStepResult> {
  const next = nextPathFor(form);
  const skip = form.get("intent") === "skip";
  const on = (key: string) => skip || form.get(key) === "on";
  const modules = { food: on("food"), water: on("water"), fasting: on("fasting"), social: on("social") };

  const session = await signedIn();
  if (!session) return { message: OnboardingMessages.signInAgain };
  const error = await upsertSettings(session.client, session.userId, {
    nutrition_module_enabled: modules.food || modules.water || modules.fasting,
    food_logging_enabled: modules.food,
    hydration_logging_enabled: modules.water,
    fasting_enabled: modules.fasting,
    social_enabled: modules.social,
  }).catch((caught: unknown) => caught);
  if (error) {
    logFailure("modules", error);
    return { message: OnboardingMessages.saveFailed };
  }
  redirect(onboardingUrl(stepAfter("modules", modules.social), next));
}

/** Step 3, Privacy (only with Social on): one preset plus the daily recap. */
export async function savePrivacyStep(_: OnboardingStepResult, form: FormData): Promise<OnboardingStepResult> {
  const next = nextPathFor(form);
  const preset = form.get("preset");
  if (!isPrivacyPreset(preset)) return { message: OnboardingMessages.saveFailed };
  const values = privacyPresetValues(preset);
  const dailyRecap = form.get("daily_recap") === "on";

  const session = await signedIn();
  if (!session) return { message: OnboardingMessages.signInAgain };
  const { client, userId } = session;
  try {
    const rpc = await client.rpc("update_privacy_settings", { new_settings: values.settings });
    const profileError = rpc.error ? null : await updateProfile(client, userId, { is_public: values.isPublic, show_hardware: values.showHardware });
    const settingsError = rpc.error || profileError ? null : await upsertSettings(client, userId, { daily_recap_post_enabled: dailyRecap });
    const error = rpc.error ?? profileError ?? settingsError;
    if (error) {
      logFailure("privacy", error);
      return { message: OnboardingMessages.saveFailed };
    }
    // "Show my Saker Level" follows the preset. Optional: never blocks setup.
    try {
      await client.rpc("set_progression_sharing", { p_enabled: values.levelSharing });
    } catch {
      /* Progression may be unavailable on this project. */
    }
  } catch (error) {
    logFailure("privacy", error);
    return { message: OnboardingMessages.saveFailed };
  }
  redirect(onboardingUrl(stepAfter("privacy", true), next));
}

/** Step 4, About you: optional body details, in the units chosen in step 1. */
export async function saveAboutStep(_: OnboardingStepResult, form: FormData): Promise<OnboardingStepResult> {
  const next = nextPathFor(form);
  const session = await signedIn();
  if (!session) return { message: OnboardingMessages.signInAgain };
  const { client, userId } = session;
  if (form.get("intent") === "skip") redirect(onboardingUrl("finish", next));

  let timezone: string | null = null;
  let unitSystem: "imperial" | "metric" = "imperial";
  try {
    const profile = (await loadOnboardingState(client, userId)).profile;
    timezone = profile.timezone;
    unitSystem = profile.unitSystem;
  } catch {
    return { message: OnboardingMessages.saveFailed };
  }
  const payload: Record<string, unknown> = {};
  const today = todayIn(timezone);

  const dateOfBirth = field(form, "date_of_birth", 16);
  if (dateOfBirth) {
    if (!isValidDateOnly(dateOfBirth) || dateOfBirth > today || dateOfBirth < "1900-01-01") {
      return { message: OnboardingMessages.dateOfBirth, field: "date_of_birth" };
    }
    if (!isOldEnough(dateOfBirth, today)) return { message: OnboardingMessages.ageRefusal, field: "date_of_birth" };
    payload.date_of_birth = dateOfBirth;
  }
  const sex = field(form, "sex", 32);
  if (SEX_OPTIONS.some((option) => option.value === sex)) payload.sex = sex;
  const activity = field(form, "activity", 32);
  if (ACTIVITY_OPTIONS.some((option) => option.value === activity)) payload.baseline_activity_tier = activity;

  const heightMessage = unitSystem === "metric" ? OnboardingMessages.heightMetric : OnboardingMessages.heightImperial;
  if (unitSystem === "metric") {
    const raw = field(form, "height_cm", 16);
    if (raw) {
      const cm = Number(raw);
      if (!isValidHeightCm(Number.isFinite(cm) ? cm : null)) return { message: heightMessage, field: "height" };
      payload.height_cm = Math.round(cm * 10) / 10;
    }
  } else {
    const feetRaw = field(form, "height_ft", 4);
    const inchesRaw = field(form, "height_in", 4);
    if (feetRaw || inchesRaw) {
      const cm = heightCmFromFeetInches(Number(feetRaw || "x"), Number(inchesRaw || "0"));
      if (!isValidHeightCm(cm)) return { message: heightMessage, field: "height" };
      payload.height_cm = Math.round(cm * 10) / 10;
    }
  }

  const maxRaw = field(form, "max_heart_rate", 8);
  const maxHeartRate = maxRaw ? Number(maxRaw) : estimateMaxHeartRate(dateOfBirth || null, today);
  if (maxHeartRate !== null) {
    if (!Number.isInteger(maxHeartRate) || maxHeartRate < MIN_MAX_HEART_RATE || maxHeartRate > MAX_MAX_HEART_RATE) {
      return { message: OnboardingMessages.maxHeartRate, field: "max_heart_rate" };
    }
    payload.max_heart_rate_bpm = maxHeartRate;
  }

  if (Object.keys(payload).length === 0) redirect(onboardingUrl("finish", next));
  try {
    const error = await updateProfile(client, userId, payload);
    if (error) {
      logFailure("about", error);
      // The database has the last word on age; its check allows for time zones.
      if (profileWriteRefusal(error) === "minimum_age") {
        return { message: OnboardingMessages.ageRefusal, field: "date_of_birth" };
      }
      return { message: OnboardingMessages.saveFailed };
    }
  } catch (error) {
    logFailure("about", error);
    return { message: OnboardingMessages.saveFailed };
  }
  redirect(onboardingUrl("finish", next));
}

/** Step 5, Finish setting up: training times and location, then done. */
export async function completeOnboarding(_: OnboardingStepResult, form: FormData): Promise<OnboardingStepResult> {
  const next = nextPathFor(form);
  const timezone = normalizeTimeZone(field(form, "timezone", 64));
  if (!timezone) return { message: OnboardingMessages.timezone, field: "timezone" };
  const location = field(form, "location", 400);
  if (location.length > LOCATION_MAX_LENGTH) return { message: OnboardingMessages.location, field: "location" };
  const start = field(form, "training_start", 8) || "06:00";
  const startMinutes = minutesOfDay(start);
  const endMode = form.get("training_end_mode") === "custom" ? "custom" : "sunset";
  const end = endMode === "custom" ? field(form, "training_end", 8) : "";
  const endMinutes = end ? minutesOfDay(end) : null;
  if (startMinutes === null || (endMode === "custom" && (endMinutes === null || endMinutes <= startMinutes))) {
    return { message: OnboardingMessages.trainingWindow, field: "training_end" };
  }

  const session = await signedIn();
  if (!session) return { message: OnboardingMessages.signInAgain };
  try {
    const scheduleError = await updateProfile(session.client, session.userId, {
      timezone,
      location: location || null,
      training_window_start: `${start.slice(0, 5)}:00`,
      training_window_end: endMode === "custom" ? `${end.slice(0, 5)}:00` : null,
    });
    const doneError = scheduleError
      ? null
      : await updateProfile(session.client, session.userId, { onboarding_completed_at: new Date().toISOString() });
    if (scheduleError || doneError) {
      logFailure("complete", scheduleError ?? doneError);
      return { message: OnboardingMessages.saveFailed };
    }
  } catch (error) {
    logFailure("complete", error);
    return { message: OnboardingMessages.saveFailed };
  }
  redirect(onboardingDoneUrl(next));
}
