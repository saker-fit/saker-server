"use client";

import { useState } from "react";

import {
  RACE_DISTANCES,
  distanceFor,
  evenSplits,
  formatTime,
  metersPer,
  paceFor,
  parseTime,
  timeFor,
  type DistanceUnit,
} from "@/lib/calculators/running";
import { Answer, CalculatorLayout, Choice, Prompt, ResultTable, SelectField, TextField, tidy, toNumber } from "./fields";

type Wanted = "pace" | "time" | "distance";
const TIME_ERROR = "Write it like 25:30 or 1:45:00.";
const MAX_SPLITS = 50;

export default function RunningPace() {
  const [wanted, setWanted] = useState<Wanted>("pace");
  const [unit, setUnit] = useState<DistanceUnit>("mi");
  const [preset, setPreset] = useState<string>("5k");
  const [distance, setDistance] = useState("5");
  const [time, setTime] = useState("25:00");
  const [pace, setPace] = useState("8:00");

  const typed = toNumber(distance);
  const presetMeters = RACE_DISTANCES.find((item) => item.id === preset)?.meters ?? null;
  const meters = presetMeters ?? (typed !== null && typed > 0 && typed <= 500 ? typed * metersPer(unit) : null);
  const seconds = parseTime(time);
  const paceSeconds = parseTime(pace);

  const pacePerUnit = wanted === "pace" ? (meters && seconds ? paceFor(meters, seconds, unit) : null) : paceSeconds;
  const finish = wanted === "time" ? (meters && paceSeconds ? timeFor(meters, paceSeconds, unit) : null) : seconds;
  const covered = wanted === "distance" ? (seconds && paceSeconds ? distanceFor(seconds, paceSeconds, unit) : null) : meters;
  const ready = pacePerUnit !== null && finish !== null && covered !== null;
  const other: DistanceUnit = unit === "mi" ? "km" : "mi";
  const splits = ready ? evenSplits(covered, finish, unit) : [];

  return (
    <CalculatorLayout
      inputs={
        <>
          <Choice
            label="Work out my"
            value={wanted}
            onChange={setWanted}
            options={[{ value: "pace", label: "Pace" }, { value: "time", label: "Time" }, { value: "distance", label: "Distance" }]}
          />
          <Choice label="Units" value={unit} onChange={setUnit} options={[{ value: "mi", label: "Miles" }, { value: "km", label: "Kilometers" }]} />
          {wanted !== "distance" ? (
            <>
              <SelectField
                label="Distance"
                value={preset}
                onChange={setPreset}
                options={[...RACE_DISTANCES.map((item) => ({ value: item.id as string, label: item.label })), { value: "other", label: "Another distance" }]}
              />
              {preset === "other" ? <TextField label="How far" value={distance} onChange={setDistance} suffix={unit} /> : null}
            </>
          ) : null}
          {wanted !== "time" ? (
            <TextField label="Time" value={time} onChange={setTime} inputMode="text" hint="Minutes and seconds, or hours too: 1:45:00" error={time.trim() && seconds === null ? TIME_ERROR : null} />
          ) : null}
          {wanted !== "pace" ? (
            <TextField label={`Pace per ${unit === "mi" ? "mile" : "kilometer"}`} value={pace} onChange={setPace} inputMode="text" suffix={`/${unit}`} error={pace.trim() && paceSeconds === null ? TIME_ERROR : null} />
          ) : null}
        </>
      }
      result={
        ready ? (
          <>
            {wanted === "pace" ? (
              <Answer label="Your pace" value={`${formatTime(pacePerUnit)} /${unit}`} detail={`That is ${formatTime(paceFor(covered, finish, other)!)} /${other}, or ${tidy((covered / metersPer(unit) / finish) * 3600)} ${unit === "mi" ? "mph" : "km/h"}.`} />
            ) : wanted === "time" ? (
              <Answer label="Finish time" value={formatTime(finish)} detail={`Holding ${formatTime(pacePerUnit)} /${unit} the whole way.`} />
            ) : (
              <Answer label="Distance" value={`${tidy(covered / metersPer(unit), 2)} ${unit}`} detail={`That is ${tidy(covered / metersPer(other), 2)} ${other}.`} />
            )}
            {splits.length > 1 && splits.length <= MAX_SPLITS ? (
              <ResultTable caption="Even splits" head={["Point", "Time on the clock"]} rows={splits.map((split) => [split.label, formatTime(split.seconds)])} />
            ) : null}
          </>
        ) : (
          <Prompt>Fill in the other two and the answer shows here.</Prompt>
        )
      }
    />
  );
}
