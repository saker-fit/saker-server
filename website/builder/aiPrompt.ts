import {
  BUILDER_SESSION_TYPE_CATALOG,
  type BuilderSessionTypeMeta,
} from "../lib/templates/sessionTypes.ts";

const AI_SESSION_VARIANT_KEYS = [
  "strength.push",
  "strength.pull",
  "strength.legs",
  "strength.upper",
  "strength.lower",
  "strength.full_body",
  "run.easy",
  "run.tempo",
  "run.long",
  "run.intervals",
  "bike.endurance",
  "swim.endurance",
  "hybrid.ruck",
  "hybrid.functional",
  "recovery.mobility",
  "recovery.activation",
  "recovery.active",
  "recovery.breathwork",
  "recovery.heat",
  "recovery.compression",
  "recovery.soft_tissue",
] as const;

function getSessionVariantMeta(key: string): BuilderSessionTypeMeta {
  const meta = BUILDER_SESSION_TYPE_CATALOG.find((entry) => entry.key === key);
  if (!meta) {
    throw new Error(`Missing AI prompt session variant metadata for key: ${key}`);
  }
  return meta;
}

const AI_SESSION_VARIANTS = AI_SESSION_VARIANT_KEYS.map((key) => {
  const meta = getSessionVariantMeta(key);
  return {
    type: meta.genericWorkoutType,
    sessionTypeKey: meta.key,
    sessionTypeLabel: meta.label,
    workoutFormat: meta.defaultWorkoutFormat,
    sessionIntent: meta.sessionIntent,
  };
});

const AI_TYPE_OPTIONS = Array.from(
  new Set(AI_SESSION_VARIANTS.map((variant) => variant.type)),
);

function buildSessionVariantPromptBlock(): string {
  return AI_SESSION_VARIANTS.map((variant) => (
    `- "type": "${variant.type}" | "sessionTypeKey": "${variant.sessionTypeKey}" | "sessionTypeLabel": "${variant.sessionTypeLabel}" | "workout_format": "${variant.workoutFormat}" | "session_intent": "${variant.sessionIntent}"`
  )).join("\n");
}

export function buildAiPrompt(input: {
  weeks: number;
  goal: string;
  approvedExerciseLabels: string[];
  durationOnlyExerciseLabels: string[];
  nutritionEnabled?: boolean;
  preferredEffortMode?: 'none' | 'rpe' | 'rir';
}): string {
  const nutritionEnabled = input.nutritionEnabled !== false;
  const approvedExerciseList = input.approvedExerciseLabels.map((label) => `- ${label}`).join("\n");
  const durationOnlyExerciseList = input.durationOnlyExerciseLabels.map((label) => `- ${label}`).join("\n");
  const mode = input.preferredEffortMode ?? 'rpe';
  const examples = input.approvedExerciseLabels.slice(0, 4);
  const timeOnly = new Set(input.durationOnlyExerciseLabels);
  const effort = mode === 'rir' ? ' RIR 2' : mode === 'rpe' ? ' RPE 7' : '';
  const exampleProtocol = examples.map((label) => timeOnly.has(label)
    ? `${label}: 0:45, 0:45, 0:45 [Rest: 60s]`
    : `${label}: 8${effort}, 8${effort}, 8${effort} [Rest: 90s]`).join('\n');
  const sessionVariantBlock = buildSessionVariantPromptBlock();
  const durationOnlyPromptBlock = input.durationOnlyExerciseLabels.length > 0
    ? `Duration-only strength exercise rules:
- The following approved exercises are duration-only and must use time prescriptions only:
${durationOnlyExerciseList}
- For those exercises, each set must be a time value such as 0:45, 90s, or 5m.
- Do not use reps, weight, or RPE for those exercises.

`
    : "";
  const nutritionSchemaBlock = nutritionEnabled
    ? `,
  "nutritionTargets": {
    "1": { "targetType": "dynamic", "calories": 0, "protein": 0, "carbs": 0, "fat": 0, "tdeeOffset": 200, "proteinPerLb": 1, "carbPercentage": 55 }
  }`
    : "";
  const nutritionRulesBlock = nutritionEnabled
    ? `- Include nutritionTargets for every day from "1" through the last calendar day in the plan.
- Use the same nutrition targetType across the whole plan.
- Default to "dynamic" nutrition targets unless the user asks for static macros.
`
    : "";

  return `Generate a training plan in the .saker JSON format. Output ONLY the raw JSON object. Do NOT wrap it in markdown code fences or add any text before or after.

Goal: ${input.goal}
Plan length: ${input.weeks} week${input.weeks === 1 ? "" : "s"}

Schema:
{
  "name": "Plan Name",
  "description": "Brief description of the program",
  "phaseSchedule": [
    { "phase": "Base", "weeks": ${input.weeks} }
  ],
  "sessions": [
    {
      "date": "1",
      "week": 1,
      "phase": "Base",
      "type": "strength",
      "sessionTypeKey": "strength.push",
      "sessionTypeLabel": "Strength: Push",
      "workout_format": "strength_lift",
      "session_intent": "strength",
      "tags": ["strength"],
      "duration": 55,
      "exercise": "Push",
      "protocol": ${JSON.stringify(exampleProtocol)},
      "notes": "W1 Mon - BASE: Week 1 - brief coaching cue"
    }
  ]${nutritionSchemaBlock}
}

Current session classification variants. Use these exact combinations:
${sessionVariantBlock}

Type field rules:
- "type" must be one of: ${AI_TYPE_OPTIONS.map((value) => `"${value}"`).join(" | ")}.
- Do not put legacy labels like "Strength: Push", "Cardio: Easy Run", or "Recovery: Active" inside "type".
- Always put subtype detail in "sessionTypeKey" and "sessionTypeLabel".
- Never use "ride" or "ride.endurance". Use "bike" and "bike.endurance".

Strength protocol rules:
- Preferred effort mode is ${mode}. Use RIR targets only for rir, RPE targets only for rpe, and omit effort targets for none. Never mix RPE and RIR in a set.
- Example prescriptions are illustrative. Adapt training load to the goal, available equipment, and provided constraints.
- Phase weeks must sum to the requested plan length.
- One parsed lifting exercise per line.
- Format: Exercise Name: set1, set2, set3 [Rest: Xs]
- Each set may be:
  - reps
  - reps @ weight
  - reps RPE N
  - reps @ weight RPE N
  - reps @ weight (warm-up)
  - reps @ weight (drop set)
  - reps @ weight (failure)
  - time value for duration-only exercises, such as 0:45, 90s, or 5m
- Heavy compounds should include warmup sets before work sets.
- Use \\n between exercises inside the JSON string value.

${durationOnlyPromptBlock}Non-strength protocol rules:
- In this import/build flow, all non-strength sessions persist as step-based content.
- Cardio interval lines must start only with Warmup:, Work:, Recovery:, or Cooldown:.
- Do not output cardio labels like Run:, Stride:, or Strides:.
- Prefer compact Garmin-style repeat lines for repeated run work instead of expanding every repeat.
- Format repeated run blocks as: Work: 6 x 0.25mi @ 7:45-8:00/mi with 2:00 @ Easy recovery
- The builder expands compact repeats internally and skips the final recovery.
- Targets after @ must be exactly Z1-Z5, a pace/range like 8:00/mi or 7:30-8:00/mi, or Easy, Moderate, Hard, or Max.
- Put coaching detail such as controlled treadmill or outdoor in notes, not after the structured target.
- Keep structured interval lines when appropriate, for example:
  - Warmup: 5:00 @ Easy
  - Work: 6 x 0.25mi @ 7:45-8:00/mi with 2:00 @ Easy recovery
  - Cooldown: 5:00 @ Easy
- For hybrid, recovery, or generic conditioning sessions, newline-delimited free-text steps are acceptable.

Strength catalog rules:
Use only exercise names from the approved exercise list exactly as written.
Do not invent, rename, simplify, or substitute exercise names.
If the ideal movement is unavailable in the approved list, choose the closest training intent from the approved list and keep the exact approved exercise name.
Do not output any exercise name that is not present in the approved list.
For lifting movements, output only names from the approved exercise catalog exactly character-for-character.

Approved exercise list:
${approvedExerciseList}

Session field rules:
- "date" is a relative day string.
- "week" must equal Math.ceil(day / 7).
- Gaps in dates represent rest days.
- "exercise" is a short session label, not the full lifting catalog line.
- Every session must include a non-empty "tags" array.
- Tags must be lowercase short labels. Always include "run" for run sessions, "strength" for strength/lifting sessions, "bike" for bike, "swim" for swim, "ruck" for ruck, "mobility" for mobility, and "functional" for functional sessions.
- Recovery sessions must include "recovery". Do not use "active recovery" as a tag.
- Always set "session_intent" separately from "workout_format".
- For strength, run, bike, swim, ruck, and functional sessions, keep "type" aligned to the coarse activity family and use "sessionTypeKey"/"sessionTypeLabel" for the exact subtype.
- Easy jogs or easy runs used for active recovery must still use:
  - "type": "run"
  - a run sessionTypeKey/sessionTypeLabel
  - "workout_format": "cardio"
  - tags including "run"
- Mobility sessions must use:
  - "type": "mobility"
  - "sessionTypeKey": "recovery.mobility"
  - "sessionTypeLabel": "Recovery: Mobility"
  - "workout_format": "mobility"
  - "session_intent": "recovery_active"
- Active recovery days must be written as guidance only:
  - "type": "rest"
  - "sessionTypeKey": "recovery.active"
  - "sessionTypeLabel": "Recovery: Active"
  - "workout_format": "rest"
  - "session_intent": "recovery_active"
  - short free-text recovery steps, not fake exercise rows or approved lifting exercises
- Standard strength sessions must use:
  - "type": "strength"
  - "workout_format": "strength_lift"
  - "session_intent": "strength"
${nutritionRulesBlock}

Output ONLY valid JSON.`;
}
