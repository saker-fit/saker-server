"use client";

import { useState } from "react";

import {
  RACE_DISTANCES,
  formatTime,
  paceFor,
  parseTime,
  predictTime,
  raceDistance,
  type DistanceUnit,
  type RaceDistanceId,
} from "@/lib/calculators/running";
import { Answer, CalculatorLayout, Choice, Prompt, ResultTable, SelectField, TextField } from "./fields";

const OPTIONS = RACE_DISTANCES.map((item) => ({ value: item.id, label: item.label }));

export default function RaceTime() {
  const [unit, setUnit] = useState<DistanceUnit>("mi");
  const [from, setFrom] = useState<RaceDistanceId>("5k");
  const [time, setTime] = useState("25:00");
  const [to, setTo] = useState<RaceDistanceId>("half");

  const seconds = parseTime(time);
  const source = raceDistance(from)!;
  const target = raceDistance(to)!;
  const predicted = seconds === null ? null : predictTime(source.meters, seconds, target.meters);
  const farApart = target.meters / source.meters > 5;

  return (
    <CalculatorLayout
      inputs={
        <>
          <SelectField label="Race you ran" value={from} onChange={setFrom} options={OPTIONS} />
          <TextField label="Your time" value={time} onChange={setTime} inputMode="text" hint="Like 25:00 or 1:45:00" error={time.trim() && seconds === null ? "Write it like 25:30 or 1:45:00." : null} />
          <SelectField label="Race you want to run" value={to} onChange={setTo} options={OPTIONS} />
          <Choice label="Show pace per" value={unit} onChange={setUnit} options={[{ value: "mi", label: "Mile" }, { value: "km", label: "Kilometer" }]} />
        </>
      }
      result={
        seconds !== null && predicted !== null ? (
          <>
            <Answer
              label={`Predicted ${target.label === "1 mile" ? "mile" : target.label.replace(/^[HM]/, (letter) => letter.toLowerCase())} time`}
              value={formatTime(predicted)}
              detail={
                farApart
                  ? "That is a big jump in distance. Expect to be slower than this unless you have done the long runs."
                  : `An average of ${formatTime(paceFor(target.meters, predicted, unit)!)} /${unit}.`
              }
            />
            <ResultTable
              caption="The same fitness at every distance"
              head={["Race", "Time", `Pace per ${unit}`]}
              rows={RACE_DISTANCES.map((item) => {
                const result = predictTime(source.meters, seconds, item.meters)!;
                return [item.label, formatTime(result), formatTime(paceFor(item.meters, result, unit)!)];
              })}
            />
          </>
        ) : (
          <Prompt>Enter a time from a recent race or an all-out run.</Prompt>
        )
      }
    />
  );
}
