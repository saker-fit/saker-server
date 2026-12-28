"use client";

import { useState } from "react";

import { BARS, MAX_TOTAL, PLATES, platesForTotal, type PlateLoad, type WeightUnit } from "@/lib/calculators/strength";
import { Answer, CalculatorLayout, Choice, Prompt, SelectField, TextField, tidy, toNumber } from "./fields";

const START: Record<WeightUnit, { target: string; bar: string }> = {
  lb: { target: "225", bar: "45" },
  kg: { target: "100", bar: "20" },
};

function describe(load: PlateLoad, unit: WeightUnit) {
  if (load.perSide.length === 0) return "Just the bar";
  return `${load.perSide.map(({ plate, count }) => (count === 1 ? `${plate}` : `${count} x ${plate}`)).join(" + ")} ${unit}`;
}

/** One end of the bar: heaviest plate against the collar, drawn to scale by weight. */
function BarEnd({ load, unit }: { load: PlateLoad; unit: WeightUnit }) {
  const plates = load.perSide.flatMap(({ plate, count }) => Array.from({ length: count }, () => plate));
  if (plates.length === 0) return null;
  const heaviest = PLATES[unit][0];
  const thickness = Math.min(26, 250 / plates.length);
  return (
    <svg viewBox="0 0 320 130" className="mt-6 w-full max-w-md" role="img" aria-label={`Each side: ${describe(load, unit)}`}>
      <rect x="0" y="61" width="318" height="8" rx="3" fill="#64748b" />
      <rect x="20" y="52" width="8" height="26" rx="2" fill="#94a3b8" />
      {plates.map((plate, index) => {
        const height = 44 + 76 * Math.sqrt(plate / heaviest);
        return (
          <g key={index}>
            <rect
              x={31 + index * thickness}
              y={65 - height / 2}
              width={Math.max(2, thickness - 2)}
              height={height}
              rx="3"
              fill="#3c83f6"
              fillOpacity={0.55 + 0.45 * (plate / heaviest)}
            />
            {thickness >= 20 ? (
              <text x={30 + index * thickness + thickness / 2} y="69" textAnchor="middle" fontSize="11" fontWeight="700" fill="#ffffff">
                {plate}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

export default function Plates() {
  const [unit, setUnit] = useState<WeightUnit>("lb");
  const [target, setTarget] = useState(START.lb.target);
  const [bar, setBar] = useState(START.lb.bar);
  const [missing, setMissing] = useState<number[]>([]);

  const changeUnit = (next: WeightUnit) => {
    setUnit(next);
    setTarget(START[next].target);
    setBar(START[next].bar);
    setMissing([]);
  };

  const targetValue = toNumber(target);
  const barValue = Number(bar);
  const result = platesForTotal(targetValue ?? NaN, barValue, PLATES[unit].filter((plate) => !missing.includes(plate)));
  const tooHeavy = targetValue !== null && targetValue > MAX_TOTAL[unit];
  const error = tooHeavy
    ? `Enter ${MAX_TOTAL[unit]} ${unit} or less.`
    : targetValue !== null && targetValue < barValue
      ? `That is lighter than the ${bar} ${unit} bar.`
      : null;
  const near = [result.lower, result.higher].filter((load): load is PlateLoad => load !== null);

  return (
    <CalculatorLayout
      inputs={
        <>
          <Choice label="Units" value={unit} onChange={changeUnit} options={[{ value: "lb", label: "Pounds" }, { value: "kg", label: "Kilograms" }]} />
          <TextField label="Total weight, bar included" value={target} onChange={setTarget} suffix={unit} error={error} />
          <SelectField label="Bar" value={bar} onChange={setBar} options={BARS[unit].map((item) => ({ value: String(item.weight), label: item.label }))} />
          <fieldset>
            <legend className="mb-1.5 text-sm font-medium text-slate-200">Plates your gym has</legend>
            <div className="flex flex-wrap gap-2">
              {PLATES[unit].map((plate) => (
                <label
                  key={plate}
                  className="flex min-h-10 cursor-pointer items-center rounded-md border border-border-dark px-3 text-sm font-medium text-slate-400 transition-colors has-[:checked]:border-primary has-[:checked]:bg-primary/15 has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-white/60"
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={!missing.includes(plate)}
                    onChange={() => setMissing((list) => (list.includes(plate) ? list.filter((item) => item !== plate) : [...list, plate]))}
                  />
                  {plate}
                </label>
              ))}
            </div>
          </fieldset>
        </>
      }
      result={
        error || targetValue === null ? (
          <Prompt>Enter the total weight you want on the bar.</Prompt>
        ) : result.exact ? (
          <>
            <Answer label="On each side" value={describe(result.exact, unit)} detail={`${tidy(result.exact.total, 2)} ${unit} in total with the ${bar} ${unit} bar.`} />
            <BarEnd load={result.exact} unit={unit} />
          </>
        ) : (
          <>
            <Prompt>These plates can&apos;t make exactly {tidy(targetValue, 2)} {unit}. The closest you can load:</Prompt>
            <ul className="mt-4 space-y-3">
              {near.map((load) => (
                <li key={load.total} className="rounded-xl border border-border-dark bg-background-dark/60 p-4">
                  <p className="text-2xl font-bold tabular-nums text-white">{tidy(load.total, 2)} {unit}</p>
                  <p className="mt-1 text-sm text-slate-300">Each side: {describe(load, unit)}</p>
                </li>
              ))}
            </ul>
          </>
        )
      }
    />
  );
}
