import type { ActivityVisibility } from "@/lib/app-hub/types";

export type SettingsActionResult = {
  ok: boolean;
  message: string;
};

export type SettingsUnitSystem = "imperial" | "metric";
export type SettingsWeightUnit = "lbs" | "kg";
export type SettingsDistanceUnit = "mi" | "km";
export type SettingsHeightUnit = "ft_in" | "cm";
export type SettingsTemperatureUnit = "F" | "C";
export type SettingsTheme = "system" | "light" | "dark";
export type SettingsDateFormat = "YYYY-MM-DD" | "MM/DD/YYYY" | "DD/MM/YYYY";
export type SettingsSex = "male" | "female" | "other" | "prefer_not_to_say";
export type SettingsPreferredEffortMode = "none" | "rpe" | "rir";

export type SettingsManualContext = {
  goals: string;
  injuriesLimitations: string;
  trainingScheduleConstraints: string;
  equipmentConstraints: string;
  coachNotes: string;
  experienceLevel: string;
};

export type SettingsAccount = {
  email: string | null;
  pendingEmail: string | null;
  emailConfirmedAt: string | null;
  createdAt: string | null;
  createdAtLabel: string;
  lastSignInAt: string | null;
  lastSignInAtLabel: string;
};

export type SettingsProfile = {
  displayName: string;
  username: string | null;
  bio: string;
  avatarUrl: string | null;
  isPublic: boolean;
  sex: SettingsSex | null;
  dateOfBirth: string | null;
  location: string;
  heightCm: number | null;
  manualContext: SettingsManualContext;
};

export type SettingsPreferences = {
  timezone: string;
  unitSystem: SettingsUnitSystem;
  weightUnit: SettingsWeightUnit;
  distanceUnit: SettingsDistanceUnit;
  heightUnit: SettingsHeightUnit;
  temperatureUnit: SettingsTemperatureUnit;
  dateFormat: SettingsDateFormat;
  theme: SettingsTheme;
  notificationsEnabled: boolean;
  preferredEffortMode: SettingsPreferredEffortMode;
};

export type SettingsPrivacy = {
  activityVisibility: ActivityVisibility;
  athleteStatsVisibility: ActivityVisibility;
  shareAttributeRatings: boolean;
  shareRunPerformances: boolean;
  shareLiftNumbers: boolean;
  shareBodyweight: boolean;
  shareHeartRate: boolean;
  shareTrainingHistory: boolean;
  arenaPresenceVisible: boolean;
  allowFriendsArenaInvites: boolean;
  allowFriendSearchByHandle: boolean;
};

export type SettingsFriendRelationshipState =
  | "none"
  | "outgoing_request"
  | "incoming_request"
  | "friend";

export type SettingsConnectionUser = {
  requestId?: string | null;
  followId?: string | null;
  userId: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  isPublic?: boolean | null;
  createdAt: string | null;
};

export type SettingsFriendSearchCandidate = {
  requestId: string | null;
  userId: string;
  username: string | null;
  displayName: string;
  avatarUrl: string | null;
  relationshipState: SettingsFriendRelationshipState;
};

export type SettingsFriendSearchState = SettingsActionResult & {
  query: string;
  results: SettingsFriendSearchCandidate[];
};

export type SettingsConnectionSummary = {
  incomingRequests: SettingsConnectionUser[];
  outgoingRequests: SettingsConnectionUser[];
  friends: SettingsConnectionUser[];
  blockedUsers: SettingsConnectionUser[];
};

export type SettingsData = {
  account: SettingsAccount;
  profile: SettingsProfile;
  preferences: SettingsPreferences;
  privacy: SettingsPrivacy;
  connections: SettingsConnectionSummary;
};
