import { activityId, activitySport, classifySport } from "@/lib/activities/activity-model";
import { loggedVolumeKg, workingSetCount } from "@/lib/strength/model";
import { readAllRowsResponse } from "../data/pagination.ts";
import type { User } from "@supabase/supabase-js";

import {
  type CompletedPlannerActivity,
  type CompletedPlannerActivitySource,
  type CompletedPlannerActivitySourceStatus,
  loadCompletedPlannerActivityResult,
} from "@/lib/activities/completedActivities";
import {
  addDaysToDateString,
  diffDateStringsInDays,
  getCurrentDateString,
  normalizeTimeZone,
} from "@/lib/plans/planDates";
import {
  formatWeightKgForUnit,
  resolveWeightUnitFromProfileUnitSystem,
  type WeightUnit,
} from "@/lib/plans/weightUnits";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type ActivityHistoryRange = "30d" | "90d" | "365d" | "all";
export type ActivityHistoryModality =
  | "run"
  | "bike"
  | "swim"
  | "walk"
  | "strength"
  | "mobility"
  | "recovery"
  | "other";
export type ActivityHistoryTypeFilter = "all" | ActivityHistoryModality;
export type ActivityHistorySourceFilter = "all" | CompletedPlannerActivitySource;
export type ActivityHistoryPlanFilter = "all" | "linked" | "unlinked";
export type ActivityHistorySourceStatus = CompletedPlannerActivitySourceStatus;
export type ActivityHistoryDistanceUnit = "mi" | "km";

export type ActivityHistoryFilters = {
  range: ActivityHistoryRange;
  type: ActivityHistoryTypeFilter;
  source: ActivityHistorySourceFilter;
  plan: ActivityHistoryPlanFilter;
  q: string;
  activity: string | null;
};

export type ActivityHistoryDateWindow = {
  today: string;
  startDate: string | null;
  endDate: string;
  lookbackDate: string;
  rangeDays: number | null;
  label: string;
};

export type ActivityHistoryProfile = {
  timezone: string;
  distanceUnit: ActivityHistoryDistanceUnit;
  weightUnit: WeightUnit;
};

export type ActivityHistoryActivePlan = {
  id: number | string | null;
  title: string;
  startDate: string | null;
  source: "active_plan" | "empty" | "error";
};

export type ActivityHistoryPlanStats = {
  plannedCount: number;
  completedCount: number;
  missedCount: number;
  linkedActivityCount: number;
  adherencePercent: number | null;
  throughDate: string;
  source: "loaded" | "empty" | "error";
};

export type ActivityHistoryPlanCandidate = {
  plannedWorkoutId: number | string;
  date: string;
  title: string;
  modality: ActivityHistoryModality;
  durationMinutes: number | null;
  distanceMeters: number | null;
  linkedActivityId: string | null;
  linkedActivityTitle: string | null;
  isLinkedToCurrentActivity: boolean;
  matchScore: number;
};

export type ActivityHistoryItem = CompletedPlannerActivity & {
  modality: ActivityHistoryModality;
  linkedToPlan: boolean;
  performanceExcluded?: boolean;
  calendarHref: string;
  strengthVolumeKg: number | null;
  completedSetCount: number;
  linkedPlanTitle: string | null;
  planCandidates: ActivityHistoryPlanCandidate[];
};

export type ActivityHistoryMetricSummary = {
  totalActivities: number;
  activeDays: number;
  durationMinutes: number;
  distanceMeters: number;
  runDistanceMeters: number;
  bikeDistanceMeters: number;
  elevationGainMeters: number;
  strengthVolumeKg: number | null;
  linkedActivities: number;
  unlinkedActivities: number;
  activeDaysPerWeek: number | null;
};

export type ActivityHistoryPeriodAverage = {
  activities: number;
  durationMinutes: number;
  distanceMeters: number;
  elevationGainMeters: number;
  strengthVolumeKg: number;
};

export type ActivityHistoryAverages = {
  weekly: ActivityHistoryPeriodAverage;
  monthly: ActivityHistoryPeriodAverage;
  averageHeartRateBpm: number | null;
  runPaceSecondsPerUnit: number | null;
  bikeSpeedPerHour: number | null;
};

export type ActivityHistoryData = {
  filters: ActivityHistoryFilters;
  profile: ActivityHistoryProfile;
  window: ActivityHistoryDateWindow;
  activePlan: ActivityHistoryActivePlan;
  planStats: ActivityHistoryPlanStats;
  activities: ActivityHistoryItem[];
  selectedActivity: ActivityHistoryItem | null;
  metrics: ActivityHistoryMetricSummary;
  averages: ActivityHistoryAverages;
  sourceStatus: {
    sakerWorkouts: ActivityHistorySourceStatus;
    loggedWorkouts: ActivityHistorySourceStatus;
    healthActivities: ActivityHistorySourceStatus;
    activePlan: "loaded" | "empty" | "error";
    plannedWorkouts: "loaded" | "empty" | "error";
  };
};

type SupabaseLikeClient = {
  from: (table: string) => any;
};

type ActivityHistoryProfileRow = {
  timezone?: string | null;
  unit_system?: string | null;
};

type ActivityHistorySettingsRow = {
  distance_unit?: string | null;
  weight_unit?: string | null;
  unit_system?: string | null;
};

type ActiveProgramRow = {
  id?: number | string | null;
  name?: string | null;
  start_date?: string | null;
};

type PlannedWorkoutStatsRow = {
  id?: number | string | null;
  scheduled_date?: string | null;
  is_completed?: boolean | null;
  is_skipped?: boolean | null;
  completed_workout_id?: number | string | null;
  completed_health_activity_id?: number | string | null;
};

type LinkablePlannedWorkoutRow = PlannedWorkoutStatsRow & {
  name?: string | null;
  workout_type?: string | null;
  duration_minutes?: number | null;
  target_distance_m?: number | null;
  builder_session_type_key?: string | null;
  builder_session_type_label?: string | null;
  session_snapshot?: Record<string, unknown> | null;
};

const activityRanges = new Set<ActivityHistoryRange>(["30d", "90d", "365d", "all"]);
const activityTypes = new Set<ActivityHistoryTypeFilter>([
  "all",
  "run",
  "bike",
  "swim",
  "walk",
  "strength",
  "mobility",
  "recovery",
  "other",
]);
const activitySources = new Set<ActivityHistorySourceFilter>([
  "all",
  "saker_workout",
  "health_activity",
  "logged_workout",
]);
const activityPlanFilters = new Set<ActivityHistoryPlanFilter>(["all", "linked", "unlinked"]);

function safeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function firstText(...values: unknown[]) {
  return values.map(safeText).find((value) => value.length > 0) ?? "";
}

function positiveNumber(value: unknown) {
  const numeric = typeof value === "string" ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric) && numeric > 0
    ? numeric
    : null;
}

function firstSearchValue(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeActivityId(value: unknown) {
  const text = safeText(value);
  if (!text || text.length > 120) return null;
  return /^[a-z0-9:_-]+$/i.test(text) ? text : null;
}

function normalizeSearchQuery(value: unknown) {
  return safeText(value).replace(/\s+/g, " ").slice(0, 80);
}

export function normalizeActivityHistoryFilters(input: {
  range?: unknown;
  type?: unknown;
  source?: unknown;
  plan?: unknown;
  q?: unknown;
  activity?: unknown;
} = {}): ActivityHistoryFilters {
  const range = safeText(input.range);
  const type = safeText(input.type);
  const source = safeText(input.source);
  const plan = safeText(input.plan);

  return {
    range: activityRanges.has(range as ActivityHistoryRange) ? (range as ActivityHistoryRange) : "90d",
    type: activityTypes.has(type as ActivityHistoryTypeFilter) ? (type as ActivityHistoryTypeFilter) : "all",
    source: activitySources.has(source as ActivityHistorySourceFilter)
      ? (source as ActivityHistorySourceFilter)
      : "all",
    plan: activityPlanFilters.has(plan as ActivityHistoryPlanFilter) ? (plan as ActivityHistoryPlanFilter) : "all",
    q: normalizeSearchQuery(input.q),
    activity: normalizeActivityId(input.activity),
  };
}

export function normalizeActivityHistorySearchParams(
  searchParams: Record<string, string | string[] | undefined>,
) {
  return normalizeActivityHistoryFilters({
    range: firstSearchValue(searchParams.range),
    type: firstSearchValue(searchParams.type),
    source: firstSearchValue(searchParams.source),
    plan: firstSearchValue(searchParams.plan),
    q: firstSearchValue(searchParams.q),
    activity: firstSearchValue(searchParams.activity),
  });
}

function resolveDateWindow(input: {
  range: ActivityHistoryRange;
  today: string;
}): ActivityHistoryDateWindow {
  if (input.range === "30d") {
    return {
      today: input.today,
      startDate: addDaysToDateString(input.today, -29),
      endDate: input.today,
      lookbackDate: addDaysToDateString(input.today, -29),
      rangeDays: 30,
      label: "Last 30 days",
    };
  }

  if (input.range === "365d") {
    return {
      today: input.today,
      startDate: addDaysToDateString(input.today, -364),
      endDate: input.today,
      lookbackDate: addDaysToDateString(input.today, -364),
      rangeDays: 365,
      label: "Last 365 days",
    };
  }

  if (input.range === "all") {
    return {
      today: input.today,
      startDate: null,
      endDate: input.today,
      lookbackDate: "1970-01-01",
      rangeDays: null,
      label: "All time",
    };
  }

  return {
    today: input.today,
    startDate: addDaysToDateString(input.today, -89),
    endDate: input.today,
    lookbackDate: addDaysToDateString(input.today, -89),
    rangeDays: 90,
    label: "Last 90 days",
  };
}

const inferModalityFromText: (...values: unknown[]) => ActivityHistoryModality = classifySport;
const inferActivityModality: (activity: CompletedPlannerActivity) => ActivityHistoryModality = activitySport;

function readSummaryNumber(summary: Record<string, unknown> | null, keys: string[]) {
  if (!summary) return null;
  for (const key of keys) {
    const value = positiveNumber(summary[key]);
    if (value != null) return value;
  }
  return null;
}

function activityStrengthVolumeKg(activity: CompletedPlannerActivity) {
  const summaryVolume = readSummaryNumber(activity.details.summary, [
    "strength_volume_kg",
    "strengthVolumeKg",
    "tonnage_kg",
    "tonnageKg",
    "volume_kg",
    "volumeKg",
  ]);
  if (summaryVolume != null) return summaryVolume;

  return loggedVolumeKg(activity);
}

function activityToHistoryItem(activity: CompletedPlannerActivity): ActivityHistoryItem {
  return {
    ...activity,
    modality: inferActivityModality(activity),
    linkedToPlan: activity.plannedWorkoutId != null || activity.planSessionId != null,
    performanceExcluded: false,
    calendarHref: `/calendar?selected=${encodeURIComponent(activity.date)}&date=${encodeURIComponent(activity.date)}`,
    strengthVolumeKg: activityStrengthVolumeKg(activity),
    completedSetCount: workingSetCount(activity),
    linkedPlanTitle: null,
    planCandidates: [],
  };
}

type PerformanceExclusionRow = {
  source_type?: string | null;
  source_id?: string | number | null;
  restored_at?: string | null;
};

function exclusionCanonicalId(row: PerformanceExclusionRow) {
  if (row.source_id == null || row.restored_at != null) return null;
  if (row.source_type === "health_activity" || row.source_type === "logged_workout" || row.source_type === "saker_workout") {
    return activityId(row.source_type, row.source_id);
  }
  return null;
}

async function loadPerformanceExcludedIds(input: {
  client: SupabaseLikeClient;
  userId: string;
}) {
  try {
    const response = await readAllRowsResponse(() => input.client
      .from("activity_performance_exclusions")
      .select("source_type, source_id, restored_at")
      .eq("user_id", input.userId)
      .order("id", { ascending: true }));
    if (response.error) return new Set<string>();
    return new Set(
      ((response.data ?? []) as PerformanceExclusionRow[])
        .map(exclusionCanonicalId)
        .filter((value): value is string => value != null),
    );
  } catch {
    return new Set<string>();
  }
}

function matchesSearch(activity: ActivityHistoryItem, query: string) {
  if (!query) return true;
  const normalizedQuery = query.toLowerCase();
  const haystack = [
    activity.title,
    activity.activityType,
    activity.details.sourceLabel,
    activity.details.notes,
    ...activity.details.exercises.map((exercise) => exercise.name),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return haystack.includes(normalizedQuery);
}

function applyActivityFilters(
  activities: ActivityHistoryItem[],
  filters: ActivityHistoryFilters,
) {
  return activities
    .filter((activity) => filters.source === "all" || activity.source === filters.source)
    .filter((activity) => filters.type === "all" || activity.modality === filters.type)
    .filter((activity) => {
      if (filters.plan === "all") return true;
      return filters.plan === "linked" ? activity.linkedToPlan : !activity.linkedToPlan;
    })
    .filter((activity) => matchesSearch(activity, filters.q))
    .sort((left, right) => right.completedAt.localeCompare(left.completedAt));
}

const canonicalActivityId = activityId;

function readSnapshotText(
  snapshot: Record<string, unknown> | null | undefined,
  key: string,
) {
  const value = snapshot?.[key];
  return typeof value === "string" ? value : "";
}

function planTitle(row: LinkablePlannedWorkoutRow) {
  const display = row.session_snapshot?.display;
  const displayName =
    display && typeof display === "object" && !Array.isArray(display)
      ? (display as Record<string, unknown>).name
      : null;
  return firstText(
    row.name,
    displayName,
    row.builder_session_type_label,
    "Planned workout",
  );
}

function scorePlanCandidate(
  activity: ActivityHistoryItem,
  candidate: Omit<
    ActivityHistoryPlanCandidate,
    "isLinkedToCurrentActivity" | "matchScore"
  >,
) {
  let score = 0;
  if (candidate.modality === activity.modality) score += 100;
  if (
    activity.durationMinutes != null &&
    candidate.durationMinutes != null
  ) {
    const difference =
      Math.abs(activity.durationMinutes - candidate.durationMinutes) /
      Math.max(activity.durationMinutes, candidate.durationMinutes, 1);
    score += Math.max(0, Math.round(40 * (1 - difference)));
  }
  if (
    activity.distanceMeters != null &&
    candidate.distanceMeters != null
  ) {
    const difference =
      Math.abs(activity.distanceMeters - candidate.distanceMeters) /
      Math.max(activity.distanceMeters, candidate.distanceMeters, 1);
    score += Math.max(0, Math.round(30 * (1 - difference)));
  }
  if (candidate.linkedActivityId === activity.id) score += 1000;
  if (candidate.linkedActivityId == null) score += 5;
  return score;
}

function attachPlanCandidates(
  activities: ActivityHistoryItem[],
  rows: LinkablePlannedWorkoutRow[],
) {
  const activityById = new Map(activities.map((activity) => [activity.id, activity]));
  const activityByPlanId = new Map<string, ActivityHistoryItem>();

  for (const activity of activities) {
    if (activity.plannedWorkoutId != null) {
      activityByPlanId.set(String(activity.plannedWorkoutId), activity);
    }
  }

  return activities.map((activity) => {
    const candidates = rows
      .filter(
        (row) =>
          row.id != null &&
          row.scheduled_date === activity.date,
      )
      .map((row): ActivityHistoryPlanCandidate => {
        const explicitLinkedActivityId =
          row.completed_health_activity_id != null
            ? canonicalActivityId(
                "health_activity",
                row.completed_health_activity_id,
              )
            : row.completed_workout_id != null
              ? canonicalActivityId(
                  "logged_workout",
                  row.completed_workout_id,
                )
              : null;
        const linkedActivity =
          (explicitLinkedActivityId
            ? activityById.get(explicitLinkedActivityId)
            : null) ??
          activityByPlanId.get(String(row.id)) ??
          null;
        const linkedActivityId =
          explicitLinkedActivityId ?? linkedActivity?.id ?? null;
        const baseCandidate = {
          plannedWorkoutId: row.id as number | string,
          date: row.scheduled_date as string,
          title: planTitle(row),
          modality: inferModalityFromText(
            row.workout_type,
            row.builder_session_type_key,
            row.builder_session_type_label,
            row.name,
            readSnapshotText(row.session_snapshot, "workoutFormat"),
            readSnapshotText(row.session_snapshot, "sessionIntent"),
          ),
          durationMinutes: positiveNumber(row.duration_minutes),
          distanceMeters: positiveNumber(row.target_distance_m),
          linkedActivityId,
          linkedActivityTitle:
            linkedActivity?.title ??
            (linkedActivityId ? "Another completed activity" : null),
        };

        return {
          ...baseCandidate,
          isLinkedToCurrentActivity: linkedActivityId === activity.id,
          matchScore: scorePlanCandidate(activity, baseCandidate),
        };
      })
      .sort(
        (left, right) =>
          right.matchScore - left.matchScore ||
          left.title.localeCompare(right.title),
      );

    const linkedPlan =
      candidates.find((candidate) => candidate.isLinkedToCurrentActivity) ??
      null;
    return {
      ...activity,
      linkedPlanTitle:
        linkedPlan?.title ??
        (activity.plannedWorkoutId != null ? "Planned workout" : null),
      planCandidates: candidates,
    };
  });
}

function buildMetrics(
  activities: ActivityHistoryItem[],
  window: ActivityHistoryDateWindow,
): ActivityHistoryMetricSummary {
  const activeDays = new Set(activities.map((activity) => activity.date));
  const durationMinutes = activities.reduce((total, activity) => total + (activity.durationMinutes ?? 0), 0);
  const distanceMeters = activities.reduce((total, activity) => total + (activity.distanceMeters ?? 0), 0);
  const runDistanceMeters = activities
    .filter((activity) => activity.modality === "run")
    .reduce((total, activity) => total + (activity.distanceMeters ?? 0), 0);
  const bikeDistanceMeters = activities
    .filter((activity) => activity.modality === "bike")
    .reduce((total, activity) => total + (activity.distanceMeters ?? 0), 0);
  const elevationGainMeters = activities.reduce(
    (total, activity) => total + (activity.elevationGainMeters ?? 0),
    0,
  );
  const strengthVolumeKg = activities.reduce(
    (total, activity) => total + (activity.strengthVolumeKg ?? 0),
    0,
  );
  const linkedActivities = activities.filter((activity) => activity.linkedToPlan).length;
  const firstActivityDate = activities[activities.length - 1]?.date ?? window.startDate;
  const rangeDays =
    window.rangeDays ??
    (firstActivityDate ? diffDateStringsInDays(firstActivityDate, window.endDate) + 1 : null);
  const activeDaysPerWeek =
    rangeDays && rangeDays > 0
      ? Math.round((activeDays.size / Math.max(1, rangeDays / 7)) * 10) / 10
      : null;

  return {
    totalActivities: activities.length,
    activeDays: activeDays.size,
    durationMinutes,
    distanceMeters,
    runDistanceMeters,
    bikeDistanceMeters,
    elevationGainMeters,
    strengthVolumeKg: strengthVolumeKg > 0 ? strengthVolumeKg : null,
    linkedActivities,
    unlinkedActivities: activities.length - linkedActivities,
    activeDaysPerWeek,
  };
}

function roundAverage(value: number) {
  return Math.round(value * 10) / 10;
}

function buildAverages(
  activities: ActivityHistoryItem[],
  window: ActivityHistoryDateWindow,
  distanceUnit: ActivityHistoryDistanceUnit,
): ActivityHistoryAverages {
  const totals = buildMetrics(activities, window);
  const firstActivityDate = activities.reduce<string | null>(
    (earliest, activity) =>
      earliest == null || activity.date < earliest ? activity.date : earliest,
    null,
  );
  const averageStart = window.startDate ?? firstActivityDate ?? window.endDate;
  const spanDays = Math.max(
    1,
    diffDateStringsInDays(averageStart, window.endDate) + 1,
  );
  const weeks = Math.max(1, spanDays / 7);
  const months = Math.max(1, spanDays / 30.4375);

  function period(divisor: number): ActivityHistoryPeriodAverage {
    return {
      activities: roundAverage(totals.totalActivities / divisor),
      durationMinutes: roundAverage(totals.durationMinutes / divisor),
      distanceMeters: roundAverage(totals.distanceMeters / divisor),
      elevationGainMeters: roundAverage(totals.elevationGainMeters / divisor),
      strengthVolumeKg: roundAverage(
        (totals.strengthVolumeKg ?? 0) / divisor,
      ),
    };
  }

  const heartRateActivities = activities.filter(
    (activity) => activity.avgHrBpm != null,
  );
  const weightedHeartRateMinutes = heartRateActivities.reduce(
    (total, activity) =>
      total + (activity.durationMinutes ?? 1),
    0,
  );
  const averageHeartRateBpm =
    heartRateActivities.length > 0
      ? Math.round(
          heartRateActivities.reduce(
            (total, activity) =>
              total +
              (activity.avgHrBpm ?? 0) *
                (activity.durationMinutes ?? 1),
            0,
          ) / Math.max(1, weightedHeartRateMinutes),
        )
      : null;

  const runs = activities.filter(
    (activity) =>
      activity.modality === "run" &&
      activity.durationMinutes != null &&
      activity.distanceMeters != null,
  );
  const runDistanceMeters = runs.reduce(
    (total, activity) => total + (activity.distanceMeters ?? 0),
    0,
  );
  const runDurationSeconds =
    runs.reduce(
      (total, activity) => total + (activity.durationMinutes ?? 0),
      0,
    ) * 60;
  const metersPerDisplayUnit = distanceUnit === "km" ? 1000 : 1609.344;
  const runPaceSecondsPerUnit =
    runDistanceMeters > 0
      ? runDurationSeconds /
        (runDistanceMeters / metersPerDisplayUnit)
      : null;

  const rides = activities.filter(
    (activity) =>
      activity.modality === "bike" &&
      activity.durationMinutes != null &&
      activity.distanceMeters != null,
  );
  const bikeDistanceMeters = rides.reduce(
    (total, activity) => total + (activity.distanceMeters ?? 0),
    0,
  );
  const bikeDurationHours =
    rides.reduce(
      (total, activity) => total + (activity.durationMinutes ?? 0),
      0,
    ) / 60;
  const bikeSpeedPerHour =
    bikeDurationHours > 0
      ? bikeDistanceMeters / metersPerDisplayUnit / bikeDurationHours
      : null;

  return {
    weekly: period(weeks),
    monthly: period(months),
    averageHeartRateBpm,
    runPaceSecondsPerUnit,
    bikeSpeedPerHour,
  };
}

async function loadProfile(input: {
  client: SupabaseLikeClient;
  user: User;
}): Promise<ActivityHistoryProfile> {
  const metadata = input.user.user_metadata ?? {};
  const [profileResponse, settingsResponse] = await Promise.allSettled([
    input.client
      .from("user_profiles")
      .select("timezone, unit_system")
      .eq("id", input.user.id)
      .limit(1),
    input.client
      .from("user_settings")
      .select("distance_unit, weight_unit, unit_system")
      .eq("user_id", input.user.id)
      .limit(1),
  ]);
  const profileRows =
    profileResponse.status === "fulfilled" && !profileResponse.value.error
      ? ((profileResponse.value.data ?? []) as ActivityHistoryProfileRow[])
      : [];
  const settingsRows =
    settingsResponse.status === "fulfilled" && !settingsResponse.value.error
      ? ((settingsResponse.value.data ?? []) as ActivityHistorySettingsRow[])
      : [];
  const profile = profileRows[0] ?? null;
  const settings = settingsRows[0] ?? null;
  const unitSystem =
    settings?.unit_system === "metric" || settings?.unit_system === "imperial"
      ? settings.unit_system
      : profile?.unit_system === "metric" ? "metric" : "imperial";
  const distanceUnit =
    settings?.distance_unit === "km" || settings?.distance_unit === "mi"
      ? settings.distance_unit
      : unitSystem === "metric"
        ? "km"
        : "mi";
  const weightUnit =
    settings?.weight_unit === "kg" || settings?.weight_unit === "lbs"
      ? settings.weight_unit
      : resolveWeightUnitFromProfileUnitSystem(unitSystem);

  return {
    timezone:
      normalizeTimeZone(profile?.timezone) ??
      normalizeTimeZone(metadata.timezone) ??
      "UTC",
    distanceUnit,
    weightUnit,
  };
}

async function loadActivePlan(input: {
  client: SupabaseLikeClient;
  userId: string;
}): Promise<ActivityHistoryActivePlan> {
  const response = await input.client
    .from("training_programs")
    .select("id, name, start_date, updated_at")
    .eq("user_id", input.userId)
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(1);

  if (response.error) {
    return {
      id: null,
      title: "No active plan",
      startDate: null,
      source: "error",
    };
  }

  const row = ((response.data ?? []) as ActiveProgramRow[])[0] ?? null;
  if (!row || row.id == null) {
    return {
      id: null,
      title: "No active plan",
      startDate: null,
      source: "empty",
    };
  }

  return {
    id: row.id,
    title: firstText(row.name, "Active plan"),
    startDate: firstText(row.start_date) || null,
    source: "active_plan",
  };
}

async function loadLinkablePlans(input: {
  client: SupabaseLikeClient;
  userId: string;
  window: ActivityHistoryDateWindow;
}) {
  let query = input.client
    .from("planned_workouts")
    .select(
      "id, name, workout_type, scheduled_date, duration_minutes, target_distance_m, is_completed, is_skipped, completed_workout_id, completed_health_activity_id, builder_session_type_key, builder_session_type_label, session_snapshot",
    )
    .eq("user_id", input.userId)
    .eq("is_current", true)
    .lte("scheduled_date", input.window.endDate);

  if (input.window.startDate) {
    query = query.gte("scheduled_date", input.window.startDate);
  }

  const response = await readAllRowsResponse(() => query
    .order("scheduled_date", { ascending: false })
    .order("id", { ascending: true }));

  if (response.error) return [];
  return (response.data ?? []) as LinkablePlannedWorkoutRow[];
}

async function loadPlanStats(input: {
  client: SupabaseLikeClient;
  userId: string;
  activePlan: ActivityHistoryActivePlan;
  window: ActivityHistoryDateWindow;
  activities: ActivityHistoryItem[];
}): Promise<ActivityHistoryPlanStats> {
  const adherenceThroughDate = addDaysToDateString(input.window.today, -1);
  if (input.activePlan.id == null) {
    return {
      plannedCount: 0,
      completedCount: 0,
      missedCount: 0,
      linkedActivityCount: input.activities.filter((activity) => activity.linkedToPlan).length,
      adherencePercent: null,
      throughDate: adherenceThroughDate,
      source: "empty",
    };
  }

  let query = input.client
    .from("planned_workouts")
    .select("id, scheduled_date, is_completed, is_skipped, completed_workout_id, completed_health_activity_id")
    .eq("user_id", input.userId)
    .eq("program_id", input.activePlan.id)
    .eq("is_current", true)
    .lte("scheduled_date", adherenceThroughDate);

  if (input.window.startDate) {
    query = query.gte("scheduled_date", input.window.startDate);
  }

  const response = await readAllRowsResponse(() => query
    .order("scheduled_date", { ascending: true })
    .order("id", { ascending: true }));

  if (response.error) {
    return {
      plannedCount: 0,
      completedCount: 0,
      missedCount: 0,
      linkedActivityCount: input.activities.filter((activity) => activity.linkedToPlan).length,
      adherencePercent: null,
      throughDate: adherenceThroughDate,
      source: "error",
    };
  }

  const rows = (response.data ?? []) as PlannedWorkoutStatsRow[];
  const linkedPlannedWorkoutIds = new Set(
    input.activities
      .map((activity) => activity.plannedWorkoutId)
      .filter((id): id is number | string => id != null)
      .map(String),
  );
  const accountableRows = rows.filter((row) => row.is_skipped !== true);
  const accountableCompleted = accountableRows.filter((row) => {
    if (row.is_completed === true || row.completed_workout_id != null || row.completed_health_activity_id != null) {
      return true;
    }
    return row.id != null && linkedPlannedWorkoutIds.has(String(row.id));
  }).length;
  const plannedCount = accountableRows.length;

  return {
    plannedCount,
    completedCount: accountableCompleted,
    missedCount: Math.max(0, plannedCount - accountableCompleted),
    linkedActivityCount: input.activities.filter((activity) => activity.linkedToPlan).length,
    adherencePercent: plannedCount > 0 ? Math.round((accountableCompleted / plannedCount) * 100) : null,
    throughDate: adherenceThroughDate,
    source: rows.length > 0 ? "loaded" : "empty",
  };
}

function sourceStatusFromError(value: ActivityHistoryActivePlan["source"]) {
  if (value === "active_plan") return "loaded";
  if (value === "error") return "error";
  return "empty";
}

export function formatActivityHistoryDistance(
  meters: number | null | undefined,
  unit: ActivityHistoryDistanceUnit,
) {
  if (meters == null || meters <= 0) return null;
  const value = unit === "km" ? meters / 1000 : meters / 1609.344;
  const rounded = value >= 10 ? Math.round(value).toString() : value.toFixed(1);
  return `${rounded} ${unit}`;
}

export function formatActivityHistoryWeight(
  weightKg: number | null | undefined,
  unit: WeightUnit,
) {
  if (weightKg == null || weightKg <= 0) return null;
  const formatted = Number.parseFloat(
    formatWeightKgForUnit(weightKg, unit),
  ).toLocaleString("en-US", {
    maximumFractionDigits: 1,
  });
  return `${formatted} ${unit}`;
}

export async function loadActivityHistoryData(input: {
  user: User;
  filters?: Partial<ActivityHistoryFilters>;
  client?: SupabaseLikeClient;
  now?: Date;
}): Promise<ActivityHistoryData> {
  const client = input.client ?? (await createSupabaseServerClient());
  const filters = normalizeActivityHistoryFilters(input.filters);
  const profile = await loadProfile({ client, user: input.user });
  const today = getCurrentDateString({
    now: input.now,
    timeZone: profile.timezone,
  });
  const window = resolveDateWindow({
    range: filters.range,
    today,
  });

  const [activityResult, activePlan, linkablePlanRows, performanceExcludedIds] = await Promise.all([
    loadCompletedPlannerActivityResult({
      client,
      userId: input.user.id,
      lookbackDate: window.lookbackDate,
      timeZone: profile.timezone,
    }),
    loadActivePlan({
      client,
      userId: input.user.id,
    }),
    loadLinkablePlans({
      client,
      userId: input.user.id,
      window,
    }),
    loadPerformanceExcludedIds({
      client,
      userId: input.user.id,
    }),
  ]);
  const allActivities = attachPlanCandidates(
    activityResult.activities.map(activityToHistoryItem).map((activity) => ({
      ...activity,
      performanceExcluded: performanceExcludedIds.has(activity.id),
    })),
    linkablePlanRows,
  );
  const activities = applyActivityFilters(allActivities, filters);
  const countedActivities = activities.filter((activity) => !activity.duplicateOf);
  const selectedActivity =
    (filters.activity
      ? activities.find((activity) => activity.id === filters.activity) ?? null
      : null) ?? activities[0] ?? null;
  const planStats = await loadPlanStats({
    client,
    userId: input.user.id,
    activePlan,
    window,
    activities: allActivities,
  });

  return {
    filters,
    profile,
    window,
    activePlan,
    planStats,
    activities,
    selectedActivity,
    metrics: buildMetrics(countedActivities, window),
    averages: buildAverages(
      countedActivities,
      window,
      profile.distanceUnit,
    ),
    sourceStatus: {
      ...activityResult.sourceStatus,
      activePlan: sourceStatusFromError(activePlan.source),
      plannedWorkouts: planStats.source,
    },
  };
}
