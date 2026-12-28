"use server";

import { checkPasswordWithoutSession } from "@/lib/auth/password-check";
import { checkRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaError, readCaptchaToken } from "@/lib/auth/turnstile";
import { hasLiveAccountAccess } from "@/lib/auth/live-access";
import { getAppUrl } from "@/lib/site-url";
import { isOldEnough } from "@/lib/onboarding/rules";
import {
  PROFILE_REFUSAL_MESSAGES,
  latestCalendarDateOnEarth,
  profileWriteRefusal,
} from "@/lib/profile/write-refusals";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { avatarDisplayUrl } from "@/lib/settings/avatar-display";
import { normalizeAvatarImage } from "@/lib/settings/avatar-image";
import type {
  SettingsActionResult,
  SettingsFriendRelationshipState,
  SettingsFriendSearchCandidate,
  SettingsFriendSearchState,
} from "@/lib/settings/types";
import {
  PROFILE_AVATAR_BUCKET,
  MEDIA_QUOTA_FULL_MESSAGE,
  PROFILE_AVATAR_MAX_BYTES,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_DISPLAY_NAME_MAX_LENGTH,
  PROFILE_EXPERIENCE_LEVEL_MAX_LENGTH,
  PROFILE_LOCATION_MAX_LENGTH,
  PROFILE_MANUAL_CONTEXT_MAX_LENGTH,
  formText,
  hostedProfileAvatarPath,
  isAllowedAvatarMimeType,
  isMediaQuotaExceededError,
  isValidDateOnly,
  isValidHeightCmInput,
  isValidUsername,
  manualContextText,
  normalizeActivityVisibility,
  normalizeDateFormat,
  normalizeDistanceUnit,
  normalizeHeightCm,
  normalizeFriendSearchQuery,
  normalizeHeightUnit,
  normalizePreferredEffortMode,
  normalizeSettingsTimeZone,
  normalizeSex,
  normalizeTemperatureUnit,
  normalizeUnitSystem,
  normalizeUsername,
  normalizeWeightUnit,
  nullableFormText,
} from "@/lib/settings/validation";

function success(message: string): SettingsActionResult {
  return { ok: true, message };
}

function failure(message: string): SettingsActionResult {
  return { ok: false, message };
}

function searchFailure(query: string, message: string): SettingsFriendSearchState {
  return { ok: false, message, query, results: [] };
}

const FRIEND_SEARCH_UNAVAILABLE_COPY =
  "Friend search is temporarily unavailable. You can still copy the room invite link.";

type FriendSearchDiagnostic =
  | "rpc_missing"
  | "permission_denied"
  | "unauthenticated"
  | "anonymous_unsupported"
  | "network_or_env_mismatch"
  | "invalid_query"
  | "blocked_privacy_or_no_results";

function safeRelationshipState(value: unknown): SettingsFriendRelationshipState {
  return value === "friend" ||
    value === "incoming_request" ||
    value === "outgoing_request" ||
    value === "none"
    ? value
    : "none";
}

function friendSearchCandidateFromRow(row: Record<string, unknown>): SettingsFriendSearchCandidate | null {
  const userId = typeof row.user_id === "string" ? row.user_id : "";
  if (!userId) {
    return null;
  }

  const username = typeof row.handle === "string" && row.handle.trim() ? row.handle.trim() : null;
  const displayName =
    typeof row.display_name === "string" && row.display_name.trim()
      ? row.display_name.trim()
      : username ?? "Saker athlete";

  return {
    requestId: typeof row.request_id === "string" && row.request_id.trim() ? row.request_id : null,
    userId,
    username,
    displayName,
    avatarUrl: avatarDisplayUrl(typeof row.avatar_url === "string" ? row.avatar_url : null, userId),
    relationshipState: safeRelationshipState(row.relationship_state),
  };
}

async function requireSettingsUser() {
  const user = await getSessionUser();
  if (!user || !await hasLiveAccountAccess()) {
    return null;
  }
  return user;
}

function revalidateSettingsSurfaces() {
  revalidatePath("/");
  revalidatePath("/dashboard");
  revalidatePath("/settings");
  revalidatePath("/calendar");
  revalidatePath("/activities");
  revalidatePath("/builder");
}

function logSettingsError(_scope: string, error: unknown) {
  reportDiagnostic('settings.mutation', 'failed', error);
}

function readRpcErrorField(error: unknown, field: "code" | "message" | "details" | "hint") {
  if (error instanceof Error && field === "message") {
    return error.message;
  }

  if (typeof error === "object" && error != null && field in error) {
    const value = (error as Record<string, unknown>)[field];
    return typeof value === "string" ? value : "";
  }

  return "";
}

function profileUsernameErrorMessage(error: unknown) {
  const code = readRpcErrorField(error, "code");
  const message = readRpcErrorField(error, "message");
  const cooldownMatch = message.match(
    /Username can only be changed once every 30 days\. Next change available after \d{4}-\d{2}-\d{2}/i,
  );

  if (code === "23505") {
    return "that username is already taken.";
  }

  if (cooldownMatch) {
    return cooldownMatch[0].replace(/^Username/, "username");
  }

  return "username could not be saved. Please refresh and try again.";
}

function classifyFriendSearchRpcError(error: unknown): FriendSearchDiagnostic {
  const code = readRpcErrorField(error, "code");
  const message = readRpcErrorField(error, "message").toLowerCase();
  const details = readRpcErrorField(error, "details").toLowerCase();
  const hint = readRpcErrorField(error, "hint").toLowerCase();
  const combined = `${message} ${details} ${hint}`;

  if (
    code === "PGRST202" ||
    code === "PGRST204" ||
    combined.includes("search_friend_candidates") ||
    combined.includes("schema cache") ||
    combined.includes("could not find the function")
  ) {
    return "rpc_missing";
  }

  if (code === "42501" || combined.includes("permission denied") || combined.includes("action not allowed")) {
    return "permission_denied";
  }

  if (combined.includes("saker account required") || combined.includes("anonymous")) {
    return "anonymous_unsupported";
  }

  if (code === "28000" || combined.includes("authentication required") || combined.includes("jwt")) {
    return "unauthenticated";
  }

  return "network_or_env_mismatch";
}

function logFriendSearchDiagnostic(diagnostic: FriendSearchDiagnostic) {
  reportDiagnostic('settings.friend_search', diagnostic, undefined, 'warn');
}

async function loadCurrentAvatarUrl(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, userId: string) {
  const response = await supabase
    .from("user_profiles")
    .select("avatar_url")
    .eq("id", userId)
    .maybeSingle();

  if (response.error || !response.data) {
    return null;
  }

  return typeof response.data.avatar_url === "string" ? response.data.avatar_url : null;
}

async function deleteOwnedHostedAvatar(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
  avatarUrl: string | null,
) {
  const path = hostedProfileAvatarPath(avatarUrl);
  if (!path || !path.startsWith(`${userId}/`)) {
    return;
  }

  await supabase.storage.from(PROFILE_AVATAR_BUCKET).remove([path]);
}

export async function updateProfileSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to update your profile.");
  }

  const displayName = formText(formData, "display_name");
  const username = normalizeUsername(formData.get("username"));
  const bio = formText(formData, "bio");
  const location = formText(formData, "location");
  const dateOfBirth = nullableFormText(formData, "date_of_birth");
  const sex = normalizeSex(formData.get("sex"));
  const heightInput = formData.get("height_cm");
  const heightCm = normalizeHeightCm(heightInput);
  const isPublic = formData.get("is_public") === "on";
  const manualGoals = manualContextText(formData, "manual_goals");
  const manualInjuriesLimitations = manualContextText(formData, "manual_injuries_limitations");
  const manualTrainingScheduleConstraints = manualContextText(formData, "manual_training_schedule_constraints");
  const manualEquipmentConstraints = manualContextText(formData, "manual_equipment_constraints");
  const manualCoachNotes = manualContextText(formData, "manual_coach_notes");
  const manualExperienceLevel = manualContextText(
    formData,
    "manual_experience_level",
    PROFILE_EXPERIENCE_LEVEL_MAX_LENGTH,
  );

  if (!displayName || displayName.length > PROFILE_DISPLAY_NAME_MAX_LENGTH) {
    return failure(`Display name must be between 1 and ${PROFILE_DISPLAY_NAME_MAX_LENGTH} characters.`);
  }

  if (!isValidUsername(username)) {
    return failure("Username must be 3-24 lowercase letters, numbers, or underscores.");
  }

  if (bio.length > PROFILE_BIO_MAX_LENGTH) {
    return failure(`Bio must be ${PROFILE_BIO_MAX_LENGTH} characters or fewer.`);
  }

  if (location.length > PROFILE_LOCATION_MAX_LENGTH) {
    return failure(`Location must be ${PROFILE_LOCATION_MAX_LENGTH} characters or fewer.`);
  }

  if (!isValidDateOnly(dateOfBirth)) {
    return failure("Date of birth must be a valid calendar date.");
  }

  // Checked against the latest date anywhere on Earth, as the database does.
  if (dateOfBirth && !isOldEnough(dateOfBirth, latestCalendarDateOnEarth())) {
    return failure(PROFILE_REFUSAL_MESSAGES.minimum_age);
  }

  if (!isValidHeightCmInput(heightInput)) {
    return failure("Height must be between 50 and 260 cm.");
  }

  if (
    manualGoals.length > PROFILE_MANUAL_CONTEXT_MAX_LENGTH ||
    manualInjuriesLimitations.length > PROFILE_MANUAL_CONTEXT_MAX_LENGTH ||
    manualTrainingScheduleConstraints.length > PROFILE_MANUAL_CONTEXT_MAX_LENGTH ||
    manualEquipmentConstraints.length > PROFILE_MANUAL_CONTEXT_MAX_LENGTH ||
    manualCoachNotes.length > PROFILE_MANUAL_CONTEXT_MAX_LENGTH ||
    manualExperienceLevel.length > PROFILE_EXPERIENCE_LEVEL_MAX_LENGTH
  ) {
    return failure("Training context is too long.");
  }

  const supabase = await createSupabaseServerClient();
  const currentProfileResponse = await supabase
    .from("user_profiles")
    .select("username")
    .eq("id", user.id)
    .maybeSingle();

  if (currentProfileResponse.error) {
    logSettingsError("updateProfileSettingsAction currentProfile", currentProfileResponse.error);
    return failure("Profile settings could not be loaded. Please refresh and try again.");
  }

  const currentUsername =
    typeof currentProfileResponse.data?.username === "string" && currentProfileResponse.data.username.trim()
      ? currentProfileResponse.data.username.trim().toLowerCase()
      : null;

  const profileDetailsResponse = await supabase.from("user_profiles").upsert(
    {
      id: user.id,
      display_name: displayName,
      bio: bio || null,
      location: location || null,
      date_of_birth: dateOfBirth,
      sex,
      height_cm: heightCm,
      is_public: isPublic,
      manual_goals: manualGoals || null,
      manual_injuries_limitations: manualInjuriesLimitations || null,
      manual_training_schedule_constraints: manualTrainingScheduleConstraints || null,
      manual_equipment_constraints: manualEquipmentConstraints || null,
      manual_coach_notes: manualCoachNotes || null,
      manual_experience_level: manualExperienceLevel || null,
    },
    { onConflict: "id" },
  );

  if (profileDetailsResponse.error) {
    logSettingsError("updateProfileSettingsAction details", profileDetailsResponse.error);
    const refusal = profileWriteRefusal(profileDetailsResponse.error);
    if (refusal) return failure(PROFILE_REFUSAL_MESSAGES[refusal]);
    return failure("Profile settings could not be saved. Please refresh and try again.");
  }

  if (username !== currentUsername) {
    const usernameResponse = await supabase
      .from("user_profiles")
      .update({ username })
      .eq("id", user.id);

    if (usernameResponse.error) {
      logSettingsError("updateProfileSettingsAction username", usernameResponse.error);
      revalidateSettingsSurfaces();
      return failure(`Profile details saved, but ${profileUsernameErrorMessage(usernameResponse.error)}`);
    }
  }

  revalidateSettingsSurfaces();
  return success("Profile settings saved.");
}

export async function updatePreferencesSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to update preferences.");
  }

  const timezoneInput = formText(formData, "timezone");
  const timezone = normalizeSettingsTimeZone(timezoneInput);
  if (timezoneInput && timezone !== timezoneInput) {
    return failure("Timezone must be a valid IANA timezone.");
  }

  const unitSystem = normalizeUnitSystem(formData.get("unit_system"));
  const payload = {
    id: user.id,
    user_id: user.id,
    unit_system: unitSystem,
    weight_unit: normalizeWeightUnit(formData.get("weight_unit")),
    distance_unit: normalizeDistanceUnit(formData.get("distance_unit")),
    height_unit: normalizeHeightUnit(formData.get("height_unit")),
    temperature_unit: normalizeTemperatureUnit(formData.get("temperature_unit")),
    date_format: normalizeDateFormat(formData.get("date_format")),
    // theme and notifications_enabled are not written: the web has no light
    // theme and sends no notifications, so the stored values are left alone.
    preferred_effort_mode: normalizePreferredEffortMode(formData.get("preferred_effort_mode")),
  };

  const supabase = await createSupabaseServerClient();
  const [settingsResponse, profileResponse] = await Promise.all([
    supabase.from("user_settings").upsert(payload, { onConflict: "user_id" }),
    supabase.from("user_profiles").upsert(
      {
        id: user.id,
        timezone,
        unit_system: unitSystem,
      },
      { onConflict: "id" },
    ),
  ]);

  if (settingsResponse.error || profileResponse.error) {
    logSettingsError("updatePreferencesSettingsAction", settingsResponse.error ?? profileResponse.error);
    return failure("Preferences could not be saved. Please refresh and try again.");
  }

  revalidateSettingsSurfaces();
  return success("Preferences saved.");
}

export async function updateSettingsPrivacyAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to update privacy settings.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("user_privacy_settings").upsert(
    {
      user_id: user.id,
      activity_visibility: normalizeActivityVisibility(formData.get("activity_visibility")),
      athlete_stats_visibility: normalizeActivityVisibility(
        formData.get("athlete_stats_visibility"),
      ),
      share_attribute_ratings: formData.get("share_attribute_ratings") === "on",
      share_run_performances: formData.get("share_run_performances") === "on",
      share_lift_numbers: formData.get("share_lift_numbers") === "on",
      share_bodyweight: formData.get("share_bodyweight") === "on",
      share_heart_rate: formData.get("share_heart_rate") === "on",
      share_training_history: formData.get("share_training_history") === "on",
      // While Arena is hidden its toggles are not rendered, so leave the stored
      // values untouched instead of saving them as false.
      ...(isArenaEnabled()
        ? {
            arena_presence_visible: formData.get("arena_presence_visible") === "on",
            allow_friends_arena_invites: formData.get("allow_friends_arena_invites") === "on",
          }
        : {}),
      allow_friend_search_by_handle: formData.get("allow_friend_search_by_handle") === "on",
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );

  if (error) {
    logSettingsError("updateSettingsPrivacyAction", error);
    return failure("Privacy settings could not be saved. Please refresh and try again.");
  }

  revalidateSettingsSurfaces();
  return success("Privacy settings saved.");
}

export async function requestPasswordResetSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user?.email) {
    return failure("Sign in again to request a password reset.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(user.email, {
    redirectTo: `${getAppUrl()}/auth/reset-password`,
    captchaToken: readCaptchaToken(formData),
  });

  if (error) {
    if (isCaptchaError(error)) return failure(CAPTCHA_REQUIRED_MESSAGE);
    logSettingsError("requestPasswordResetSettingsAction", error);
    return failure("Password reset instructions could not be sent right now.");
  }

  return success("We emailed you a reset code. Enter it on the next page to choose a new password.");
}

export async function requestEmailChangeSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to change your email.");
  }

  const email = formText(formData, "email").toLowerCase();
  if (!email || !email.includes("@")) {
    return failure("Enter a valid email address.");
  }

  if (user.email?.toLowerCase() === email) {
    return failure("Enter a different email address.");
  }

  const password = formData.get("current_password");
  if (!user.email || typeof password !== "string" || !password || password.length > 256) {
    return failure("Enter your current password to change your email.");
  }

  // A live session alone is not enough to move the account to another address:
  // re-verify the password for this exact owner, as account deletion does. The
  // check leaves this session alone, so an earned second factor is kept.
  if (!(await checkRateLimit(RATE_LIMITS.passwordCheck, user.id)).allowed) {
    return failure("Too many tries. Wait a minute and try again.");
  }
  const check = await checkPasswordWithoutSession({
    userId: user.id,
    email: user.email,
    password,
    captchaToken: readCaptchaToken(formData),
  });
  if (check === "captcha") return failure(CAPTCHA_REQUIRED_MESSAGE);
  if (check === "wrong") {
    return failure("Password confirmation failed. Try again or reset your password first.");
  }
  if (check !== "ok") {
    return failure("Password confirmation is temporarily unavailable. Wait a moment and try again.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser(
    { email },
    { emailRedirectTo: `${getAppUrl()}/settings` },
  );

  if (error) {
    logSettingsError("requestEmailChangeSettingsAction", error);
    return failure("Email change verification could not be sent right now.");
  }

  revalidatePath("/settings");
  return success("Email change verification sent.");
}

export async function uploadProfileAvatarSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to update your avatar.");
  }

  const file = formData.get("avatar");
  if (!(file instanceof File) || file.size === 0) {
    return failure("Choose an avatar image to upload.");
  }

  if (file.size > PROFILE_AVATAR_MAX_BYTES) {
    return failure("Avatar image must be 4 MB or smaller.");
  }

  if (!isAllowedAvatarMimeType(file.type)) {
    return failure("Avatar image must be PNG, JPEG, or WebP.");
  }

  if (!(await checkRateLimit(RATE_LIMITS.avatarUpload, user.id)).allowed) {
    return failure("That is a lot of pictures at once. Wait a minute and try again.");
  }

  let image: Buffer;
  try { image = await normalizeAvatarImage(new Uint8Array(await file.arrayBuffer())); }
  catch { return failure("Choose a valid static PNG, JPEG, or WebP image no larger than 4096 × 4096 pixels."); }

  const supabase = await createSupabaseServerClient();
  const previousAvatarUrl = await loadCurrentAvatarUrl(supabase, user.id);
  const storagePath = `${user.id}/${randomUUID()}.webp`;
  const upload = await supabase.storage
    .from(PROFILE_AVATAR_BUCKET)
    .upload(storagePath, image, {
      contentType: "image/webp",
      upsert: false,
    });

  if (upload.error) {
    logSettingsError("uploadProfileAvatarSettingsAction upload", upload.error);
    if (isMediaQuotaExceededError(upload.error)) return failure(MEDIA_QUOTA_FULL_MESSAGE);
    return failure("Avatar could not be uploaded right now.");
  }

  const {
    data: { publicUrl },
  } = supabase.storage.from(PROFILE_AVATAR_BUCKET).getPublicUrl(storagePath);

  const { error } = await supabase.from("user_profiles").upsert(
    {
      id: user.id,
      avatar_url: publicUrl,
    },
    { onConflict: "id" },
  );

  if (error) {
    await supabase.storage.from(PROFILE_AVATAR_BUCKET).remove([storagePath]);
    logSettingsError("uploadProfileAvatarSettingsAction profile", error);
    return failure("Avatar could not be saved right now.");
  }

  await deleteOwnedHostedAvatar(supabase, user.id, previousAvatarUrl);
  revalidateSettingsSurfaces();
  return success("Avatar updated.");
}

export async function removeProfileAvatarSettingsAction(
  _: SettingsActionResult,
  _formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to remove your avatar.");
  }

  const supabase = await createSupabaseServerClient();
  const previousAvatarUrl = await loadCurrentAvatarUrl(supabase, user.id);
  const { error } = await supabase
    .from("user_profiles")
    .upsert({ id: user.id, avatar_url: null }, { onConflict: "id" });

  if (error) {
    logSettingsError("removeProfileAvatarSettingsAction", error);
    return failure("Avatar could not be removed right now.");
  }

  await deleteOwnedHostedAvatar(supabase, user.id, previousAvatarUrl);
  revalidateSettingsSurfaces();
  return success("Avatar removed.");
}

export async function searchFriendCandidatesSettingsAction(
  _: SettingsFriendSearchState,
  formData: FormData,
): Promise<SettingsFriendSearchState> {
  const user = await requireSettingsUser();
  const rawQuery = formText(formData, "query");
  const query = normalizeFriendSearchQuery(rawQuery);

  if (!user) {
    logFriendSearchDiagnostic("unauthenticated");
    return searchFailure(rawQuery, "Sign in again to search for friends.");
  }

  if (!query) {
    logFriendSearchDiagnostic("invalid_query");
    return searchFailure(rawQuery, "Search with an exact @handle.");
  }

  if (!(await checkRateLimit(RATE_LIMITS.search, user.id)).allowed) {
    return searchFailure(query, "Too many searches. Wait a minute and try again.");
  }

  let supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;

  try {
    supabase = await createSupabaseServerClient();
  } catch {
    logFriendSearchDiagnostic("network_or_env_mismatch");
    return searchFailure(query, FRIEND_SEARCH_UNAVAILABLE_COPY);
  }

  let response: Awaited<ReturnType<typeof supabase.rpc>>;

  try {
    response = await supabase.rpc("search_friend_candidates", {
      query,
    });
  } catch {
    logFriendSearchDiagnostic("network_or_env_mismatch");
    return searchFailure(query, FRIEND_SEARCH_UNAVAILABLE_COPY);
  }

  const { data, error } = response;

  if (error || !Array.isArray(data)) {
    const diagnostic = error ? classifyFriendSearchRpcError(error) : "network_or_env_mismatch";
    logFriendSearchDiagnostic(diagnostic);
    return searchFailure(query, FRIEND_SEARCH_UNAVAILABLE_COPY);
  }

  const results = (data as Record<string, unknown>[])
    .map(friendSearchCandidateFromRow)
    .filter((candidate): candidate is SettingsFriendSearchCandidate => candidate != null);

  if (results.length === 0) {
    logFriendSearchDiagnostic("blocked_privacy_or_no_results");
  }

  return {
    ok: true,
    message:
      results.length > 0
        ? "Search complete."
        : "No matching exact @handle. Here, an account is found only if it has a username and has turned on friend search by handle.",
    query,
    results,
  };
}

export async function sendFriendRequestSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runFriendTargetRpcAction(
    formData,
    "send_friend_request",
    "Friend request sent.",
    "Friend request could not be sent.",
  );
}

export async function acceptFriendRequestSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runFriendRequestRpcAction(
    formData,
    "accept_friend_request",
    "Friend request accepted.",
    "Friend request could not be accepted.",
  );
}

export async function declineFriendRequestSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runFriendRequestRpcAction(
    formData,
    "decline_friend_request",
    "Friend request declined.",
    "Friend request could not be declined.",
  );
}

export async function cancelFriendRequestSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runFriendRequestRpcAction(
    formData,
    "cancel_friend_request",
    "Friend request cancelled.",
    "Friend request could not be cancelled.",
  );
}

export async function removeFriendSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runFriendTargetRpcAction(
    formData,
    "remove_friend",
    "Friend removed.",
    "Friend could not be removed.",
  );
}

export async function blockUserSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runTargetUserRpcAction(formData, "block_user", "Account blocked.");
}

export async function respondFollowRequestSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to manage connection requests.");
  }

  const requestId = formText(formData, "request_id");
  if (!requestId) {
    return failure("Connection request is missing.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("respond_follow_request", {
    request_id: requestId,
    accept: formData.get("decision") === "accept",
  });

  if (error) {
    logSettingsError("respondFollowRequestSettingsAction", error);
    return failure("Connection request could not be updated.");
  }

  revalidateSettingsSurfaces();
  return success("Connection request updated.");
}

export async function unblockUserSettingsAction(
  _: SettingsActionResult,
  formData: FormData,
): Promise<SettingsActionResult> {
  return await runTargetUserRpcAction(formData, "unblock_user", "Account unblocked.");
}

async function runFriendRequestRpcAction(
  formData: FormData,
  rpcName: "accept_friend_request" | "decline_friend_request" | "cancel_friend_request",
  successMessage: string,
  failureMessage: string,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to manage follow requests.");
  }

  const requestId = formText(formData, "request_id");
  if (!requestId) {
    return failure("Follow request is missing.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc(rpcName, { request_id: requestId });

  if (error) {
    logSettingsError(rpcName, error);
    return failure(failureMessage);
  }

  revalidateSettingsSurfaces();
  return success(successMessage);
}

async function runFriendTargetRpcAction(
  formData: FormData,
  rpcName: "send_friend_request" | "remove_friend",
  successMessage: string,
  failureMessage: string,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to manage friends.");
  }

  const targetId = formText(formData, "target_id");
  if (!targetId) {
    return failure("Account is missing.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc(rpcName, { target_user_id: targetId });

  if (error) {
    logSettingsError(rpcName, error);
    return failure(failureMessage);
  }

  revalidateSettingsSurfaces();
  return success(successMessage);
}

async function runTargetUserRpcAction(
  formData: FormData,
  rpcName: "block_user" | "remove_follower" | "unfollow_user" | "unblock_user",
  successMessage: string,
): Promise<SettingsActionResult> {
  const user = await requireSettingsUser();
  if (!user) {
    return failure("Sign in again to manage connections.");
  }

  const targetId = formText(formData, "target_id");
  if (!targetId) {
    return failure("Account is missing.");
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc(rpcName, { target_id: targetId });

  if (error) {
    logSettingsError(rpcName, error);
    return failure("Connection could not be updated.");
  }

  revalidateSettingsSurfaces();
  return success(successMessage);
}
