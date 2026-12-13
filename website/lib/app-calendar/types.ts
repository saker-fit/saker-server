import type { WeightUnit } from "@/lib/plans/weightUnits";

export type CalendarView = "plan" | "week" | "month" | "year";

export type CalendarModality =
  | "run"
  | "bike"
  | "walk"
  | "strength"
  | "mobility"
  | "recovery"
  | "rest"
  | "swim"
  | "unknown";

export type CalendarItemStatus = "planned" | "completed" | "skipped";

export type CalendarDateRange = {
  startDate: string;
  endDate: string;
};

export type CalendarDay = {
  date: string;
  dayOfMonth: number;
  weekdayIndex: number;
  isToday: boolean;
  isSelected: boolean;
  isOutsideAnchorMonth: boolean;
};

export type CalendarPhaseBlock = {
  phase: string;
  startDate: string;
  endDate: string;
  weeks: number;
};

export type CalendarActivePlanSummary = {
  id: number | string | null;
  title: string;
  description: string | null;
  startDate: string | null;
  endDate: string | null;
  currentPhase: string | null;
  totalWeeks: number | null;
  currentWeek: number | null;
  phaseBlocks: CalendarPhaseBlock[];
  source: "active_plan" | "empty" | "error";
};

export type CalendarPlannedItem = {
  id: string;
  plannedWorkoutId: number | string;
  date: string;
  title: string;
  modality: CalendarModality;
  status: CalendarItemStatus;
  durationMinutes: number | null;
  summaryLabel: string | null;
  intensityLabel: string | null;
  notes: string | null;
  ctaHref: string;
  ctaLabel: string;
  sortOrder: number;
  /** An open session on a fixed date: it can be moved, swapped or marked done from the Calendar. */
  movable: boolean;
};

export type CalendarRecoveryItem = {
  id: string;
  recoverySessionId: number | string;
  date: string;
  title: string;
  modality: "recovery";
  status: CalendarItemStatus;
  durationMinutes: number | null;
  notes: string | null;
  sortOrder: number;
};

export type CalendarActivityItem = {
  id: string;
  source: "saker_workout" | "health_activity" | "logged_workout";
  date: string;
  completedAt: string;
  title: string;
  modality: CalendarModality;
  durationMinutes: number | null;
  distanceMeters: number | null;
  caloriesKcal: number | null;
  avgHrBpm: number | null;
  maxHrBpm: number | null;
  elevationGainMeters: number | null;
  plannedWorkoutId: number | string | null;
  planSessionId: number | string | null;
  linkedToPlan: boolean;
};

export type CalendarWeightLog = {
  id: string;
  date: string;
  loggedAt: string;
  weightKg: number;
  displayValue: string;
  displayUnit: WeightUnit;
  displayLabel: string;
  source: string;
};

export type SakerCalendarData = {
  view: CalendarView;
  anchorDate: string;
  selectedDate: string;
  today: string;
  timezone: string;
  weightUnit: WeightUnit;
  visibleRange: CalendarDateRange;
  activePlan: CalendarActivePlanSummary;
  calendarDays: CalendarDay[];
  plannedItems: CalendarPlannedItem[];
  recoveryItems: CalendarRecoveryItem[];
  activityItems: CalendarActivityItem[];
  weightLogs: CalendarWeightLog[];
  sourceStatus: {
    activePlan: "loaded" | "empty" | "error";
    plannedItems: "loaded" | "empty" | "error";
    completedActivities: "loaded" | "empty" | "error";
    weightLogs: "loaded" | "empty" | "error";
  };
};
