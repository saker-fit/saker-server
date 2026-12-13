"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";

import {
  markCalendarSessionDoneAction,
  moveCalendarSessionAction,
  swapCalendarSessionsAction,
  type CalendarActionResult,
} from "@/app/(platform)/calendar/actions";
import { formatShortDate } from "@/app/(platform)/calendar/_components/calendar-ui";
import type { CalendarPlannedItem } from "@/lib/app-calendar/types";

const idle: CalendarActionResult = { ok: false, message: "", date: null };

const buttonClass =
  "inline-flex min-h-10 items-center rounded-md border border-white/10 px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
const inputClass =
  "min-h-10 rounded-md border border-white/10 bg-black/30 px-2 text-sm text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300";

/** A refusal stays next to the form; a success is reported by the page, because the session may leave this day. */
function ActionMessage({ state }: { state: CalendarActionResult }) {
  if (!state.message || state.ok) return null;
  return (
    <p role={state.ok ? "status" : "alert"} className={["text-sm", state.ok ? "text-emerald-200" : "text-amber-200"].join(" ")}>
      {state.message}
    </p>
  );
}

/**
 * Move, swap and mark-done for one open planned session. This is also the
 * keyboard path for what drag-and-drop does on the calendar grid.
 */
export default function PlannedSessionActions({
  item,
  swapCandidates,
  today,
  onChanged,
}: {
  item: CalendarPlannedItem;
  /** Other open sessions in view, on other days. */
  swapCandidates: CalendarPlannedItem[];
  today: string;
  /** Called once per successful change, with where the session is now. */
  onChanged: (result: CalendarActionResult) => void;
}) {
  const baseId = useId();
  const [moveState, moveAction, moving] = useActionState(moveCalendarSessionAction, idle);
  const [swapState, swapAction, swapping] = useActionState(swapCalendarSessionsAction, idle);
  const [doneState, doneAction, finishing] = useActionState(markCalendarSessionDoneAction, idle);
  const [confirmDone, setConfirmDone] = useState(false);
  const busy = moving || swapping || finishing;

  // Each result object is new per submission; report each success once.
  const reported = useRef(new Set<CalendarActionResult>());
  useEffect(() => {
    for (const state of [moveState, swapState, doneState]) {
      if (state.ok && !reported.current.has(state)) {
        reported.current.add(state);
        onChanged(state);
      }
    }
  }, [moveState, swapState, doneState, onChanged]);

  const canMarkDone = item.date <= today;

  return (
    <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
      <form action={moveAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="planned_workout_id" value={String(item.plannedWorkoutId)} />
        <label htmlFor={`${baseId}-move`} className="flex flex-col gap-1 text-sm text-zinc-400">
          Move to
          <input
            id={`${baseId}-move`}
            type="date"
            name="target_date"
            required
            defaultValue={item.date}
            className={inputClass}
          />
        </label>
        <button type="submit" className={buttonClass} disabled={busy}>
          {moving ? "Moving…" : "Move"}
        </button>
      </form>
      <ActionMessage state={moveState} />

      {swapCandidates.length > 0 ? (
        <form action={swapAction} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="planned_workout_id" value={String(item.plannedWorkoutId)} />
          <label htmlFor={`${baseId}-swap`} className="flex min-w-0 flex-col gap-1 text-sm text-zinc-400">
            Swap days with
            <select id={`${baseId}-swap`} name="other_planned_workout_id" required defaultValue="" className={inputClass}>
              <option value="" disabled>
                Choose a session
              </option>
              {swapCandidates.map((other) => (
                <option key={other.id} value={String(other.plannedWorkoutId)}>
                  {formatShortDate(other.date)} · {other.title}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className={buttonClass} disabled={busy}>
            {swapping ? "Swapping…" : "Swap"}
          </button>
        </form>
      ) : null}
      <ActionMessage state={swapState} />

      {canMarkDone ? (
        <form action={doneAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="planned_workout_id" value={String(item.plannedWorkoutId)} />
          {confirmDone ? (
            <>
              <span className="text-sm text-zinc-300">Mark done without an activity? This cannot be undone here.</span>
              <button type="submit" className={buttonClass} disabled={busy}>
                {finishing ? "Saving…" : "Yes, mark done"}
              </button>
              <button type="button" className={buttonClass} onClick={() => setConfirmDone(false)} disabled={busy}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className={buttonClass} onClick={() => setConfirmDone(true)} disabled={busy}>
              Mark done
            </button>
          )}
        </form>
      ) : null}
      <ActionMessage state={doneState} />
    </div>
  );
}
