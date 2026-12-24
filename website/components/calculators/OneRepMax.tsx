"use client";

import { useState } from "react";

import {
  MAX_REPS,
  brzyckiOneRepMax,
  epleyOneRepMax,
  roundToStep,
  weightForReps,
  type WeightUnit,
} from "@/lib/calculators/strength";
import { Answer, CalculatorLayout, Choice, Prompt, ResultTable, TextField, tidy, toNumber } from "./fields";

const REP_ROWS = [1, 2, 3, 4, 5, 6, 8, 10, 12];
const LOAD_STEP: Record<WeightUnit, number> = { lb: 5, kg: 2.5 };

export default function OneRepMax() {
  const [unit, setUnit] = useState<WeightUnit>("lb");
  const [weight, setWeight] = useState("185");
  const [reps, setReps] = useState("5");

  const weightValue = toNumber(weight);
  const repsValue = toNumber(reps);
  const epley = weightValue !== null && repsValue !== null ? epleyOneRepMax(weightValue, repsValue) : null;
  const brzycki = weightValue !== null && repsValue !== null ? brzyckiOneRepMax(weightValue, repsValue) : null;
  const repsError =
    reps.trim() && (repsValue === null || !Number.isInteger(repsValue) || repsValue < 1 || repsValue > MAX_REPS)
      ? `Use a whole number from 1 to ${MAX_REPS}. Longer sets are poor guides to a max.`
      : null;

  return (
    <CalculatorLayout
      inputs={
        <>
          <Choice label="Units" value={unit} onChange={setUnit} options={[{ value: "lb", label: "Pounds" }, { value: "kg", label: "Kilograms" }]} />
          <TextField label="Weight you lifted" value={weight} onChange={setWeight} suffix={unit} />
          <TextField label="Reps you did" value={reps} onChange={setReps} inputMode="numeric" error={repsError} />
        </>
      }
      result={
        epley !== null && brzycki !== null ? (
          <>
            <Answer
              label="Estimated one-rep max"
              value={`${Math.round(epley)} ${unit}`}
              detail={
                repsValue === 1
                  ? "A single is already your max for the day."
                  : `The Brzycki formula gives ${Math.round(brzycki)} ${unit}. The two drift apart as reps go up, so a set of 3 to 6 gives the best estimate.`
              }
            />
            <ResultTable
              caption="About what you could lift for each number of reps"
              head={["Reps", "Weight", "Share of max"]}
              rows={REP_ROWS.map((count) => {
                const load = weightForReps(epley, count);
                return [String(count), `${tidy(roundToStep(load, LOAD_STEP[unit]))} ${unit}`, `${Math.round((load / epley) * 100)}%`];
              })}
            />
          </>
        ) : (
          <Prompt>Enter a weight and the reps you did with it.</Prompt>
        )
      }
    />
  );
}
