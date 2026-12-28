"use client";

import { useRef, useState, useTransition } from "react";

import type { FoodActionResult } from "@/app/(platform)/food/actions";

export const inputClass =
  "min-h-10 w-full rounded-lg border border-white/10 bg-white/[0.04] px-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 [color-scheme:dark]";
export const primaryClass =
  "inline-flex min-h-10 items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60";
export const quietClass =
  "inline-flex min-h-10 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-60";
export const selectedClass =
  "inline-flex min-h-10 items-center justify-center rounded-lg border border-blue-400/40 bg-blue-500/20 px-4 text-sm font-semibold text-white";

/** "1.5" or "1,5" as a number; NaN for anything else. */
export const readNumber = (value: string) => (value.trim() ? Number(value.trim().replace(",", ".")) : Number.NaN);

/**
 * Runs a logging action. One request id lasts until the action succeeds, so
 * pressing the button again after a lost answer never logs twice. When the
 * person is fasting, `ask` holds the question and `confirm` repeats the action
 * with their yes.
 */
export function useLogAction(onDone?: () => void) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<FoodActionResult | null>(null);
  const request = useRef<{ key: string; id: string } | null>(null);
  const last = useRef<((requestId: string, endFast: boolean) => Promise<FoodActionResult>) | null>(null);

  function run(key: string, action: (requestId: string, endFast: boolean) => Promise<FoodActionResult>, endFast = false) {
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    const { id } = request.current;
    last.current = action;
    setResult(null);
    startTransition(async () => {
      let answer: FoodActionResult;
      try {
        answer = await action(id, endFast);
      } catch {
        answer = { ok: false, message: "Saker could not be reached. Check your connection and try again." };
      }
      setResult(answer);
      if (answer.ok) {
        request.current = null;
        onDone?.();
      }
    });
  }

  return {
    pending,
    result,
    run,
    confirm: () => request.current && last.current && run(request.current.key, last.current, true),
    clear: () => setResult(null),
    show: setResult,
  };
}

export function ActionMessage({ log, undo }: { log: ReturnType<typeof useLogAction>; undo?: (ids: number[]) => void }) {
  const { result, pending } = log;
  if (!result) return null;
  return (
    <div role={result.ok ? "status" : "alert"} className="mt-3 rounded-lg border border-white/10 bg-white/[0.04] p-3 text-sm text-zinc-200">
      <p>{result.message}</p>
      {result.endsFast ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={primaryClass} disabled={pending} onClick={() => log.confirm()}>End my fast and log it</button>
          <button type="button" className={quietClass} disabled={pending} onClick={log.clear}>Keep fasting</button>
        </div>
      ) : null}
      {result.ok && result.created?.length && undo ? (
        <button type="button" className="mt-1 min-h-8 text-sm font-semibold text-blue-300 underline-offset-4 hover:underline" disabled={pending} onClick={() => undo(result.created!)}>
          Undo
        </button>
      ) : null}
    </div>
  );
}
