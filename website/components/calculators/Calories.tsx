"use client";

import { useState } from "react";

import {
  ACTIVITY_LEVELS,
  ADULT_AGE,
  CM_PER_INCH,
  GOALS,
  KG_PER_LB,
  calorieTarget,
  type Activity,
  type Goal,
  type Sex,
} from "@/lib/calculators/calories";
import { Answer, CalculatorLayout, Choice, Prompt, ResultTable, SelectField, TextField, tidy, toNumber } from "./fields";

type Units = "imperial" | "metric";

export default function Calories() {
  const [units, setUnits] = useState<Units>("imperial");
  const [sex, setSex] = useState<Sex>("male");
  const [age, setAge] = useState("30");
  const [weight, setWeight] = useState("180");
  const [feet, setFeet] = useState("5");
  const [inches, setInches] = useState("10");
  const [cm, setCm] = useState("178");
  const [activity, setActivity] = useState<Activity>("light");
  const [goal, setGoal] = useState<Goal>("maintain");

  const changeUnits = (next: Units) => {
    if (next === units) return;
    const weightNow = toNumber(weight);
    if (weightNow !== null) setWeight(tidy(next === "metric" ? weightNow * KG_PER_LB : weightNow / KG_PER_LB));
    if (next === "metric") {
      const total = (toNumber(feet) ?? 0) * 12 + (toNumber(inches) ?? 0);
      if (total > 0) setCm(tidy(total * CM_PER_INCH, 0));
    } else {
      const total = Math.round((toNumber(cm) ?? 0) / CM_PER_INCH);
      if (total > 0) {
        setFeet(String(Math.floor(total / 12)));
        setInches(String(total % 12));
      }
    }
    setUnits(next);
  };

  const weightValue = toNumber(weight);
  const ageValue = toNumber(age);
  const heightCm =
    units === "metric" ? toNumber(cm) : toNumber(feet) === null ? null : (toNumber(feet)! * 12 + (toNumber(inches) ?? 0)) * CM_PER_INCH;
  const ageError = ageValue !== null && ageValue < ADULT_AGE ? "This calculator is for adults, 18 and over." : null;
  const result =
    weightValue !== null && ageValue !== null && heightCm !== null
      ? calorieTarget({
          weightKg: units === "metric" ? weightValue : weightValue * KG_PER_LB,
          heightCm,
          age: ageValue,
          sex,
          activity,
          goal,
        })
      : null;

  return (
    <CalculatorLayout
      inputs={
        <>
          <Choice label="Units" value={units} onChange={changeUnits} options={[{ value: "imperial", label: "lb, ft" }, { value: "metric", label: "kg, cm" }]} />
          <SelectField
            label="Sex used in the formula"
            value={sex}
            onChange={setSex}
            options={[
              { value: "male", label: "Male" },
              { value: "female", label: "Female" },
              { value: "unspecified", label: "Prefer not to say (uses the middle)" },
            ]}
          />
          <TextField label="Age" value={age} onChange={setAge} inputMode="numeric" error={ageError} />
          {units === "metric" ? (
            <TextField label="Height" value={cm} onChange={setCm} suffix="cm" />
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <TextField label="Height, feet" value={feet} onChange={setFeet} suffix="ft" inputMode="numeric" />
              <TextField label="Inches" value={inches} onChange={setInches} suffix="in" />
            </div>
          )}
          <TextField label="Weight" value={weight} onChange={setWeight} suffix={units === "metric" ? "kg" : "lb"} />
          <SelectField
            label="Activity"
            value={activity}
            onChange={setActivity}
            options={ACTIVITY_LEVELS.map((level) => ({ value: level.id, label: `${level.label}: ${level.detail}` }))}
          />
          <SelectField label="Goal" value={goal} onChange={setGoal} options={GOALS.map((item) => ({ value: item.id, label: item.label }))} />
        </>
      }
      result={
        result ? (
          <>
            <Answer
              label={goal === "maintain" || result.underweight ? "Calories to stay the same weight" : "Daily calorie target"}
              value={`${result.target.toLocaleString("en-US")} kcal`}
              detail={`You burn about ${result.maintenance.toLocaleString("en-US")} kcal a day, of which ${result.resting.toLocaleString("en-US")} is at rest.`}
            />
            {result.underweight ? (
              <p className="mt-3 text-sm leading-6 text-amber-200">
                Your weight is already low for your height, so this page won&apos;t suggest eating less. Talk to a doctor or dietitian before trying to
                lose weight.
              </p>
            ) : null}
            {result.floored ? (
              <p className="mt-3 text-sm leading-6 text-amber-200">
                This is the lowest amount this page suggests. You would lose weight more slowly than the goal you picked. Ask a doctor or dietitian
                before eating less than this.
              </p>
            ) : null}
            <ResultTable
              caption="A starting split for people who train"
              head={["Macro", "Grams a day", "Calories"]}
              rows={[
                ["Protein", `${result.proteinG} g`, (result.proteinG * 4).toLocaleString("en-US")],
                ["Carbs", `${result.carbsG} g`, (result.carbsG * 4).toLocaleString("en-US")],
                ["Fat", `${result.fatG} g`, (result.fatG * 9).toLocaleString("en-US")],
              ]}
            />
          </>
        ) : (
          <Prompt>Fill in your age, height and weight to see an estimate.</Prompt>
        )
      }
    />
  );
}
