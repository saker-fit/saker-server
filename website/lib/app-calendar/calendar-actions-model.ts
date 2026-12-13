/**
 * Pure rules for changing planned sessions from the Calendar: which sessions
 * can be moved, swapped or marked done, and what to say when one cannot.
 * The page uses them to decide what to offer; the server actions apply them
 * again to rows read fresh from the database before calling anything.
 *
 * The database functions themselves check only that the caller owns the rows
 * (`move_planned_workouts_to_date` moves a completed or superseded session as
 * readily as an open one), so these rules are the guard.
 */

import { addDaysToDateString, isValidPlanDateString } from "../plans/planDates.ts";

/** How far from today a session may be moved, either way. */
export const MOVE_WINDOW_DAYS = 730;

/** The columns the rules read; nothing else about the session is needed. */
export interface PlannedSessionState {
  id: number | string;
  scheduled_date: string | null;
  is_current: boolean | null;
  is_completed: boolean | null;
  is_skipped: boolean | null;
  completed_workout_id: number | string | null;
  completed_health_activity_id: number | string | null;
}

export const PLANNED_SESSION_STATE_COLUMNS =
  "id, scheduled_date, is_current, is_completed, is_skipped, completed_workout_id, completed_health_activity_id";

export function parsePlannedWorkoutId(raw: unknown): string | null {
  return typeof raw === "string" && /^[1-9]\d{0,18}$/.test(raw) ? raw : null;
}

export function parsePlanDate(raw: unknown): string | null {
  return isValidPlanDateString(raw) ? raw : null;
}

function isDone(row: PlannedSessionState) {
  return row.is_completed === true || row.completed_workout_id != null || row.completed_health_activity_id != null;
}

/**
 * Why this session cannot be changed from the Calendar, or null when it can.
 * Only an open (not done, not skipped), current session on a fixed date can.
 */
export function openSessionRefusal(row: PlannedSessionState | null | undefined): string | null {
  if (!row) return "That session is no longer in your plan. Refresh the calendar.";
  if (row.is_current !== true) return "That session was replaced by a newer version of your plan. Refresh the calendar.";
  if (isDone(row)) return "That session is already done.";
  if (row.is_skipped === true) return "That session was skipped. Change it in the Builder.";
  if (!isValidPlanDateString(row.scheduled_date)) return "That session repeats every week. Change it in the Builder.";
  return null;
}

export function moveRefusal(row: PlannedSessionState | null | undefined, targetDate: string | null, today: string): string | null {
  const open = openSessionRefusal(row);
  if (open) return open;
  if (!targetDate) return "Choose a date.";
  if (targetDate === row!.scheduled_date) return "The session is already on that day.";
  if (targetDate < addDaysToDateString(today, -MOVE_WINDOW_DAYS) || targetDate > addDaysToDateString(today, MOVE_WINDOW_DAYS)) {
    return "Choose a date within two years of today.";
  }
  return null;
}

export function swapRefusal(
  a: PlannedSessionState | null | undefined,
  b: PlannedSessionState | null | undefined,
): string | null {
  const first = openSessionRefusal(a);
  if (first) return first;
  const second = openSessionRefusal(b);
  if (second) return second.replace("That session", "The other session");
  if (String(a!.id) === String(b!.id)) return "Choose a different session to swap with.";
  if (a!.scheduled_date === b!.scheduled_date) return "Both sessions are on the same day; there is nothing to swap.";
  return null;
}

export function completeRefusal(row: PlannedSessionState | null | undefined, today: string): string | null {
  const open = openSessionRefusal(row);
  if (open) return open;
  if (row!.scheduled_date! > today) return "A session can be marked done on its day or later.";
  return null;
}
