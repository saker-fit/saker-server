import { activitySport, type ActivitySport } from "@/lib/activities/activity-model";
import {
  loadCompletedPlannerActivityResult,
  type CompletedPlannerActivity,
} from "@/lib/activities/completedActivities";
import { loggedVolumeKg } from "@/lib/strength/model";
import { isDerivedPerformanceSnapshotEnabled } from "@/lib/performance/feature";
import { readAllRowsResponse, readRowsForIdsResponse } from "../data/pagination.ts";
import type { User } from "@supabase/supabase-js";

import type {
  ActivityVisibility,
  AppHubDashboardData,
  FriendPresence,
  PlannerObjective,
  PlannerPreview,
  ProgressSnapshot,
  PrivacyState,
  RecentActivity,
  WorkoutModality,
} from "@/lib/app-hub/types";
import {
  createAppHubQuickLaunchActions,
  createPlanTodayCta,
  createPlannedWorkoutCta,
} from "@/lib/app-hub/cta";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import {
  addDaysToDateString,
  diffDateStringsInDays,
  getCurrentDateString,
  getPlanWeekday,
  normalizeTimeZone,
} from "@/lib/plans/planDates.ts";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseLikeClient = {
  from: (table: string) => any;
  rpc?: (
    functionName: string,
    args?: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | Error | null }>;
};

type DashboardProfile = {
  displayName: string | null;
  timezone: string | null;
  unitSystem: "imperial" | "metric";
  distanceUnit?:'mi'|'km';weightUnit?:'lbs'|'kg';hasError?:boolean;
};

type PlannedWorkoutRow = {
  id?: number | string | null;
  name?: string | null;
  workout_type?: string | null;
  scheduled_date?: string | null;
  duration_minutes?: number | null;
  notes?: string | null;
  target_distance_m?: number | null;
  target_hr_zone?: number | null;
  is_completed?: boolean | null;
  is_skipped?: boolean | null;
  completed_workout_id?: number | string | null;
  builder_session_type_key?: string | null;
  builder_session_type_label?: string | null;
  session_snapshot?: Record<string, unknown> | null;
};

type PlannedWorkoutStepRow = {
  id?: number | string | null;
  planned_workout_id?: number | string | null;
  step_order?: number | null;
  step_type?: string | null;
  duration_type?: string | null;
  duration_value?: number | null;
  distance_unit?: string | null;
  target_type?: string | null;
  target_value?: number | null;
  repeat_count?: number | string | null;
  repeat_group?: number | string | null;
  description?: string | null;
  notes?: string | null;
};

type PlannedWorkoutComplianceRow = {
  id?: number | string | null;
  scheduled_date?: string | null;
  is_completed?: boolean | null;
  completed_workout_id?: number | string | null;
};

type UserPrivacySettingsRow = {
  activity_visibility?: string | null;
  arena_presence_visible?: boolean | null;
};


const metersPerMile = 1609.344;
const poundsPerKilogram = 2.2046226218;
const activityVisibilityValues = new Set<ActivityVisibility>([
  "private",
  "friends",
  "followers",
  "public",
]);

function safeText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function firstText(...values: unknown[]) {
  return values.map(safeText).find((value) => value.length > 0) ?? "";
}

function positiveNumber(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function normalizeActivityVisibility(value: unknown): ActivityVisibility {
  return typeof value === "string" && activityVisibilityValues.has(value as ActivityVisibility)
    ? (value as ActivityVisibility)
    : "private";
}

function objectValue(value: unknown, key: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function inferModality(...values: unknown[]): WorkoutModality {
  const haystack = values.map(safeText).join(" ").toLowerCase();

  if (/\b(run|running|treadmill)\b/.test(haystack)) return "run";
  if (/\b(bike|ride|cycling|cycle|spin)\b/.test(haystack)) return "bike";
  if (/\b(strength|strength_training|lift|lifting|weights?|barbell|dumbbell)\b/.test(haystack)) return "strength";
  if (/\b(mobility|stretch|yoga)\b/.test(haystack)) return "mobility";
  if (/\b(recovery|walk)\b/.test(haystack)) return "recovery";
  if (/\b(rest)\b/.test(haystack)) return "rest";

  return "unknown";
}

function createCalendarDayCta(date: string) {
  const params = new URLSearchParams({
    date,
    selected: date,
  });

  return {
    label: "View Calendar",
    href: `/calendar?${params.toString()}`,
    kind: "secondary" as const,
  };
}

function dateRelationFromToday(date: string | null, today: string) {
  if (!date) return "none" as const;

  const daysFromToday = diffDateStringsInDays(today, date);
  if (daysFromToday === 0) return "today" as const;
  if (daysFromToday === 1) return "tomorrow" as const;
  if (daysFromToday > 1 && daysFromToday <= 7) return "this_week" as const;
  return "later" as const;
}

function formatPlannerDateLabel(date: string | null, today: string) {
  if (!date) return null;

  const relation = dateRelationFromToday(date, today);
  if (relation === "today") return "Today";
  if (relation === "tomorrow") return "Tomorrow";

  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(parsed);
}

function isCompletedPlannedWorkout(row: PlannedWorkoutRow) {
  return row.is_completed === true || row.completed_workout_id != null;
}

function plannedWorkoutTitle(row: PlannedWorkoutRow) {
  const snapshot = row.session_snapshot;
  const display = objectValue(snapshot, "display");
  const snapshotTitle = firstText(objectValue(display, "name"), objectValue(snapshot, "name"));

  return firstText(row.name, snapshotTitle, row.builder_session_type_label, "Planned workout");
}

function inferPlannedWorkoutModality(row: PlannedWorkoutRow) {
  const title = plannedWorkoutTitle(row);

  return inferModality(
    row.workout_type,
    row.builder_session_type_key,
    row.builder_session_type_label,
    title,
    objectValue(row.session_snapshot, "workoutFormat"),
    objectValue(row.session_snapshot, "sessionIntent"),
  );
}

function emptyPlannerObjective(): PlannerObjective {
  return {
    id: null,
    title: "No session planned",
    modality: "unknown",
    scheduledDate: null,
    dateLabel: null,
    dateRelation: "none",
    status: "planned",
    durationMinutes: null,
    intensityLabel: null,
    summaryLabel: null,
    description: null,
    notes: null,
    source: "empty",
    cta: createPlanTodayCta(),
  };
}

function plannedWorkoutToObjective(
  row: PlannedWorkoutRow,
  steps: PlannedWorkoutStepRow[],
  today: string,
): PlannerObjective {
  const title = plannedWorkoutTitle(row);
  const modality = inferPlannedWorkoutModality(row);
  const targetDistanceMeters = positiveNumber(row.target_distance_m);
  const notes = safeText(row.notes);
  const distanceLabel =
    targetDistanceMeters != null
      ? `${(targetDistanceMeters / metersPerMile).toFixed(1)} mi target`
      : null;
  const intensityLabel =
    positiveNumber(row.target_hr_zone) != null
      ? `Zone ${row.target_hr_zone}`
      : firstText(row.builder_session_type_label) || null;
  const summaryLabel = buildPlannedWorkoutSummary(row, steps);
  const description = summaryLabel || distanceLabel;
  const scheduledDate = row.scheduled_date ?? null;
  const status = isCompletedPlannedWorkout(row) ? "completed" : "planned";
  const dateRelation = dateRelationFromToday(scheduledDate, today);
  const isFuture = status === "planned" && scheduledDate != null && scheduledDate > today;

  return {
    id: row.id ?? null,
    title,
    modality,
    scheduledDate,
    dateLabel: formatPlannerDateLabel(scheduledDate, today),
    dateRelation,
    status,
    durationMinutes: positiveNumber(row.duration_minutes),
    intensityLabel,
    summaryLabel,
    description,
    notes: notes || null,
    source: "planned_workouts",
    cta:
      status === "completed" && scheduledDate
        ? createCalendarDayCta(scheduledDate)
        : createPlannedWorkoutCta({
            plannedWorkoutId: row.id ?? null,
            effectiveDate: scheduledDate,
            modality,
          }),
    previewCta: isFuture
      ? createPlannedWorkoutCta({
          plannedWorkoutId: row.id ?? null,
          effectiveDate: scheduledDate,
          kind: "secondary",
          label: "Preview",
          modality,
        })
      : null,
    startEarlyCta:
      isArenaEnabled() && isFuture && (modality === "run" || modality === "bike") && row.id != null
        ? createPlannedWorkoutCta({
            plannedWorkoutId: row.id,
            effectiveDate: today,
            kind: "primary",
            label: "Start Early",
            modality,
          })
        : null,
  };
}

function buildPlannedWorkoutSummary(
  row: PlannedWorkoutRow,
  steps: PlannedWorkoutStepRow[],
): string | null {
  const repeatStep = steps.find((step) => normalizeStepType(step.step_type) === "repeat" && positiveNumber(step.repeat_count) != null);
  if (repeatStep?.repeat_group != null) {
    const repeatedActiveStep = steps.find((step) => (
      normalizeStepType(step.step_type) === "active" &&
      String(step.repeat_group) === String(repeatStep.repeat_group) &&
      formatStepDuration(step)
    ));
    const repeatCount = positiveNumber(repeatStep.repeat_count);
    if (repeatCount != null && repeatedActiveStep) {
      return `${repeatCount} x ${formatStepDuration(repeatedActiveStep)} intervals`;
    }
  }

  const activeSteps = steps.filter((step) => normalizeStepType(step.step_type) === "active");
  const intervalStep = activeSteps.find((step) => formatStepDuration(step));

  if (activeSteps.length >= 2 && intervalStep) {
    return `${activeSteps.length} x ${formatStepDuration(intervalStep)} intervals`;
  }

  if (activeSteps.length === 1 && intervalStep && steps.length > 1) {
    return `${formatStepDuration(intervalStep)} main set`;
  }

  const targetDistanceMeters = positiveNumber(row.target_distance_m);
  if (targetDistanceMeters != null) {
    return `${(targetDistanceMeters / metersPerMile).toFixed(1)} mi steady`;
  }

  const durationMinutes = positiveNumber(row.duration_minutes);
  if (durationMinutes != null) {
    return `${durationMinutes} min steady`;
  }

  return null;
}

function normalizeStepType(value: unknown) {
  const normalized = safeText(value).toLowerCase();
  if (normalized === "work") return "active";
  return normalized;
}

function formatStepDuration(step: PlannedWorkoutStepRow): string | null {
  const value = positiveNumber(step.duration_value);
  if (value == null) return null;

  if (step.duration_type === "time") {
    return formatDurationValue(value);
  }

  if (step.duration_type === "distance") {
    const unit = normalizeDistanceUnit(step.distance_unit) ?? readDistanceUnit(step.description);
    return unit ? `${formatDistanceValue(value)} ${unit}` : formatDistanceValue(value);
  }

  return null;
}

function formatDurationValue(seconds: number) {
  const roundedSeconds = Math.round(seconds);
  if (roundedSeconds % 60 === 0) {
    return `${roundedSeconds / 60} min`;
  }

  const minutes = Math.floor(roundedSeconds / 60);
  const remainder = String(roundedSeconds % 60).padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function formatDistanceValue(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, "");
}

function normalizeDistanceUnit(value: unknown) {
  const unit = safeText(value).toLowerCase();
  return unit === "mi" || unit === "km" || unit === "m" || unit === "yd" ? unit : null;
}

function readDistanceUnit(value: unknown) {
  const match = safeText(value).match(/\b(?:\d+(?:\.\d+)?)\s*(mi|km|m|yd)\b/i);
  return match ? normalizeDistanceUnit(match[1]) : null;
}

function resolveProfileFromUser(user: User): DashboardProfile {
  const metadata = user.user_metadata ?? {};
  return {
    displayName: firstText(
      metadata.full_name,
      metadata.name,
      metadata.display_name,
      user.email?.split("@")[0],
      "Saker athlete",
    ),
    timezone: null,
    unitSystem: "imperial",
  };
}

async function loadDashboardProfile(client:SupabaseLikeClient,user:User):Promise<DashboardProfile> {
  const fallback=resolveProfileFromUser(user);
  const [profileResult,settingsResult]=await Promise.allSettled([
    client.from('user_profiles').select('display_name,username,timezone,unit_system').eq('id',user.id).maybeSingle(),
    client.from('user_settings').select('unit_system,distance_unit,weight_unit').eq('user_id',user.id).maybeSingle(),
  ]);
  const profile=profileResult.status==='fulfilled'&&!profileResult.value.error?profileResult.value.data:null;
  const settings=settingsResult.status==='fulfilled'&&!settingsResult.value.error?settingsResult.value.data:null;
  const unitSystem=settings?.unit_system==='metric'||settings?.unit_system==='imperial'?settings.unit_system:profile?.unit_system==='metric'?'metric':fallback.unitSystem;
  return {displayName:firstText(profile?.display_name,profile?.username,fallback.displayName),timezone:normalizeTimeZone(profile?.timezone)??fallback.timezone,
    unitSystem,distanceUnit:settings?.distance_unit==='mi'||settings?.distance_unit==='km'?settings.distance_unit:unitSystem==='metric'?'km':'mi',
    weightUnit:settings?.weight_unit==='kg'||settings?.weight_unit==='lbs'?settings.weight_unit:unitSystem==='metric'?'kg':'lbs',
    hasError:[profileResult,settingsResult].some(result=>result.status==='rejected'||result.value.error)};
}

function defaultPrivacyState(): PrivacyState {
  return {
    activityVisibility: "private",
    arenaPresenceVisible: false,
    source: "default",
  };
}

async function loadPrivacyState(input: {
  client: SupabaseLikeClient;
  userId: string;
}): Promise<PrivacyState> {
  const response = await input.client
    .from("user_privacy_settings")
    .select("activity_visibility, arena_presence_visible")
    .eq("user_id", input.userId)
    .maybeSingle();

  if (response.error || !response.data) {
    return defaultPrivacyState();
  }

  const row = response.data as UserPrivacySettingsRow;
  return {
    activityVisibility: normalizeActivityVisibility(row.activity_visibility),
    arenaPresenceVisible: row.arena_presence_visible === true,
    source: "settings",
  };
}

async function loadPlannerObjectives(input: {
  client: SupabaseLikeClient;
  userId: string;
  today: string;
}): Promise<{ objectives: PlannerObjective[]; preview: PlannerPreview }> {
  const emptyPreview = buildPlannerPreview([], input.today);
  const activeProgramsResponse = await readAllRowsResponse(() => input.client
    .from("training_programs")
    .select("id")
    .eq("user_id", input.userId)
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .order("id",{ascending:true}));

  if (activeProgramsResponse.error) {
    throw activeProgramsResponse.error;
  }

  const activeProgramIds = ((activeProgramsResponse.data ?? []) as Array<{ id?: number | string | null }>)
    .map((row) => row.id)
    .filter((id): id is number | string => id != null);

  if (activeProgramIds.length === 0) {
    return {
      objectives: [emptyPlannerObjective()],
      preview: emptyPreview,
    };
  }

  const horizonEnd = addDaysToDateString(input.today, 7);
  const plannedWorkoutResponse = await readRowsForIdsResponse(activeProgramIds,(pageIds)=>input.client
    .from("planned_workouts")
    .select(
      "id, name, workout_type, scheduled_date, duration_minutes, notes, target_distance_m, target_hr_zone, is_completed, is_skipped, completed_workout_id, builder_session_type_key, builder_session_type_label, session_snapshot",
    )
    .eq("user_id", input.userId)
    .gte("scheduled_date", input.today)
    .lte("scheduled_date", horizonEnd)
    .eq("is_current", true)
    .in("program_id", pageIds)
    .order("scheduled_date", { ascending: true })
    .order("sort_order", { ascending: true })
    .order("id",{ascending:true}));

  if (plannedWorkoutResponse.error) {
    throw plannedWorkoutResponse.error;
  }

  const plannedWorkouts = ((plannedWorkoutResponse.data ?? []) as PlannedWorkoutRow[])
    .filter((row) => row.is_skipped !== true && row.scheduled_date != null);
  const preview = buildPlannerPreview(plannedWorkouts, input.today);
  const todayWorkouts = plannedWorkouts.filter((row) => row.scheduled_date === input.today);
  const incompleteTodayWorkouts = todayWorkouts.filter((row) => !isCompletedPlannedWorkout(row));
  const completedTodayWorkouts = todayWorkouts.filter(isCompletedPlannedWorkout);

  if (incompleteTodayWorkouts.length > 0) {
    const objectives = await rowsToPlannerObjectives({
      client: input.client,
      rows: [...incompleteTodayWorkouts, ...completedTodayWorkouts],
      today: input.today,
      userId: input.userId,
    });

    return {
      objectives: objectives.length > 0 ? objectives : [emptyPlannerObjective()],
      preview,
    };
  }

  if (todayWorkouts.length > 0 && completedTodayWorkouts.length === todayWorkouts.length) {
    return {
      objectives: [completedTodaySummaryObjective(todayWorkouts, input.today)],
      preview,
    };
  }

  const nextUpcomingWorkout = plannedWorkouts.find(
    (row) => row.scheduled_date != null && row.scheduled_date > input.today && !isCompletedPlannedWorkout(row),
  );

  if (!nextUpcomingWorkout) {
    return {
      objectives: [emptyPlannerObjective()],
      preview,
    };
  }

  const objectives = await rowsToPlannerObjectives({
    client: input.client,
    rows: [nextUpcomingWorkout],
    today: input.today,
    userId: input.userId,
  });

  return {
    objectives: objectives.length > 0 ? objectives : [emptyPlannerObjective()],
    preview,
  };
}

async function rowsToPlannerObjectives(input: {
  client: SupabaseLikeClient;
  rows: PlannedWorkoutRow[];
  today: string;
  userId: string;
}) {
  const ids=input.rows.flatMap(row=>row.id==null?[]:[row.id]);
  const response=await readRowsForIdsResponse(ids,(pageIds)=>input.client.from('planned_workout_steps')
    .select('id, planned_workout_id, step_order, step_type, duration_type, duration_value, distance_unit, target_type, target_value, repeat_count, repeat_group, description, notes')
    .eq('user_id',input.userId).in('planned_workout_id',pageIds).order('step_order',{ascending:true}).order('id',{ascending:true}));
  if(response.error)throw response.error;
  const byWorkout=new Map<string,PlannedWorkoutStepRow[]>();
  for(const step of (response.data??[]) as PlannedWorkoutStepRow[]){const id=String(step.planned_workout_id);byWorkout.set(id,[...(byWorkout.get(id)??[]),step]);}
  return input.rows.filter(row=>row.id!=null).map(row=>plannedWorkoutToObjective(row,byWorkout.get(String(row.id))??[],input.today));
}

function completedTodaySummaryObjective(
  rows: PlannedWorkoutRow[],
  today: string,
): PlannerObjective {
  const totalDuration = rows.reduce((total, row) => {
    const duration = positiveNumber(row.duration_minutes);
    return duration == null ? total : total + duration;
  }, 0);
  const singleWorkout = rows.length === 1 ? rows[0] : null;
  const modality = singleWorkout ? inferPlannedWorkoutModality(singleWorkout) : "unknown";
  const completedLabel = `${rows.length} / ${rows.length} done`;

  return {
    id: `completed:${today}`,
    title: singleWorkout
      ? `${plannedWorkoutTitle(singleWorkout)} complete`
      : "Today's sessions complete",
    modality,
    scheduledDate: today,
    dateLabel: "Today",
    dateRelation: "today",
    status: "completed",
    durationMinutes: totalDuration > 0 ? totalDuration : null,
    intensityLabel: null,
    summaryLabel: completedLabel,
    description: singleWorkout
      ? "Planned workout completed today."
      : `${rows.length} planned workouts completed today.`,
    notes: null,
    source: "planned_workouts",
    cta: createCalendarDayCta(today),
    previewCta: null,
    startEarlyCta: null,
  };
}

function buildPlannerPreview(
  rows: PlannedWorkoutRow[],
  today: string,
): PlannerPreview {
  const tomorrow = addDaysToDateString(today, 1);
  const horizonEnd = addDaysToDateString(today, 7);

  return {
    today: buildPlannerPreviewBucket({
      label: "Today",
      rows: rows.filter((row) => row.scheduled_date === today),
      href: `/calendar?date=${today}&selected=${today}`,
    }),
    tomorrow: buildPlannerPreviewBucket({
      label: "Tomorrow",
      rows: rows.filter((row) => row.scheduled_date === tomorrow),
      href: `/calendar?date=${tomorrow}&selected=${tomorrow}`,
    }),
    thisWeek: buildPlannerPreviewBucket({
      label: "This week",
      rows: rows.filter((row) => (
        row.scheduled_date != null &&
        row.scheduled_date >= today &&
        row.scheduled_date <= horizonEnd
      )),
      href: `/calendar?date=${today}`,
    }),
  };
}

function buildPlannerPreviewBucket(input: {
  label: PlannerPreview["today"]["label"];
  rows: PlannedWorkoutRow[];
  href: string;
}): PlannerPreview["today"] {
  if (input.rows.length === 0) {
    return {
      label: input.label,
      title: "No session",
      count: 0,
      status: "empty",
      href: input.href,
    };
  }

  const completedCount = input.rows.filter(isCompletedPlannedWorkout).length;
  const plannedCount = input.rows.length - completedCount;
  const allCompleted = completedCount === input.rows.length;

  let title = "";
  if (input.rows.length === 1) {
    title = plannedWorkoutTitle(input.rows[0]);
  } else if (allCompleted) {
    title = `${completedCount} complete`;
  } else if (completedCount > 0) {
    title = `${plannedCount} planned, ${completedCount} done`;
  } else {
    title = `${plannedCount} planned`;
  }

  return {
    label: input.label,
    title,
    count: input.rows.length,
    status: allCompleted ? "completed" : "planned",
    href: input.href,
  };
}

/** The dashboard's coarser sport list: a walk counts as recovery, and it has no swim. */
const DASHBOARD_MODALITY: Record<ActivitySport, WorkoutModality> = {
  run: "run",
  bike: "bike",
  strength: "strength",
  mobility: "mobility",
  recovery: "recovery",
  walk: "recovery",
  swim: "unknown",
  other: "unknown",
};

function toRecentActivity(activity: CompletedPlannerActivity): RecentActivity {
  return {
    id: activity.id,
    title: activity.title,
    modality: DASHBOARD_MODALITY[activitySport(activity)],
    completedAt: activity.completedAt,
    durationMinutes: activity.durationMinutes,
    distanceMeters: activity.distanceMeters,
    visibility: "private",
  };
}

/**
 * The last 30 days of completed activities, newest first, from the same loader
 * as Activities and Calendar. A second record of one session is left out, so a
 * session is listed and counted once.
 */
async function loadDashboardActivities(input: {
  client: SupabaseLikeClient;
  userId: string;
  today: string;
  timeZone: string;
}) {
  const result = await loadCompletedPlannerActivityResult({
    client: input.client,
    userId: input.userId,
    lookbackDate: addDaysToDateString(input.today, -30),
    timeZone: input.timeZone,
  });
  return {
    hasError: Object.values(result.sourceStatus).includes("error"),
    activities: result.activities
      .filter((activity) => !activity.duplicateOf && activity.date <= input.today)
      .sort((left, right) => right.completedAt.localeCompare(left.completedAt)),
  };
}

function applyActivityVisibility(
  activities: RecentActivity[],
  visibility: ActivityVisibility,
) {
  return activities.map((activity) => ({
    ...activity,
    visibility,
  }));
}

/** Weight lifted in working sets this week, in pounds, from the sets already loaded with each workout. */
function strengthTonnagePounds(activities: CompletedPlannerActivity[], weekStart: string) {
  const byDay: number[] = Array(7).fill(0);
  let total = 0;
  for (const activity of activities) {
    if (activity.source !== "logged_workout") continue;
    const pounds = (loggedVolumeKg(activity) ?? 0) * poundsPerKilogram;
    total += pounds;
    const day = diffDateStringsInDays(weekStart, activity.date);
    if (day >= 0 && day < 7) byDay[day] += pounds;
  }
  return { total, byDay };
}

async function loadWeeklyCompliance(input: {
  client: SupabaseLikeClient;
  userId: string;
  weekStart: string;
  today: string;
  completedPlannedWorkoutIds: Set<string>;
}) {
  const programs=await readAllRowsResponse(()=>input.client.from('training_programs').select('id').eq('user_id',input.userId).eq('is_active',true).order('id',{ascending:true}));
  if(programs.error)throw programs.error;
  const ids=(programs.data ?? []).map((row:any)=>row.id);
  if(ids.length===0)return null;
  const response = await readRowsForIdsResponse(ids,(programIds)=>input.client
    .from("planned_workouts")
    .select("id, scheduled_date, is_completed, completed_workout_id")
    .eq("user_id", input.userId)
    .eq("is_current", true)
    .in("program_id",programIds)
    .gte("scheduled_date", input.weekStart)
    .lte("scheduled_date", input.today)
    .order("id",{ascending:true}));

  if(response.error)throw response.error;

  const isDone = (row: PlannedWorkoutComplianceRow) =>
    row.is_completed === true ||
    row.completed_workout_id != null ||
    (row.id != null && input.completedPlannedWorkoutIds.has(String(row.id)));
  // Same rule as Performance: skipped sessions count as missed, and today's
  // sessions only count once they're done (the day isn't over yet).
  const rows = ((response.data ?? []) as PlannedWorkoutComplianceRow[]).filter(
    (row) => row.scheduled_date == null || row.scheduled_date < input.today || isDone(row),
  );
  if (rows.length === 0) {
    return null;
  }

  const completed = rows.filter(isDone).length;

  return Math.round((completed / rows.length) * 100);
}

async function buildProgressSnapshot(input: {
  client: SupabaseLikeClient;
  userId: string;
  /** This week's activities, one per session. */
  activities: CompletedPlannerActivity[];
  weekStart: string;
  today: string;
  unitSystem:"imperial"|"metric";distanceUnit?:'mi'|'km';weightUnit?:'lbs'|'kg';
}): Promise<ProgressSnapshot> {
  const sportMeters = (sport: ActivitySport) => input.activities
    .filter((activity) => activitySport(activity) === sport)
    .reduce((total, activity) => total + (activity.distanceMeters ?? 0), 0);
  const cyclingMeters = sportMeters("bike");
  const runningMeters = sportMeters("run");
  // Any completed activity linked to a planned workout marks it done, whichever source recorded it.
  const completedPlannedWorkoutIds = new Set(
    input.activities
      .map((activity) => activity.plannedWorkoutId)
      .filter((id): id is number | string => id != null)
      .map(String),
  );
  const strengthTonnageWeek = strengthTonnagePounds(input.activities, input.weekStart);
  const weeklyCompliancePercent = await loadWeeklyCompliance({
    client: input.client,
    userId: input.userId,
    weekStart: input.weekStart,
    today: input.today,
    completedPlannedWorkoutIds,
  });

  const hasAnyProgress =
    cyclingMeters > 0 ||
    runningMeters > 0 ||
    strengthTonnageWeek.total > 0 ||
    weeklyCompliancePercent != null;

  const daily=(sport:'bike'|'run')=>{const values:number[]=Array(7).fill(0);for(const activity of input.activities.filter(a=>activitySport(a)===sport)){const day=diffDateStringsInDays(input.weekStart,activity.date);if(day>=0 && day<7)values[day]+=(activity.distanceMeters??0)/metersPerMile;}return values;};
  let recentPrs:ProgressSnapshot['recentPrs']=[];
  // Stored "recent" records are only trusted when the derived snapshot is
  // enabled (see lib/performance/feature.ts); otherwise none are shown.
  if(isDerivedPerformanceSnapshotEnabled() && typeof input.client.rpc==='function'){
    const result=await input.client.rpc('get_my_performance_snapshot',{p_range:'90d'});
    const records=(result.data as any)?.records;
    if(Array.isArray(records))recentPrs=records.filter((r:any)=>r.scope==='recent' && typeof r.label==='string' && typeof r.display_value==='string')
      .slice(0,3).map((r:any,i:number)=>({id:String(r.record_key??i),label:r.label,value:r.display_value+(r.unit?' '+r.unit:''),achievedAt:r.achieved_at??null}));
  }
  return {
    unitSystem:input.unitSystem,distanceUnit:input.distanceUnit,weightUnit:input.weightUnit,cyclingDaily:daily('bike'),runningDaily:daily('run'),strengthDaily:strengthTonnageWeek.byDay,
    cyclingMilesWeek: cyclingMeters > 0 ? cyclingMeters / metersPerMile : null,
    runningMilesWeek: runningMeters > 0 ? runningMeters / metersPerMile : null,
    strengthTonnageWeek:
      strengthTonnageWeek.total > 0 ? Math.round(strengthTonnageWeek.total) : null,
    recentPrs,
    weeklyCompliancePercent,
    source: hasAnyProgress ? "live" : "empty",
  };
}

export async function loadAppHubDashboardData(input: {
  user: User;
  client?: SupabaseLikeClient;
  now?: Date;
}): Promise<AppHubDashboardData> {
  const client = input.client ?? (await createSupabaseServerClient());
  const profile = await loadDashboardProfile(client, input.user);
  const timeZone = profile.timezone ?? "UTC";
  const today = getCurrentDateString({ now: input.now, timeZone });
  const weekStart = addDaysToDateString(today, -getPlanWeekday(today));

  const [plannerResult, activityRowsResult, privacyResult] = await Promise.allSettled([
    loadPlannerObjectives({
      client,
      userId: input.user.id,
      today,
    }),
    loadDashboardActivities({
      client,
      userId: input.user.id,
      today,
      timeZone,
    }),
    loadPrivacyState({
      client,
      userId: input.user.id,
    }),
  ]);

  const privacy =
    privacyResult.status === "fulfilled" ? privacyResult.value : defaultPrivacyState();
  const activityRows =
    activityRowsResult.status === "fulfilled" ? activityRowsResult.value : null;
  const recentActivities = applyActivityVisibility(
    (activityRows?.activities ?? []).slice(0, 6).map(toRecentActivity),
    privacy.activityVisibility,
  );
  const weeklyActivities = (activityRows?.activities ?? []).filter((activity) => activity.date >= weekStart);
  const progressResult=await Promise.allSettled([activityRows ? buildProgressSnapshot({client,userId:input.user.id,activities:weeklyActivities,weekStart,today,unitSystem:profile.unitSystem,distanceUnit:profile.distanceUnit,weightUnit:profile.weightUnit}) : Promise.reject(new Error('Unavailable'))]);
  const progressSnapshot:ProgressSnapshot=progressResult[0].status==='fulfilled'?progressResult[0].value:{unitSystem:profile.unitSystem,distanceUnit:profile.distanceUnit,weightUnit:profile.weightUnit,cyclingMilesWeek:null,runningMilesWeek:null,strengthTonnageWeek:null,recentPrs:[],weeklyCompliancePercent:null,source:'empty'};
  // Friend presence needs a database function that production does not have
  // (list_app_hub_friend_presence was never applied), so none is requested.
  // Restore it with a reviewed backend function before Arena is switched on.
  const friendPresence: FriendPresence[] = [];

  const plannerObjectives =
    plannerResult.status === "fulfilled"
      ? plannerResult.value.objectives
      : [emptyPlannerObjective()];
  const plannerPreview =
    plannerResult.status === "fulfilled"
      ? plannerResult.value.preview
      : buildPlannerPreview([],today);

  return {
    timeZone,
    quickLaunchActions: createAppHubQuickLaunchActions(),
    // No fabricated suggestions: there is no real suggestion source yet.
    suggestedWorkouts: [],
    sourceStatus:{planner:plannerResult.status==='rejected'?'error':'loaded',activities:activityRowsResult.status==='rejected' || activityRows?.hasError?'error':'loaded',progress:progressResult[0].status==='rejected' || activityRows?.hasError || profile.hasError?'error':'loaded'},
    plannerObjective: plannerObjectives[0] ?? emptyPlannerObjective(),
    plannerObjectives,
    plannerPreview,
    progressSnapshot,
    recentActivities,
    friendPresence,
    privacy,
  };
}
