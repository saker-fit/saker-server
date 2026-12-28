import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { readAllRowsResponse, readRowsForIdsResponse } from "../data/pagination.ts";
import type { User } from "@supabase/supabase-js";

import { activitySport } from "@/lib/activities/activity-model";
import {
  type CompletedPlannerActivity,
  loadCompletedPlannerActivityResult,
} from "@/lib/activities/completedActivities";
import type {
  CalendarActivePlanSummary,
  CalendarActivityItem,
  CalendarDateRange,
  CalendarDay,
  CalendarModality,
  CalendarPhaseBlock,
  CalendarPlannedItem,
  CalendarRecoveryItem,
  CalendarView,
  CalendarWeightLog,
  SakerCalendarData,
} from "@/lib/app-calendar/types";
import {
  addDaysToDateString,
  diffDateStringsInDays,
  getCurrentDateString,
  getDateStringInTimeZone,
  getPlanWeekday,
  isValidPlanDateString,
  normalizeTimeZone,
} from "@/lib/plans/planDates";
import {
  formatWeightKgForUnit,
  resolveWeightUnitFromProfileUnitSystem,
  type WeightUnit,
} from "@/lib/plans/weightUnits";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseLikeClient = {
  from: (table: string) => any;
};

type CalendarProfile = {
  timezone: string | null;
  unitSystem: "imperial" | "metric";
  weightUnit: WeightUnit;
};

type TrainingProgramRow = {
  id?: number | string | null;
  name?: string | null;
  description?: string | null;
  start_date?: string | null;
  current_phase?: string | null;
  phase_schedule?: unknown;
};

type PlanSessionRow = {
  relative_day?: number | null;
  week_index?: number | null;
  phase?: string | null;
};

type PlannedWorkoutRow = {
  id?: number | string | null;
  name?: string | null;
  workout_type?: string | null;
  scheduled_date?: string | null;
  day_of_week?: number | null;
  sort_order?: number | null;
  duration_minutes?: number | null;
  notes?: string | null;
  target_distance_m?: number | null;
  target_hr_zone?: number | null;
  is_completed?: boolean | null;
  is_skipped?: boolean | null;
  completed_workout_id?: number | string | null;
  completed_health_activity_id?: number | string | null;
  builder_session_type_key?: string | null;
  builder_session_type_label?: string | null;
  session_snapshot?: Record<string, unknown> | null;
};

type PlannedWorkoutStepRow = {
  planned_workout_id?: number | string | null;
  step_order?: number | null;
  step_type?: string | null;
  duration_type?: string | null;
  duration_value?: number | string | null;
  distance_unit?: string | null;
  target_type?: string | null;
  target_value?: number | string | null;
  repeat_count?: number | string | null;
  repeat_group?: number | string | null;
  description?: string | null;
};

type RecoverySessionRow = {
  id?: number | string | null;
  scheduled_date?: string | null;
  day_of_week?: number | null;
  sort_order?: number | null;
  recovery_type?: string | null;
  duration_minutes?: number | null;
  notes?: string | null;
  is_completed?: boolean | null;
};

type WeightLogRow = {
  id?: number | string | null;
  weight_kg?: number | null;
  logged_at?: string | null;
  log_source?: string | null;
};

type PhaseScheduleEntry = {
  phase: string;
  weeks: number;
};

const metersPerMile = 1609.344;
const calendarViews = new Set<CalendarView>(["plan", "week", "month", "year"]);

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

function objectValue(value: unknown, key: string): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function parseDateParts(date: string) {
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  return { year, month, day };
}

function toDateString(parts: { year: number; month: number; day: number }) {
  return [
    String(parts.year).padStart(4, "0"),
    String(parts.month).padStart(2, "0"),
    String(parts.day).padStart(2, "0"),
  ].join("-");
}

function getMonthLastDate(date: string) {
  const { year, month } = parseDateParts(date);
  return toDateString({
    year,
    month,
    day: new Date(Date.UTC(year, month, 0)).getUTCDate(),
  });
}

function getYearBounds(date: string): CalendarDateRange {
  const { year } = parseDateParts(date);
  return {
    startDate: `${year}-01-01`,
    endDate: `${year}-12-31`,
  };
}

function getPostgresDayOfWeek(date: string) {
  const { year, month, day } = parseDateParts(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function dateRange(startDate: string, endDate: string) {
  const days = diffDateStringsInDays(startDate, endDate);
  if (days < 0) return [];

  return Array.from({ length: days + 1 }, (_, index) =>
    addDaysToDateString(startDate, index),
  );
}

function isDateInRange(date: string, range: CalendarDateRange) {
  return date >= range.startDate && date <= range.endDate;
}

function sourceStatus<T>(result: PromiseSettledResult<T>, value: T, isEmpty: (value: T) => boolean) {
  if (result.status === "rejected") return "error";
  return isEmpty(value) ? "empty" : "loaded";
}

export function normalizeCalendarView(value: unknown): CalendarView {
  return typeof value === "string" && calendarViews.has(value as CalendarView)
    ? (value as CalendarView)
    : "week";
}

export function normalizeCalendarDate(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  return isValidPlanDateString(value) ? value : fallback;
}

export function resolveCalendarWindow(input: {
  view: CalendarView;
  anchorDate: string;
  planStartDate?: string | null;
  planEndDate?: string | null;
}): CalendarDateRange {
  if (input.view === "week") {
    const startDate = addDaysToDateString(input.anchorDate, -getPlanWeekday(input.anchorDate));
    return { startDate, endDate: addDaysToDateString(startDate, 6) };
  }

  if (input.view === "month") {
    const { year, month } = parseDateParts(input.anchorDate);
    const monthStart = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
    const monthEnd = getMonthLastDate(monthStart);
    return {
      startDate: addDaysToDateString(monthStart, -getPlanWeekday(monthStart)),
      endDate: addDaysToDateString(monthEnd, 6 - getPlanWeekday(monthEnd)),
    };
  }

  if (input.view === "year") {
    return getYearBounds(input.anchorDate);
  }

  if (
    input.planStartDate &&
    input.planEndDate &&
    isValidPlanDateString(input.planStartDate) &&
    isValidPlanDateString(input.planEndDate) &&
    input.planEndDate >= input.planStartDate
  ) {
    return {
      startDate: input.planStartDate,
      endDate: input.planEndDate,
    };
  }

  const startDate = addDaysToDateString(input.anchorDate, -getPlanWeekday(input.anchorDate));
  return { startDate, endDate: addDaysToDateString(startDate, 6) };
}

export function buildCalendarDays(input: {
  range: CalendarDateRange;
  anchorDate: string;
  today: string;
  selectedDate: string;
}): CalendarDay[] {
  const anchorMonth = input.anchorDate.slice(0, 7);

  return dateRange(input.range.startDate, input.range.endDate).map((date) => ({
    date,
    dayOfMonth: parseDateParts(date).day,
    weekdayIndex: getPlanWeekday(date),
    isToday: date === input.today,
    isSelected: date === input.selectedDate,
    isOutsideAnchorMonth: date.slice(0, 7) !== anchorMonth,
  }));
}

function inferModality(...values: unknown[]): CalendarModality {
  const haystack = values.map(safeText).join(" ").toLowerCase();

  if (/\b(run|running|treadmill)\b/.test(haystack)) return "run";
  if (/\b(bike|ride|cycling|cycle|spin)\b/.test(haystack)) return "bike";
  if (/\b(swim|swimming)\b/.test(haystack)) return "swim";
  if (/\b(walk|walking|hike|hiking)\b/.test(haystack)) return "walk";
  if (/\b(strength|strength_training|lift|lifting|weights?|barbell|dumbbell)\b/.test(haystack)) return "strength";
  if (/\b(mobility|stretch|yoga)\b/.test(haystack)) return "mobility";
  if (/\b(recovery)\b/.test(haystack)) return "recovery";
  if (/\b(rest)\b/.test(haystack)) return "rest";

  return "unknown";
}

function plannedStatus(row: PlannedWorkoutRow): CalendarPlannedItem["status"] {
  if (row.is_skipped === true) return "skipped";
  if (
    row.is_completed === true ||
    row.completed_workout_id != null ||
    row.completed_health_activity_id != null
  ) {
    return "completed";
  }
  return "planned";
}

function recoveryStatus(row: RecoverySessionRow): CalendarRecoveryItem["status"] {
  return row.is_completed === true ? "completed" : "planned";
}

function normalizeStepType(value: unknown) {
  const normalized = safeText(value).toLowerCase();
  return normalized === "work" ? "active" : normalized;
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

function formatStepDuration(step: PlannedWorkoutStepRow): string | null {
  const value = positiveNumber(step.duration_value);
  if (value == null) return null;

  if (step.duration_type === "time") {
    return formatDurationValue(value);
  }

  if (step.duration_type === "distance") {
    const unit = safeText(step.distance_unit);
    return unit ? `${formatDistanceValue(value)} ${unit}` : formatDistanceValue(value);
  }

  return null;
}

function buildPlannedSummary(row: PlannedWorkoutRow, steps: PlannedWorkoutStepRow[]) {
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
    return `${(targetDistanceMeters / metersPerMile).toFixed(1)} mi target`;
  }

  const durationMinutes = positiveNumber(row.duration_minutes);
  return durationMinutes != null ? `${durationMinutes} min` : null;
}

function createPlannedCta(row: PlannedWorkoutRow, date: string, modality: CalendarModality) {
  if (isArenaEnabled() && (modality === "bike" || modality === "run") && row.id != null) {
    const params = new URLSearchParams({
      workoutId: String(row.id),
      date,
    });
    return {
      href: `/arena?${params.toString()}`,
      label: "Enter Arena",
    };
  }

  return {
    href: "/builder",
    label: "Open Builder",
  };
}

function materializePlannedWorkout(input: {
  row: PlannedWorkoutRow;
  date: string;
  steps: PlannedWorkoutStepRow[];
}): CalendarPlannedItem | null {
  const id = input.row.id;
  if (id == null) return null;

  const snapshot = input.row.session_snapshot;
  const display = objectValue(snapshot, "display");
  const title = firstText(
    input.row.name,
    objectValue(display, "name"),
    input.row.builder_session_type_label,
    "Planned workout",
  );
  const modality = inferModality(
    input.row.workout_type,
    input.row.builder_session_type_key,
    input.row.builder_session_type_label,
    title,
    objectValue(snapshot, "workoutFormat"),
    objectValue(snapshot, "sessionIntent"),
  );
  const cta = createPlannedCta(input.row, input.date, modality);

  return {
    id: `planned:${id}:${input.date}`,
    plannedWorkoutId: id,
    date: input.date,
    title,
    modality,
    status: plannedStatus(input.row),
    durationMinutes: positiveNumber(input.row.duration_minutes),
    summaryLabel: buildPlannedSummary(input.row, input.steps),
    intensityLabel:
      positiveNumber(input.row.target_hr_zone) != null
        ? `Zone ${input.row.target_hr_zone}`
        : firstText(input.row.builder_session_type_label) || null,
    notes: firstText(input.row.notes) || null,
    ctaHref: cta.href,
    ctaLabel: cta.label,
    sortOrder: input.row.sort_order ?? 0,
    // A weekly repeat (no fixed date) is changed in the Builder, never moved from here.
    movable: plannedStatus(input.row) === "planned" && isValidPlanDateString(input.row.scheduled_date),
  };
}

function materializeRecoverySession(input: {
  row: RecoverySessionRow;
  date: string;
}): CalendarRecoveryItem | null {
  const id = input.row.id;
  if (id == null) return null;

  const type = firstText(input.row.recovery_type, "Recovery");
  return {
    id: `recovery:${id}:${input.date}`,
    recoverySessionId: id,
    date: input.date,
    title: type,
    modality: "recovery",
    status: recoveryStatus(input.row),
    durationMinutes: positiveNumber(input.row.duration_minutes),
    notes: firstText(input.row.notes) || null,
    sortOrder: input.row.sort_order ?? 0,
  };
}

function materializeDatedRows<T extends { scheduled_date?: string | null; day_of_week?: number | null }>(
  rows: T[],
  range: CalendarDateRange,
) {
  const dates = dateRange(range.startDate, range.endDate);

  return rows.flatMap((row) => {
    if (row.scheduled_date && isValidPlanDateString(row.scheduled_date)) {
      return isDateInRange(row.scheduled_date, range) ? [{ row, date: row.scheduled_date }] : [];
    }

    if (typeof row.day_of_week === "number") {
      return dates
        .filter((date) => getPostgresDayOfWeek(date) === row.day_of_week)
        .map((date) => ({ row, date }));
    }

    return [];
  });
}

function normalizeActivity(activity: CompletedPlannerActivity): CalendarActivityItem {
  // The shared classifier, in the calendar's vocabulary.
  const sport = activitySport(activity);
  return {
    id: activity.id,
    source: activity.source,
    date: activity.date,
    completedAt: activity.completedAt,
    title: activity.title,
    modality: sport === "other" ? "unknown" : sport,
    durationMinutes: activity.durationMinutes,
    distanceMeters: activity.distanceMeters,
    caloriesKcal: activity.caloriesKcal,
    avgHrBpm: activity.avgHrBpm,
    maxHrBpm: activity.maxHrBpm,
    elevationGainMeters: activity.elevationGainMeters,
    plannedWorkoutId: activity.plannedWorkoutId,
    planSessionId: activity.planSessionId,
    linkedToPlan:
      activity.plannedWorkoutId != null ||
      activity.planSessionId != null,
  };
}

function pickPreferredWeightLog(logs: CalendarWeightLog[]) {
  const manualLogs = logs.filter((log) => log.source === "manual");
  const candidates = manualLogs.length > 0 ? manualLogs : logs;

  return [...candidates].sort((left, right) => right.loggedAt.localeCompare(left.loggedAt))[0] ?? null;
}

function dedupeMirroredWeightLogs(logs: CalendarWeightLog[]) {
  const byDisplayDay = new Map<string, CalendarWeightLog[]>();

  for (const log of logs) {
    const key = `${log.date}:${log.displayValue}:${log.displayUnit}`;
    byDisplayDay.set(key, [...(byDisplayDay.get(key) ?? []), log]);
  }

  return Array.from(byDisplayDay.values())
    .flatMap((group) => {
      const hasManual = group.some((log) => log.source === "manual");
      const hasHealthConnect = group.some((log) => log.source === "health_connect");

      if (!hasManual || !hasHealthConnect) {
        return group;
      }

      const preferred = pickPreferredWeightLog(group);
      return preferred ? [preferred] : [];
    })
    .sort((left, right) => left.loggedAt.localeCompare(right.loggedAt));
}

function parsePhaseSchedule(value: unknown): PhaseScheduleEntry[] {
  const raw = typeof value === "string" ? safeJsonParse(value) : value;
  if (!Array.isArray(raw)) return [];

  return raw
    .map((entry) => ({
      phase: firstText(objectValue(entry, "phase")),
      weeks: Math.round(positiveNumber(objectValue(entry, "weeks")) ?? 0),
    }))
    .filter((entry) => entry.phase && entry.weeks > 0);
}

function safeJsonParse(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function minDate(values: Array<string | null | undefined>) {
  return values.filter((value): value is string => !!value && isValidPlanDateString(value)).sort()[0] ?? null;
}

function maxDate(values: Array<string | null | undefined>) {
  const dates = values.filter((value): value is string => !!value && isValidPlanDateString(value)).sort();
  return dates[dates.length - 1] ?? null;
}

function buildPhaseBlocks(startDate: string | null, schedule: PhaseScheduleEntry[]): CalendarPhaseBlock[] {
  if (!startDate) return [];

  let cursor = startDate;
  return schedule.map((entry) => {
    const days = entry.weeks * 7;
    const block = {
      phase: entry.phase,
      startDate: cursor,
      endDate: addDaysToDateString(cursor, days - 1),
      weeks: entry.weeks,
    };
    cursor = addDaysToDateString(cursor, days);
    return block;
  });
}

function buildActivePlanSummary(input: {
  activeProgram: TrainingProgramRow | null;
  plannedRows: PlannedWorkoutRow[];
  recoveryRows: RecoverySessionRow[];
  planSessionRows: PlanSessionRow[];
  today: string;
}): CalendarActivePlanSummary {
  const program = input.activeProgram;
  if (!program || program.id == null) {
    return {
      id: null,
      title: "No active plan",
      description: null,
      startDate: null,
      endDate: null,
      currentPhase: null,
      totalWeeks: null,
      currentWeek: null,
      phaseBlocks: [],
      source: "empty",
    };
  }

  const scheduledStart = minDate([
    ...input.plannedRows.map((row) => row.scheduled_date),
    ...input.recoveryRows.map((row) => row.scheduled_date),
  ]);
  const startDate = isValidPlanDateString(program.start_date)
    ? program.start_date
    : scheduledStart;
  const schedule = parsePhaseSchedule(program.phase_schedule);
  const totalWeeks =
    schedule.reduce((total, entry) => total + entry.weeks, 0) ||
    Math.max(0, ...input.planSessionRows.map((row) => row.week_index ?? 0)) ||
    null;
  const scheduleEnd =
    startDate && totalWeeks ? addDaysToDateString(startDate, totalWeeks * 7 - 1) : null;
  const maxRelativeDay = Math.max(
    0,
    ...input.planSessionRows.map((row) => Math.round(positiveNumber(row.relative_day) ?? 0)),
  );
  const planSessionEnd =
    startDate && maxRelativeDay > 0 ? addDaysToDateString(startDate, maxRelativeDay - 1) : null;
  const scheduledEnd = maxDate([
    ...input.plannedRows.map((row) => row.scheduled_date),
    ...input.recoveryRows.map((row) => row.scheduled_date),
  ]);
  const endDate = scheduleEnd ?? scheduledEnd ?? planSessionEnd ?? startDate;
  const currentWeek =
    startDate && endDate && input.today >= startDate && input.today <= endDate
      ? Math.floor(diffDateStringsInDays(startDate, input.today) / 7) + 1
      : null;
  const phaseBlocks = buildPhaseBlocks(startDate, schedule);
  const currentPhaseFromBlocks =
    currentWeek != null
      ? phaseBlocks.find((block) => input.today >= block.startDate && input.today <= block.endDate)?.phase
      : null;

  return {
    id: program.id,
    title: firstText(program.name, "Active plan"),
    description: firstText(program.description) || null,
    startDate,
    endDate,
    currentPhase: currentPhaseFromBlocks ?? (firstText(program.current_phase) || null),
    totalWeeks,
    currentWeek,
    phaseBlocks,
    source: "active_plan",
  };
}

async function loadCalendarProfile(client: SupabaseLikeClient, user: User): Promise<CalendarProfile> {
  const metadata = user.user_metadata ?? {};
  const fallbackUnitSystem = "imperial" as const;
  const [profileResponse, settingsResponse] = await Promise.allSettled([
    client
      .from("user_profiles")
      .select("timezone, unit_system")
      .eq("id", user.id)
      .maybeSingle(),
    client
      .from("user_settings")
      .select("weight_unit, unit_system")
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);

  const profile =
    profileResponse.status === "fulfilled" && !profileResponse.value.error
      ? (profileResponse.value.data as { timezone?: string | null; unit_system?: string | null } | null)
      : null;
  const settings =
    settingsResponse.status === "fulfilled" && !settingsResponse.value.error
      ? (settingsResponse.value.data as { weight_unit?: string | null; unit_system?: string | null } | null)
      : null;
  const unitSystem =
    settings?.unit_system === "metric" || settings?.unit_system === "imperial"
      ? settings.unit_system
      : profile?.unit_system === "metric" ? "metric" : fallbackUnitSystem;
  const weightUnit =
    settings?.weight_unit === "kg" || settings?.weight_unit === "lbs"
      ? settings.weight_unit
      : resolveWeightUnitFromProfileUnitSystem(unitSystem);

  return {
    timezone:
      normalizeTimeZone(profile?.timezone) ??
      normalizeTimeZone(metadata.timezone) ??
      "UTC",
    unitSystem,
    weightUnit,
  };
}

async function loadActiveProgram(client: SupabaseLikeClient, userId: string) {
  const response = await client
    .from("training_programs")
    .select("id, name, description, start_date, current_phase, phase_schedule, updated_at")
    .eq("user_id", userId)
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (response.error) throw response.error;
  if (!response.data) return null;
  return response.data as TrainingProgramRow;
}

async function loadPlanRows(input: {
  client: SupabaseLikeClient;
  userId: string;
  activeProgram: TrainingProgramRow | null;
}) {
  const programId = input.activeProgram?.id;
  if (programId == null) {
    return {
      plannedRows: [] as PlannedWorkoutRow[],
      recoveryRows: [] as RecoverySessionRow[],
      planSessionRows: [] as PlanSessionRow[],
      stepRows: [] as PlannedWorkoutStepRow[],
      hasError: false,
    };
  }

  const [plannedResponse, recoveryResponse, planSessionResponse] = await Promise.allSettled([
    readAllRowsResponse(() => input.client
      .from("planned_workouts")
      .select(
        "id, name, workout_type, scheduled_date, day_of_week, sort_order, duration_minutes, notes, target_distance_m, target_hr_zone, is_completed, is_skipped, completed_workout_id, completed_health_activity_id, builder_session_type_key, builder_session_type_label, session_snapshot",
      )
      .eq("user_id", input.userId)
      .eq("program_id", programId)
      .eq("is_current", true)
      .order("scheduled_date", { ascending: true })
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })),
    readAllRowsResponse(() => input.client
      .from("planned_recovery_sessions")
      .select("id, scheduled_date, day_of_week, sort_order, recovery_type, duration_minutes, notes, is_completed")
      .eq("user_id", input.userId)
      .eq("program_id", programId)
      .order("scheduled_date", { ascending: true })
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })),
    readAllRowsResponse(() => input.client
      .from("plan_sessions")
      .select("relative_day, week_index, phase")
      .eq("plan_id", programId)
      .order("relative_day", { ascending: true })
      .order("id", { ascending: true })),
  ]);

  const plannedRows =
    plannedResponse.status === "fulfilled" && !plannedResponse.value.error
      ? ((plannedResponse.value.data ?? []) as PlannedWorkoutRow[])
      : [];
  let hasError = [plannedResponse, recoveryResponse, planSessionResponse]
    .some((result) => result.status === 'rejected' || result.value.error);
  const recoveryRows =
    recoveryResponse.status === "fulfilled" && !recoveryResponse.value.error
      ? ((recoveryResponse.value.data ?? []) as RecoverySessionRow[])
      : [];
  const planSessionRows =
    planSessionResponse.status === "fulfilled" && !planSessionResponse.value.error
      ? ((planSessionResponse.value.data ?? []) as PlanSessionRow[])
      : [];
  const plannedWorkoutIds = plannedRows
    .map((row) => row.id)
    .filter((id): id is number | string => id != null);
  let stepRows: PlannedWorkoutStepRow[] = [];

  if (plannedWorkoutIds.length > 0) {
    const stepResponse = await readRowsForIdsResponse(plannedWorkoutIds, (pageIds) => input.client
      .from("planned_workout_steps")
      .select(
        "planned_workout_id, step_order, step_type, duration_type, duration_value, distance_unit, target_type, target_value, repeat_count, repeat_group, description",
      )
      .eq("user_id", input.userId)
      .in("planned_workout_id", pageIds)
      .order("step_order", { ascending: true })
      .order("id", { ascending: true }));

    if (!stepResponse.error) {
      stepRows = (stepResponse.data ?? []) as PlannedWorkoutStepRow[];
    } else {
      hasError = true;
    }
  }

  return {
    plannedRows,
    recoveryRows,
    planSessionRows,
    stepRows,
    hasError,
  };
}

function rowsToCalendarItems(input: {
  plannedRows: PlannedWorkoutRow[];
  recoveryRows: RecoverySessionRow[];
  stepRows: PlannedWorkoutStepRow[];
  range: CalendarDateRange;
}) {
  const stepsByWorkoutId = new Map<string, PlannedWorkoutStepRow[]>();
  for (const step of input.stepRows) {
    if (step.planned_workout_id == null) continue;
    const key = String(step.planned_workout_id);
    stepsByWorkoutId.set(key, [...(stepsByWorkoutId.get(key) ?? []), step]);
  }

  const plannedItems = materializeDatedRows(input.plannedRows, input.range)
    .map(({ row, date }) =>
      materializePlannedWorkout({
        row,
        date,
        steps: row.id == null ? [] : stepsByWorkoutId.get(String(row.id)) ?? [],
      }),
    )
    .filter((item): item is CalendarPlannedItem => item != null)
    .sort((left, right) => left.date.localeCompare(right.date) || left.sortOrder - right.sortOrder);

  const recoveryItems = materializeDatedRows(input.recoveryRows, input.range)
    .map(({ row, date }) => materializeRecoverySession({ row, date }))
    .filter((item): item is CalendarRecoveryItem => item != null)
    .sort((left, right) => left.date.localeCompare(right.date) || left.sortOrder - right.sortOrder);

  return { plannedItems, recoveryItems };
}

async function loadActivityItems(input: {
  client: SupabaseLikeClient;
  userId: string;
  range: CalendarDateRange;
  timezone: string;
}) {
  const lookbackDate = addDaysToDateString(input.range.startDate, -1);
  const result = await loadCompletedPlannerActivityResult({
    client: input.client,
    userId: input.userId,
    lookbackDate,
    timeZone: input.timezone,
  });

  return { hasError: Object.values(result.sourceStatus).includes('error'), items: result.activities
    // A second record of one session is left out, so a day lists each session once.
    .filter((activity) => !activity.duplicateOf && isDateInRange(activity.date, input.range))
    .map(normalizeActivity)
    .sort((left, right) => left.completedAt.localeCompare(right.completedAt)) };
}

async function loadWeightLogs(input: {
  client: SupabaseLikeClient;
  userId: string;
  range: CalendarDateRange;
  timezone: string;
  weightUnit: WeightUnit;
}): Promise<CalendarWeightLog[]> {
  const queryStart = `${addDaysToDateString(input.range.startDate, -1)}T00:00:00.000Z`;
  const queryEnd = `${addDaysToDateString(input.range.endDate, 2)}T00:00:00.000Z`;
  const response = await readAllRowsResponse(() => input.client
    .from("weight_logs")
    .select("id, weight_kg, logged_at, log_source")
    .eq("user_id", input.userId)
    .gte("logged_at", queryStart)
    .lte("logged_at", queryEnd)
    .order("logged_at", { ascending: true })
    .order("id", { ascending: true }));

  if (response.error) {
    throw response.error;
  }

  const weightLogs = ((response.data ?? []) as WeightLogRow[])
    .map((row) => {
      if (row.id == null || !row.logged_at || !positiveNumber(row.weight_kg)) return null;
      const date = getDateStringInTimeZone(new Date(row.logged_at), input.timezone);
      const displayValue = formatWeightKgForUnit(row.weight_kg, input.weightUnit);

      return {
        id: `weight:${row.id}`,
        date,
        loggedAt: row.logged_at,
        weightKg: row.weight_kg,
        displayValue,
        displayUnit: input.weightUnit,
        displayLabel: `${displayValue} ${input.weightUnit}`,
        source: firstText(row.log_source, "manual"),
      };
    })
    .filter((item): item is CalendarWeightLog => item != null && isDateInRange(item.date, input.range))
    .sort((left, right) => left.loggedAt.localeCompare(right.loggedAt));

  return dedupeMirroredWeightLogs(weightLogs);
}

export async function loadSakerCalendarData(input: {
  user: User;
  view?: CalendarView;
  anchorDate?: string;
  selectedDate?: string;
  client?: SupabaseLikeClient;
  now?: Date;
}): Promise<SakerCalendarData> {
  const client = input.client ?? (await createSupabaseServerClient());
  const profile = await loadCalendarProfile(client, input.user);
  const today = getCurrentDateString({
    now: input.now,
    timeZone: profile.timezone,
  });
  const view = input.view ?? "week";
  const anchorDate = normalizeCalendarDate(input.anchorDate, today);
  const activeProgramResult = await Promise.allSettled([
    loadActiveProgram(client, input.user.id),
  ]);
  const activeProgram =
    activeProgramResult[0].status === "fulfilled" ? activeProgramResult[0].value : null;
  const planRowsResult = await Promise.allSettled([
    loadPlanRows({
      client,
      userId: input.user.id,
      activeProgram,
    }),
  ]);
  const planRows =
    planRowsResult[0].status === "fulfilled"
      ? planRowsResult[0].value
      : {
          plannedRows: [],
          recoveryRows: [],
          planSessionRows: [],
          stepRows: [],
          hasError: true,
        };
  const activePlan = buildActivePlanSummary({
    activeProgram,
    plannedRows: planRows.plannedRows,
    recoveryRows: planRows.recoveryRows,
    planSessionRows: planRows.planSessionRows,
    today,
  });
  const visibleRange = resolveCalendarWindow({
    view,
    anchorDate,
    planStartDate: activePlan.startDate,
    planEndDate: activePlan.endDate,
  });
  const selectedDate = normalizeCalendarDate(input.selectedDate, anchorDate);
  const selectedDateInRange = isDateInRange(selectedDate, visibleRange)
    ? selectedDate
    : visibleRange.startDate;
  const calendarDays = buildCalendarDays({
    range: visibleRange,
    anchorDate,
    today,
    selectedDate: selectedDateInRange,
  });
  const { plannedItems, recoveryItems } = rowsToCalendarItems({
    plannedRows: planRows.plannedRows,
    recoveryRows: planRows.recoveryRows,
    stepRows: planRows.stepRows,
    range: visibleRange,
  });
  const [activityResult, weightResult] = await Promise.allSettled([
    loadActivityItems({
      client,
      userId: input.user.id,
      range: visibleRange,
      timezone: profile.timezone ?? "UTC",
    }),
    loadWeightLogs({
      client,
      userId: input.user.id,
      range: visibleRange,
      timezone: profile.timezone ?? "UTC",
      weightUnit: profile.weightUnit,
    }),
  ]);
  const activityItems =
    activityResult.status === "fulfilled" ? activityResult.value.items : [];
  const weightLogs = weightResult.status === "fulfilled" ? weightResult.value : [];

  return {
    view,
    anchorDate,
    selectedDate: selectedDateInRange,
    today,
    timezone: profile.timezone ?? "UTC",
    weightUnit: profile.weightUnit,
    visibleRange,
    activePlan,
    calendarDays,
    plannedItems,
    recoveryItems,
    activityItems,
    weightLogs,
    sourceStatus: {
      activePlan: activeProgram ? "loaded" : activeProgramResult[0].status === "rejected" ? "error" : "empty",
      plannedItems:
        planRowsResult[0].status === "rejected" || planRows.hasError
          ? "error"
          : plannedItems.length + recoveryItems.length === 0
            ? "empty"
            : "loaded",
      completedActivities: activityResult.status === 'rejected' || activityResult.value.hasError
        ? 'error' : activityItems.length ? 'loaded' : 'empty',
      weightLogs: sourceStatus(weightResult, weightLogs, (items) => items.length === 0),
    },
  };
}
