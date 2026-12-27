export type WorkoutModality =
  | "run"
  | "bike"
  | "strength"
  | "mobility"
  | "recovery"
  | "rest"
  | "unknown";

// "followers": anyone with an accepted follow (no block); "friends": mutual follows only.
export type ActivityVisibility = "private" | "friends" | "followers" | "public";

export type CtaAction = {
  label: string;
  href: string;
  kind: "primary" | "secondary";
};

export type PlannerObjectiveStatus = "planned" | "completed";

export type PlannerObjectiveDateRelation =
  | "today"
  | "tomorrow"
  | "this_week"
  | "later"
  | "none";

export type PlannerObjective = {
  id: string | number | null;
  title: string;
  modality: WorkoutModality;
  scheduledDate: string | null;
  dateLabel?: string | null;
  dateRelation?: PlannerObjectiveDateRelation;
  status?: PlannerObjectiveStatus;
  durationMinutes: number | null;
  intensityLabel: string | null;
  summaryLabel: string | null;
  description: string | null;
  notes: string | null;
  source: "planned_workouts" | "mock" | "empty";
  cta: CtaAction;
  previewCta?: CtaAction | null;
  startEarlyCta?: CtaAction | null;
};

export type PlannerPreviewBucket = {
  label: "Today" | "Tomorrow" | "This week";
  title: string;
  count: number;
  status: "planned" | "completed" | "empty";
  href: string | null;
};

export type PlannerPreview = {
  today: PlannerPreviewBucket;
  tomorrow: PlannerPreviewBucket;
  thisWeek: PlannerPreviewBucket;
};

export type SuggestedWorkout = {
  id: string;
  title: string;
  modality: WorkoutModality;
  durationMinutes: number | null;
  href: string;
  source: "template" | "mock";
};

export type ProgressSnapshot = {
  unitSystem?: 'imperial' | 'metric';
  distanceUnit?: 'mi' | 'km';
  weightUnit?: 'lbs' | 'kg';
  cyclingDaily?: number[];
  runningDaily?: number[];
  strengthDaily?: number[];
  cyclingMilesWeek: number | null;
  runningMilesWeek: number | null;
  strengthTonnageWeek: number | null;
  recentPrs: Array<{
    id: string;
    label: string;
    value: string;
    achievedAt: string | null;
  }>;
  weeklyCompliancePercent: number | null;
  source: "live" | "mock" | "empty";
};

export type RecentActivity = {
  id: string;
  title: string;
  modality: WorkoutModality;
  completedAt: string;
  durationMinutes: number | null;
  distanceMeters: number | null;
  visibility: ActivityVisibility;
};

export type FriendPresence = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  arenaMode: "free_ride" | "free_run" | "workout";
  joinHref: string | null;
  roomName: string | null;
  visibleSince: string;
};

export type PrivacyState = {
  activityVisibility: ActivityVisibility;
  arenaPresenceVisible: boolean;
  source: "default" | "profile" | "settings";
};

export type AppUserSummary = {
  name: string;
  email: string | null;
  /** True only when the profile loaded and first-run setup is unfinished. */
  needsOnboarding?: boolean;
};

export type AppHubDashboardData = {
  /** The person's own time zone, for times of day. */
  timeZone: string;
  sourceStatus?: {planner:'loaded'|'error';activities:'loaded'|'error';progress:'loaded'|'error'};
  plannerObjective: PlannerObjective;
  plannerObjectives: PlannerObjective[];
  plannerPreview?: PlannerPreview;
  progressSnapshot: ProgressSnapshot;
  quickLaunchActions: CtaAction[];
  suggestedWorkouts: SuggestedWorkout[];
  recentActivities: RecentActivity[];
  friendPresence: FriendPresence[];
  privacy: PrivacyState;
};
