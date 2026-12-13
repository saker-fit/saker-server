import type { User } from "@supabase/supabase-js";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { avatarDisplayUrl } from "./avatar-display";
import type {
  SettingsConnectionSummary,
  SettingsConnectionUser,
  SettingsData,
  SettingsManualContext,
  SettingsPreferences,
  SettingsProfile,
} from "@/lib/settings/types";
import {
  normalizeActivityVisibility,
  normalizeDateFormat,
  normalizeDistanceUnit,
  normalizeHeightUnit,
  normalizeHeightCm,
  normalizePreferredEffortMode,
  normalizeSettingsTimeZone,
  normalizeSex,
  normalizeTemperatureUnit,
  normalizeTheme,
  normalizeUnitSystem,
  normalizeWeightUnit,
} from "@/lib/settings/validation";

type SupabaseLikeClient = {
  from: (table: string) => any;
  rpc?: (functionName: string, args?: Record<string, unknown>) => PromiseLike<{
    data: unknown;
    error: { message?: string } | Error | null;
  }>;
};

type UserProfileRow = {
  display_name?: string | null;
  username?: string | null;
  bio?: string | null;
  avatar_url?: string | null;
  is_public?: boolean | null;
  timezone?: string | null;
  unit_system?: string | null;
  sex?: string | null;
  date_of_birth?: string | null;
  location?: string | null;
  height_cm?: number | string | null;
  manual_goals?: string | null;
  manual_injuries_limitations?: string | null;
  manual_training_schedule_constraints?: string | null;
  manual_equipment_constraints?: string | null;
  manual_coach_notes?: string | null;
  manual_experience_level?: string | null;
};

type UserSettingsRow = {
  unit_system?: string | null;
  weight_unit?: string | null;
  distance_unit?: string | null;
  height_unit?: string | null;
  temperature_unit?: string | null;
  date_format?: string | null;
  theme?: string | null;
  notifications_enabled?: boolean | null;
  preferred_effort_mode?: string | null;
};

type PrivacySettingsRow = {
  activity_visibility?: string | null;
  athlete_stats_visibility?: string | null;
  share_attribute_ratings?: boolean | null;
  share_run_performances?: boolean | null;
  share_lift_numbers?: boolean | null;
  share_bodyweight?: boolean | null;
  share_heart_rate?: boolean | null;
  share_training_history?: boolean | null;
  arena_presence_visible?: boolean | null;
  allow_friends_arena_invites?: boolean | null;
  allow_friend_search_by_handle?: boolean | null;
};

type ConnectionRow = {
  request_id?: string | null;
  follow_id?: string | null;
  user_id?: string | null;
  username?: string | null;
  display_name?: string | null;
  avatar_url?: string | null;
  is_public?: boolean | null;
  requested_at?: string | null;
  friended_at?: string | null;
  followed_at?: string | null;
  blocked_at?: string | null;
};

function safeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function firstText(...values: unknown[]) {
  return values.map(safeText).find((value) => value.length > 0) ?? "";
}

function resolveFallbackDisplayName(user: User) {
  const metadata = user.user_metadata ?? {};
  return firstText(
    metadata.full_name,
    metadata.name,
    metadata.display_name,
    user.email?.split("@")[0],
    "Saker athlete",
  );
}

function normalizeDateOfBirth(value: unknown) {
  const date = safeText(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function emptyManualContext(): SettingsManualContext {
  return {
    goals: "",
    injuriesLimitations: "",
    trainingScheduleConstraints: "",
    equipmentConstraints: "",
    coachNotes: "",
    experienceLevel: "",
  };
}

function defaultProfile(user: User): SettingsProfile {
  return {
    displayName: resolveFallbackDisplayName(user),
    username: null,
    bio: "",
    avatarUrl: null,
    isPublic: false,
    sex: null,
    dateOfBirth: null,
    location: "",
    heightCm: null,
    manualContext: emptyManualContext(),
  };
}

function profileFromRow(user: User, row: UserProfileRow | null): SettingsProfile {
  const fallback = defaultProfile(user);

  if (!row) {
    return fallback;
  }

  return {
    displayName: firstText(row.display_name, row.username, fallback.displayName),
    username: safeText(row.username) || null,
    bio: safeText(row.bio),
    avatarUrl: avatarDisplayUrl(safeText(row.avatar_url), user.id),
    isPublic: row.is_public === true,
    sex: normalizeSex(row.sex),
    dateOfBirth: normalizeDateOfBirth(row.date_of_birth),
    location: safeText(row.location),
    heightCm: normalizeHeightCm(row.height_cm),
    manualContext: {
      goals: safeText(row.manual_goals),
      injuriesLimitations: safeText(row.manual_injuries_limitations),
      trainingScheduleConstraints: safeText(row.manual_training_schedule_constraints),
      equipmentConstraints: safeText(row.manual_equipment_constraints),
      coachNotes: safeText(row.manual_coach_notes),
      experienceLevel: safeText(row.manual_experience_level),
    },
  };
}

function defaultPreferences(profile?: UserProfileRow | null): SettingsPreferences {
  const unitSystem = normalizeUnitSystem(profile?.unit_system);
  return {
    timezone: normalizeSettingsTimeZone(profile?.timezone),
    unitSystem,
    weightUnit: unitSystem === "metric" ? "kg" : "lbs",
    distanceUnit: unitSystem === "metric" ? "km" : "mi",
    heightUnit: unitSystem === "metric" ? "cm" : "ft_in",
    temperatureUnit: unitSystem === "metric" ? "C" : "F",
    dateFormat: "YYYY-MM-DD",
    theme: "system",
    notificationsEnabled: true,
    preferredEffortMode: "none",
  };
}

function preferencesFromRows(profile: UserProfileRow | null, settings: UserSettingsRow | null): SettingsPreferences {
  const defaults = defaultPreferences(profile);
  const unitSystem = normalizeUnitSystem(settings?.unit_system ?? profile?.unit_system);
  return {
    timezone: normalizeSettingsTimeZone(profile?.timezone ?? defaults.timezone),
    unitSystem,
    weightUnit: normalizeWeightUnit(settings?.weight_unit ?? defaults.weightUnit),
    distanceUnit: normalizeDistanceUnit(settings?.distance_unit ?? defaults.distanceUnit),
    heightUnit: normalizeHeightUnit(settings?.height_unit ?? defaults.heightUnit),
    temperatureUnit: normalizeTemperatureUnit(settings?.temperature_unit ?? defaults.temperatureUnit),
    dateFormat: normalizeDateFormat(settings?.date_format ?? defaults.dateFormat),
    theme: normalizeTheme(settings?.theme ?? defaults.theme),
    notificationsEnabled: settings?.notifications_enabled !== false,
    preferredEffortMode: normalizePreferredEffortMode(settings?.preferred_effort_mode ?? defaults.preferredEffortMode),
  };
}

function connectionUserFromRow(row: ConnectionRow): SettingsConnectionUser | null {
  const userId = safeText(row.user_id);
  if (!userId) {
    return null;
  }

  return {
    requestId: safeText(row.request_id) || null,
    followId: safeText(row.follow_id) || null,
    userId,
    username: safeText(row.username) || null,
    displayName: firstText(row.display_name, row.username, "Saker athlete"),
    avatarUrl: avatarDisplayUrl(safeText(row.avatar_url), userId),
    isPublic: typeof row.is_public === "boolean" ? row.is_public : null,
    createdAt:
      safeText(row.requested_at) ||
      safeText(row.friended_at) ||
      safeText(row.followed_at) ||
      safeText(row.blocked_at) ||
      null,
  };
}

function formatAccountDateLabel(value: string | null, timeZone: string) {
  if (!value) return "Not available";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "Not available";
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(parsed);
}

async function maybeSingle<T>(query: any): Promise<T | null> {
  const response = await query.maybeSingle();
  if (response.error || !response.data) {
    return null;
  }
  return response.data as T;
}

async function loadProfileRow(client: SupabaseLikeClient, userId: string) {
  return await maybeSingle<UserProfileRow>(
    client
      .from("user_profiles")
      .select("display_name, username, bio, avatar_url, is_public, timezone, unit_system, sex, date_of_birth, location, height_cm, manual_goals, manual_injuries_limitations, manual_training_schedule_constraints, manual_equipment_constraints, manual_coach_notes, manual_experience_level")
      .eq("id", userId),
  );
}

async function loadSettingsRow(client: SupabaseLikeClient, userId: string) {
  return await maybeSingle<UserSettingsRow>(
    client
      .from("user_settings")
      .select("unit_system, weight_unit, distance_unit, height_unit, temperature_unit, date_format, theme, notifications_enabled, preferred_effort_mode")
      .eq("user_id", userId),
  );
}

async function loadPrivacyRow(client: SupabaseLikeClient, userId: string) {
  return await maybeSingle<PrivacySettingsRow>(
    client
      .from("user_privacy_settings")
      .select("activity_visibility, athlete_stats_visibility, share_attribute_ratings, share_run_performances, share_lift_numbers, share_bodyweight, share_heart_rate, share_training_history, arena_presence_visible, allow_friends_arena_invites, allow_friend_search_by_handle")
      .eq("user_id", userId),
  );
}

async function loadConnectionList(
  client: SupabaseLikeClient,
  functionName: string,
  args?: Record<string, unknown>,
) {
  if (typeof client.rpc !== "function") {
    return [];
  }

  const response = await client.rpc(functionName, args);
  if (response.error || !Array.isArray(response.data)) {
    return [];
  }

  return (response.data as ConnectionRow[])
    .map(connectionUserFromRow)
    .filter((user): user is SettingsConnectionUser => user != null);
}

async function loadConnections(client: SupabaseLikeClient): Promise<SettingsConnectionSummary> {
  const [incomingRequests, outgoingRequests, friends, blockedUsers] = await Promise.all([
    loadConnectionList(client, "list_incoming_friend_requests", { lim: 20, cursor_ts: null }),
    loadConnectionList(client, "list_outgoing_friend_requests", { lim: 20, cursor_ts: null }),
    loadConnectionList(client, "list_friends", { lim: 50, cursor_ts: null }),
    loadConnectionList(client, "list_blocked_users", { lim: 20, cursor_ts: null }),
  ]);

  return {
    incomingRequests,
    outgoingRequests,
    friends,
    blockedUsers,
  };
}

export async function loadSettingsData(input: {
  user: User;
  client?: SupabaseLikeClient;
}): Promise<SettingsData> {
  const client = input.client ?? (await createSupabaseServerClient());

  const [profileResult, settingsResult, privacyResult, connectionsResult] = await Promise.allSettled([
    loadProfileRow(client, input.user.id),
    loadSettingsRow(client, input.user.id),
    loadPrivacyRow(client, input.user.id),
    loadConnections(client),
  ]);

  const profileRow = profileResult.status === "fulfilled" ? profileResult.value : null;
  const settingsRow = settingsResult.status === "fulfilled" ? settingsResult.value : null;
  const privacyRow = privacyResult.status === "fulfilled" ? privacyResult.value : null;
  const connections =
    connectionsResult.status === "fulfilled"
      ? connectionsResult.value
      : {
          incomingRequests: [],
          outgoingRequests: [],
          friends: [],
          blockedUsers: [],
        };
  const preferences = preferencesFromRows(profileRow, settingsRow);

  return {
    account: {
      email: input.user.email ?? null,
      pendingEmail: safeText((input.user as { new_email?: unknown }).new_email) || null,
      emailConfirmedAt: safeText(input.user.email_confirmed_at) || null,
      createdAt: safeText(input.user.created_at) || null,
      createdAtLabel: formatAccountDateLabel(
        safeText(input.user.created_at) || null,
        preferences.timezone,
      ),
      lastSignInAt: safeText(input.user.last_sign_in_at) || null,
      lastSignInAtLabel: formatAccountDateLabel(
        safeText(input.user.last_sign_in_at) || null,
        preferences.timezone,
      ),
    },
    profile: profileFromRow(input.user, profileRow),
    preferences,
    privacy: {
      activityVisibility: normalizeActivityVisibility(privacyRow?.activity_visibility),
      athleteStatsVisibility: normalizeActivityVisibility(
        privacyRow?.athlete_stats_visibility,
      ),
      shareAttributeRatings: privacyRow?.share_attribute_ratings === true,
      shareRunPerformances: privacyRow?.share_run_performances === true,
      shareLiftNumbers: privacyRow?.share_lift_numbers === true,
      shareBodyweight: privacyRow?.share_bodyweight === true,
      shareHeartRate: privacyRow?.share_heart_rate === true,
      shareTrainingHistory: privacyRow?.share_training_history === true,
      arenaPresenceVisible: privacyRow?.arena_presence_visible === true,
      allowFriendsArenaInvites: privacyRow?.allow_friends_arena_invites === true,
      allowFriendSearchByHandle: privacyRow?.allow_friend_search_by_handle === true,
    },
    connections,
  };
}
