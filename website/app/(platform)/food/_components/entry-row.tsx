"use client";

import { useState } from "react";

import { formatNumber } from "@/app/(platform)/_components/analysis-ui";
import { deleteFoodAction, updateFoodAmountAction } from "@/app/(platform)/food/actions";
import { ActionMessage, inputClass, primaryClass, quietClass, readNumber, useLogAction } from "@/app/(platform)/food/_components/controls";
import type { DiaryEntry } from "@/lib/food/food-data";

export default function EntryRow({ entry }: { entry: DiaryEntry }) {
  const [editing, setEditing] = useState(false);
  const [quantity, setQuantity] = useState(String(Number(entry.quantity.toFixed(2))));
  const log = useLogAction();
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium text-zinc-100">{entry.name}</p>
          <p className="mt-0.5 break-words text-xs leading-5 text-zinc-500">
            {[entry.time, entry.brand, entry.amount].filter(Boolean).join(" · ")}
          </p>
          <p className="text-xs leading-5 text-zinc-400">
            {formatNumber(entry.protein_g)} g protein · {formatNumber(entry.carbs_g)} g carbs · {formatNumber(entry.fat_g)} g fat
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-sm font-semibold text-white">{formatNumber(entry.calories)} kcal</p>
          {entry.readOnly ? (
            <p className="text-xs text-zinc-500">From your phone&apos;s health data</p>
          ) : (
            <button
              type="button" aria-expanded={editing} aria-label={`Change ${entry.name}`} onClick={() => setEditing(!editing)}
              className="min-h-8 text-sm text-blue-300 underline-offset-4 hover:underline"
            >
              {editing ? "Close" : "Change"}
            </button>
          )}
        </div>
      </div>
      {editing ? (
        <form
          className="mt-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            log.run(`amount:${quantity}`, () => updateFoodAmountAction({ id: entry.id, quantity: readNumber(quantity) }));
          }}
        >
          <label className="w-28 text-xs text-zinc-400">
            Amount
            <input inputMode="decimal" value={quantity} onChange={(event) => setQuantity(event.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <button type="submit" disabled={log.pending} className={primaryClass}>Save</button>
          <button type="button" disabled={log.pending} className={quietClass} onClick={() => log.run("delete", () => deleteFoodAction([entry.id]))}>
            Remove
          </button>
        </form>
      ) : null}
      {log.result && !log.result.ok ? <ActionMessage log={log} /> : null}
    </li>
  );
}
