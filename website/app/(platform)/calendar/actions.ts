"use server";

import { revalidatePath } from "next/cache";

import {
  PLANNED_SESSION_STATE_COLUMNS,
  completeRefusal,
  moveRefusal,
  parsePlanDate,
  parsePlannedWorkoutId,
  swapRefusal,
  type PlannedSessionState,
} from "@/lib/app-calendar/calendar-actions-model";
import { getSessionUser } from "@/lib/auth/session";
import { getDateStringInTimeZone, normalizeTimeZone } from "@/lib/plans/planDates";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { bigintId } from "@/lib/supabase/typed";

export type CalendarActionResult = {
  ok: boolean;
  message: string;
  /** The day the session is on afterwards, so the page can follow it. */
  date: string | null;
};

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const refused = (message: string): CalendarActionResult => ({ ok: false, message, date: null });
const FAILED = "The change could not be saved. Refresh the calendar and try again.";

function field(formData: FormData, key: string): string | null {
  const values = formData.getAll(key);
  return values.length === 1 && typeof values[0] === "string" ? values[0] : null;
}

/** Sessions on the same surfaces as an activity link: anything showing the plan. */
function revalidatePlanSurfaces() {
  revalidatePath("/calendar");
  revalidatePath("/dashboard");
  revalidatePath("/builder");
  revalidatePath("/performance");
}

/**
 * Signed in, under the write limit, and the athlete's "today" in their own
 * time zone. Returns a refusal message instead when any of that fails.
 */
async function begin(): Promise<{ client: Client; userId: string; today: string } | string> {
  const user = await getSessionUser();
  if (!user) return "Sign in again to change your plan.";
  const limit = await checkRateLimit(RATE_LIMITS.calendarWrite, user.id);
  if (!limit.allowed) return `Too many changes in a short time. Wait ${limit.retryAfterSeconds} seconds and try again.`;
  const client = await createSupabaseServerClient();
  const profile = await client.from("user_profiles").select("timezone").eq("id", user.id).maybeSingle();
  if (profile.error) {
    reportDiagnostic("calendar.action_profile", "failed", profile.error);
    return FAILED;
  }
  const timezone = normalizeTimeZone(profile.data?.timezone) ?? "UTC";
  return { client, userId: user.id, today: getDateStringInTimeZone(new Date(), timezone) };
}

/** The sessions' current state, read now, so the rules never rely on what the page showed. */
async function readSessions(client: Client, userId: string, ids: string[]): Promise<Map<string, PlannedSessionState> | null> {
  const response = await client
    .from("planned_workouts")
    .select(PLANNED_SESSION_STATE_COLUMNS)
    .eq("user_id", userId)
    .in("id", ids.map(bigintId));
  if (response.error) {
    reportDiagnostic("calendar.action_read", "failed", response.error);
    return null;
  }
  return new Map((response.data ?? []).map((row) => [String(row.id), row as PlannedSessionState]));
}

export async function moveCalendarSessionAction(_: CalendarActionResult, formData: FormData): Promise<CalendarActionResult> {
  const id = parsePlannedWorkoutId(field(formData, "planned_workout_id"));
  if (!id) return refused("That session could not be found. Refresh the calendar.");
  const targetDate = parsePlanDate(field(formData, "target_date"));

  const started = await begin();
  if (typeof started === "string") return refused(started);
  const sessions = await readSessions(started.client, started.userId, [id]);
  if (!sessions) return refused(FAILED);
  const why = moveRefusal(sessions.get(id), targetDate, started.today);
  if (why) return refused(why);

  const { error } = await started.client.rpc("move_planned_workouts_to_date", {
    p_workout_ids: [bigintId(id)],
    p_target_date: targetDate!,
  });
  if (error) {
    // The database's own guard (55000) refuses a session that changed after it was read here.
    if (error.code === "55000") return refused("That session can no longer be moved: it was completed, skipped or changed. Refresh the calendar.");
    reportDiagnostic("calendar.move", "failed", error);
    return refused(FAILED);
  }
  revalidatePlanSurfaces();
  return { ok: true, message: `Moved to ${targetDate}.`, date: targetDate };
}

export async function swapCalendarSessionsAction(_: CalendarActionResult, formData: FormData): Promise<CalendarActionResult> {
  const id = parsePlannedWorkoutId(field(formData, "planned_workout_id"));
  const otherId = parsePlannedWorkoutId(field(formData, "other_planned_workout_id"));
  if (!id) return refused("That session could not be found. Refresh the calendar.");
  if (!otherId) return refused("Choose a session to swap with.");

  const started = await begin();
  if (typeof started === "string") return refused(started);
  const sessions = await readSessions(started.client, started.userId, [id, otherId]);
  if (!sessions) return refused(FAILED);
  const a = sessions.get(id);
  const b = sessions.get(otherId);
  const why = swapRefusal(a, b);
  if (why) return refused(why);

  // A one-time swap: each session takes the other's date and nothing else changes.
  const { error } = await started.client.rpc("swap_planned_workouts", {
    a_id: bigintId(id),
    b_id: bigintId(otherId),
    permanent: false,
    a_date: a!.scheduled_date!,
    b_date: b!.scheduled_date!,
  });
  if (error) {
    reportDiagnostic("calendar.swap", "failed", error);
    return refused(FAILED);
  }
  revalidatePlanSurfaces();
  return { ok: true, message: `Swapped: this session is now on ${b!.scheduled_date}.`, date: b!.scheduled_date };
}

export async function markCalendarSessionDoneAction(_: CalendarActionResult, formData: FormData): Promise<CalendarActionResult> {
  const id = parsePlannedWorkoutId(field(formData, "planned_workout_id"));
  if (!id) return refused("That session could not be found. Refresh the calendar.");

  const started = await begin();
  if (typeof started === "string") return refused(started);
  const sessions = await readSessions(started.client, started.userId, [id]);
  if (!sessions) return refused(FAILED);
  const row = sessions.get(id);
  const why = completeRefusal(row, started.today);
  if (why) return refused(why);

  // Done without an activity; an activity can still be linked to it later from Activities.
  const { error } = await started.client.rpc("complete_planned_workout", { p_planned_workout_id: bigintId(id) });
  if (error) {
    reportDiagnostic("calendar.complete", "failed", error);
    return refused(FAILED);
  }
  revalidatePlanSurfaces();
  return { ok: true, message: "Marked as done.", date: row!.scheduled_date };
}
