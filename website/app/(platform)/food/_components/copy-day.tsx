"use client";

import { useState } from "react";

import { copyFoodDayAction, deleteFoodAction } from "@/app/(platform)/food/actions";
import { ActionMessage, inputClass, quietClass, useLogAction } from "@/app/(platform)/food/_components/controls";

export default function CopyDay({ date, today, yesterday }: { date: string; today: string; yesterday: string }) {
  const [from, setFrom] = useState(yesterday);
  const log = useLogAction();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        log.run(`copy:${from}`, (requestId, endFast) => copyFoodDayAction({ requestId, from, to: date, endFast }));
      }}
    >
      <label className="block text-sm text-zinc-300">
        Copy everything from
        <input type="date" required max={today} value={from} onChange={(event) => setFrom(event.target.value)} className={`mt-1 ${inputClass}`} />
      </label>
      <button type="submit" disabled={log.pending || !from || from === date} className={`mt-3 w-full ${quietClass}`}>
        {log.pending ? "Working…" : "Copy to this day"}
      </button>
      <ActionMessage log={log} undo={(ids) => log.run(`undo:${ids[0]}`, () => deleteFoodAction(ids))} />
    </form>
  );
}
