"use client";

import { useState, useTransition } from "react";

import { deleteWeightAction, logWeightAction, type WeightActionResult } from "@/app/(platform)/body/weight-actions";
import type { BodyPageData } from "@/lib/body/body-data";
import type { WeightUnit } from "@/lib/body/model";

const inputClass =
  "mt-1 min-h-10 w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 text-sm text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 [color-scheme:dark]";

export default function WeightLog({ unit, today, recent }: { unit: WeightUnit; today: string; recent: BodyPageData["recentWeights"] }) {
  const [value, setValue] = useState("");
  const [date, setDate] = useState(today);
  const [result, setResult] = useState<WeightActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  function run(action: () => Promise<WeightActionResult>, onSaved?: () => void) {
    setResult(null);
    startTransition(async () => {
      try {
        const answer = await action();
        setResult(answer);
        if (answer.ok) onSaved?.();
      } catch {
        setResult({ ok: false, message: "Saker could not be reached. Check your connection and the list below before trying again." });
      }
    });
  }

  return (
    <div id="log-weight" className="mt-5 grid scroll-mt-24 gap-6 border-t border-white/10 pt-5 md:grid-cols-2">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          run(() => logWeightAction({ value: Number(value.trim().replace(",", ".")), unit, date }), () => setValue(""));
        }}
      >
        <h3 className="text-sm font-semibold text-white">Log your weight</h3>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <label className="block text-xs text-zinc-400">
            Weight ({unit})
            <input inputMode="decimal" required value={value} onChange={(event) => setValue(event.target.value)} className={inputClass} />
          </label>
          <label className="block text-xs text-zinc-400">
            Day
            <input type="date" required max={today} value={date} onChange={(event) => setDate(event.target.value)} className={inputClass} />
          </label>
        </div>
        <button
          type="submit" disabled={pending}
          className="mt-3 inline-flex min-h-10 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save weigh-in"}
        </button>
        {result ? <p role={result.ok ? "status" : "alert"} className={`mt-3 text-sm ${result.ok ? "text-zinc-300" : "text-amber-300"}`}>{result.message}</p> : null}
      </form>
      <div>
        <h3 className="text-sm font-semibold text-white">Latest weigh-ins</h3>
        {recent === null ? (
          <p className="mt-3 text-sm text-zinc-400">These could not be loaded just now.</p>
        ) : recent.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-400">None yet.</p>
        ) : (
          <ul className="mt-2 divide-y divide-white/5">
            {recent.map((entry) => (
              <li key={entry.id} className="flex min-h-10 items-center justify-between gap-3 text-sm">
                <span className="text-zinc-100">
                  {entry.value} {unit} <span className="ml-2 text-xs text-zinc-500">{entry.when}</span>
                </span>
                {entry.removable ? (
                  <button
                    type="button" disabled={pending} aria-label={`Remove ${entry.value} ${unit} from ${entry.when}`}
                    onClick={() => run(() => deleteWeightAction(entry.id))}
                    className="min-h-8 text-blue-300 underline-offset-4 hover:underline disabled:opacity-60"
                  >
                    Remove
                  </button>
                ) : (
                  <span className="text-xs text-zinc-500">From your phone&apos;s health data</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
