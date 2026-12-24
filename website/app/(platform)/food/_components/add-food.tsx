"use client";

import { useEffect, useId, useRef, useState } from "react";

import { formatNumber } from "@/app/(platform)/_components/analysis-ui";
import { deleteFoodAction, logFoodAction, searchFoodsAction, type FoodSearchResult } from "@/app/(platform)/food/actions";
import { ActionMessage, inputClass, primaryClass, quietClass, selectedClass, readNumber, useLogAction } from "@/app/(platform)/food/_components/controls";
import { MAX_QUANTITY, type FoodOption } from "@/lib/food/entry";

const optionKey = (option: FoodOption) => `${option.ref.kind}:${option.ref.id}`;

const nowIn = (timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());

const QUICK_FIELDS = [
  ["calories", "Calories"],
  ["protein_g", "Protein (g)"],
  ["carbs_g", "Carbs (g)"],
  ["fat_g", "Fat (g)"],
] as const;
const EMPTY_QUICK = { name: "", calories: "", protein_g: "", carbs_g: "", fat_g: "" };

export default function AddFood({ date, isToday, timeZone, recent }: { date: string; isToday: boolean; timeZone: string; recent: FoodOption[] }) {
  const [mode, setMode] = useState<"search" | "quick">("search");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<(FoodSearchResult & { query: string }) | null>(null);
  const [chosen, setChosen] = useState<FoodOption | null>(null);
  const [unitId, setUnitId] = useState("");
  const [amount, setAmount] = useState("");
  const [quick, setQuick] = useState(EMPTY_QUICK);
  // Empty means "now" today; another day starts at noon.
  const [time, setTime] = useState(isToday ? "" : "12:00");
  const latestQuery = useRef("");
  const unitField = useId();
  const log = useLogAction(() => {
    setChosen(null);
    setQuery("");
    setQuick(EMPTY_QUICK);
  });

  const wanted = query.trim();
  useEffect(() => {
    latestQuery.current = wanted;
    if (wanted.length < 2) return;
    const timer = setTimeout(async () => {
      let answer: FoodSearchResult;
      try {
        answer = await searchFoodsAction(wanted);
      } catch {
        answer = { ok: false, message: "Saker could not be reached. Check your connection and try again.", options: [], catalogMissing: false };
      }
      if (latestQuery.current === wanted) setFound({ ...answer, query: wanted });
    }, 300);
    return () => clearTimeout(timer);
  }, [wanted]);

  const searching = wanted.length >= 2;
  const results = found?.query === wanted ? found : null;
  const options = searching ? (results?.options ?? []) : recent;
  const unit = chosen?.units.find((candidate) => candidate.id === unitId);
  const quantity = readNumber(amount);
  const validQuantity = quantity > 0 && quantity <= MAX_QUANTITY;
  const clock = () => time || nowIn(timeZone);

  function choose(option: FoodOption) {
    setChosen(option);
    setUnitId(option.units[0]!.id);
    setAmount(String(Number(option.amount.toFixed(2))));
    log.clear();
  }

  const timeField = (
    <label className="block text-xs text-zinc-400">
      Time{isToday ? " (empty for now)" : ""}
      <input type="time" value={time} required={!isToday} onChange={(event) => setTime(event.target.value)} className={`mt-1 ${inputClass}`} />
    </label>
  );

  return (
    <div>
      <div role="group" aria-label="How to add food" className="mb-3 grid grid-cols-2 gap-2">
        {([["search", "Search"], ["quick", "Quick add"]] as const).map(([value, label]) => (
          <button
            key={value} type="button" aria-pressed={mode === value} onClick={() => { setMode(value); log.clear(); }}
            className={mode === value ? selectedClass : quietClass}
          >
            {label}
          </button>
        ))}
      </div>

      {mode === "quick" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const { name, ...fields } = quick;
            const numbers = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim() ? readNumber(value) : 0]));
            const at = clock();
            log.run(`quick:${JSON.stringify(quick)}:${time}`, (requestId, endFast) => logFoodAction({ requestId, date, time: at, endFast, food: { name, ...numbers } }));
          }}
        >
          <label className="block text-xs text-zinc-400">
            Name (optional)
            <input value={quick.name} maxLength={200} onChange={(event) => setQuick({ ...quick, name: event.target.value })} className={`mt-1 ${inputClass}`} />
          </label>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {QUICK_FIELDS.map(([key, label]) => (
              <label key={key} className="block text-xs text-zinc-400">
                {label}
                <input
                  inputMode="decimal" required={key === "calories"} value={quick[key]}
                  onChange={(event) => setQuick({ ...quick, [key]: event.target.value })} className={`mt-1 ${inputClass}`}
                />
              </label>
            ))}
          </div>
          <div className="mt-3">{timeField}</div>
          <button type="submit" disabled={log.pending} className={`mt-3 w-full ${primaryClass}`}>{log.pending ? "Logging…" : "Log it"}</button>
        </form>
      ) : chosen && unit ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const at = clock();
            log.run(`${optionKey(chosen)}:${unitId}:${amount}:${time}`, (requestId, endFast) =>
              logFoodAction({ requestId, date, time: at, endFast, food: { ref: chosen.ref, unit: unitId, quantity } }));
          }}
        >
          <p className="break-words text-sm font-semibold text-white">{chosen.name}</p>
          <p className="text-xs text-zinc-500">{chosen.detail}</p>
          <div className="mt-3 grid grid-cols-[6rem_1fr] gap-3">
            <label className="block text-xs text-zinc-400">
              Amount
              <input inputMode="decimal" required value={amount} onChange={(event) => setAmount(event.target.value)} className={`mt-1 ${inputClass}`} />
            </label>
            <label htmlFor={unitField} className="block min-w-0 text-xs text-zinc-400">
              Unit
              <select
                id={unitField} value={unitId} className={`mt-1 ${inputClass}`}
                onChange={(event) => {
                  // Going to or from grams changes what a sensible amount is.
                  if ((event.target.value === "g") !== (unitId === "g")) setAmount(event.target.value === "g" ? "100" : "1");
                  setUnitId(event.target.value);
                }}
              >
                {chosen.units.map((candidate) => <option key={candidate.id} value={candidate.id} className="bg-zinc-900">{candidate.label}</option>)}
              </select>
            </label>
          </div>
          <div className="mt-3">{timeField}</div>
          <p aria-live="polite" className="mt-3 text-sm text-zinc-300">
            {validQuantity
              ? `${formatNumber(unit.perUnit.calories * quantity)} kcal · ${formatNumber(unit.perUnit.protein_g * quantity)} g protein · ${formatNumber(unit.perUnit.carbs_g * quantity)} g carbs · ${formatNumber(unit.perUnit.fat_g * quantity)} g fat`
              : `Enter an amount above 0, up to ${formatNumber(MAX_QUANTITY)}.`}
          </p>
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={log.pending || !validQuantity} className={`flex-1 ${primaryClass}`}>{log.pending ? "Logging…" : "Log it"}</button>
            <button type="button" disabled={log.pending} className={quietClass} onClick={() => { setChosen(null); log.clear(); }}>Back</button>
          </div>
        </form>
      ) : (
        <div>
          <input
            type="search" aria-label="Search foods" placeholder="Search foods, like oatmeal" value={query} maxLength={100}
            onChange={(event) => setQuery(event.target.value)} className={inputClass}
          />
          <p role="status" className="mt-3 text-xs text-zinc-500">
            {!searching
              ? recent.length ? "Logged recently" : "Search for a food, or use Quick add."
              : !results
                ? "Searching…"
                : !results.ok
                  ? results.message
                  : results.options.length
                    ? `${results.options.length} ${results.options.length === 1 ? "food" : "foods"}`
                    : "No foods found. Try another word, or use Quick add."}
          </p>
          {results?.catalogMissing ? <p className="mt-1 text-xs text-amber-300">The food catalog could not be searched just now, so only your own foods are shown.</p> : null}
          <ul className="mt-2 max-h-96 divide-y divide-white/5 overflow-y-auto">
            {options.map((option) => (
              <li key={optionKey(option)}>
                <button type="button" onClick={() => choose(option)} className="w-full rounded-md px-2 py-2.5 text-left hover:bg-white/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300">
                  <span className="block break-words text-sm text-zinc-100">{option.name}</span>
                  <span className="block text-xs text-zinc-500">{option.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          {options.some((option) => option.ref.kind === "catalog") ? (
            <p className="mt-2 text-xs text-zinc-500">Food data: USDA FoodData Central (public domain).</p>
          ) : null}
        </div>
      )}
      <ActionMessage log={log} undo={(ids) => log.run(`undo:${ids[0]}`, () => deleteFoodAction(ids))} />
    </div>
  );
}
