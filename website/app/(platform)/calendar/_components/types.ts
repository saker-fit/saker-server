import type {
  CalendarActivityItem,
  CalendarPlannedItem,
  CalendarRecoveryItem,
  CalendarWeightLog,
} from "@/lib/app-calendar/types";

export type CalendarDayBucket = {
  plannedItems: CalendarPlannedItem[];
  recoveryItems: CalendarRecoveryItem[];
  activityItems: CalendarActivityItem[];
  weightLogs: CalendarWeightLog[];
};

export type CalendarDayBuckets = Record<string, CalendarDayBucket>;

export function createEmptyDayBucket(): CalendarDayBucket {
  return {
    plannedItems: [],
    recoveryItems: [],
    activityItems: [],
    weightLogs: [],
  };
}
