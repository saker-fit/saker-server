import {
  addDaysToDateString,
  diffDateStringsInDays,
} from "@/lib/plans/planDates";
import type { CalendarDayBucket } from "@/app/(platform)/calendar/_components/types";
import type {
  CalendarDay,
  CalendarItemStatus,
  CalendarPlannedItem,
  CalendarRecoveryItem,
  CalendarView,
} from "@/lib/app-calendar/types";

export const weekdayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export type CalendarDisplayState = CalendarItemStatus | "missed";

function parseDateParts(date: string) {
  const [year, month, day] = date.split("-").map((part) => Number.parseInt(part, 10));
  return { year, month, day };
}

export function formatShortDate(date: string) {
  const { year, month, day } = parseDateParts(date);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function formatMonthTitle(date: string) {
  const { year, month } = parseDateParts(date);
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

export function formatDistanceMeters(distanceMeters: number | null) {
  if (distanceMeters == null || distanceMeters <= 0) return null;
  const miles = distanceMeters / 1609.344;
  return `${miles.toFixed(miles >= 10 ? 0 : 1)} mi`;
}

export function shiftAnchorDate(view: CalendarView, date: string, direction: -1 | 1) {
  const { year, month, day } = parseDateParts(date);

  if (view === "month") {
    const shifted = new Date(Date.UTC(year, month - 1 + direction, Math.min(day, 28)));
    return [
      shifted.getUTCFullYear(),
      String(shifted.getUTCMonth() + 1).padStart(2, "0"),
      String(shifted.getUTCDate()).padStart(2, "0"),
    ].join("-");
  }

  if (view === "year") {
    return `${String(year + direction).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  return addDaysToDateString(date, direction * 7);
}

export function buildCalendarHref(input: {
  view: CalendarView;
  date: string;
  selected?: string;
}) {
  const params = new URLSearchParams({
    view: input.view,
    date: input.date,
  });

  if (input.selected) {
    params.set("selected", input.selected);
  }

  return `/calendar?${params.toString()}`;
}

export function daysBetweenInclusive(startDate: string, endDate: string) {
  return diffDateStringsInDays(startDate, endDate) + 1;
}

export function getCalendarDisplayState(
  item: Pick<CalendarPlannedItem | CalendarRecoveryItem, "date" | "status">,
  today: string,
): CalendarDisplayState {
  if (item.status === "completed" || item.status === "skipped") {
    return item.status;
  }

  return item.date < today ? "missed" : "planned";
}

export function formatCalendarDisplayState(state: CalendarDisplayState) {
  if (state === "completed") return "Completed";
  if (state === "skipped") return "Skipped";
  if (state === "missed") return "Missed";
  return "Planned";
}

/** What a screen reader says for a day button: the date, then everything the cell shows as text or icons. */
export function formatCalendarDayLabel(day: Pick<CalendarDay, "date" | "isToday">, bucket: CalendarDayBucket, today: string) {
  const weight = bucket.weightLogs[bucket.weightLogs.length - 1];
  const parts = [
    ...[...bucket.plannedItems, ...bucket.recoveryItems].map(
      (item) => `${item.title}, ${formatCalendarDisplayState(getCalendarDisplayState(item, today)).toLowerCase()}`,
    ),
    ...bucket.activityItems.map((activity) => `${activity.title}, done${activity.linkedToPlan ? " as planned" : ""}`),
    ...(weight ? [`Weight ${weight.displayLabel}`] : []),
  ];
  return `Select ${day.date}${day.isToday ? ", today" : ""}: ${parts.join("; ") || "Rest day"}`;
}
