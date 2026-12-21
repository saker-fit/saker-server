import test from "node:test";
import assert from "node:assert/strict";

import { EMPTY_EXERCISE_SELECTIONS, getSessionExerciseSelections } from "../../builder/exerciseSelections.ts";
import { PREMADE_TEMPLATES } from "../../builder/premadeTemplates.ts";
import { buildPremadeOfficialSelections } from "../../builder/premadeStrengthResolution.ts";
import type { Session } from "../../builder/types.ts";
import { buildApprovedExerciseCatalog } from "../../lib/exercises/approvedCatalog.ts";
import { compileBuilderPlan } from "../../lib/plans/builderCompile.ts";
import { loadLivePremadeCatalogRows } from "./premadeCatalogFixture.ts";

function buildSession(overrides: Partial<Session>): Session {
  return {
    id: overrides.id ?? "session-1",
    date: overrides.date ?? "1",
    week: overrides.week ?? 1,
    phase: overrides.phase ?? "Base",
    type: overrides.type ?? "Strength: Full Body",
    duration: overrides.duration ?? 60,
    exercise: overrides.exercise ?? "Full Body",
    protocol: overrides.protocol ?? "",
    notes: overrides.notes ?? "",
  };
}

test("missing exercise selections reuse one shared empty reference", () => {
  const first = getSessionExerciseSelections({}, "session-a");
  const second = getSessionExerciseSelections({}, "session-b");

  assert.equal(first, EMPTY_EXERCISE_SELECTIONS);
  assert.equal(second, EMPTY_EXERCISE_SELECTIONS);
  assert.equal(first, second);
  assert.equal(first.length, 0);
});

test("hybrid premade keeps ambiguous default lifts out of bare display-label form", () => {
  const template = PREMADE_TEMPLATES.find((entry) => entry.id === "hybrid-onramp");
  assert.ok(template, "expected hybrid-onramp premade template to exist");

  const plan = template.build();
  const combinedProtocol = plan.sessions
    .filter((session) => session.type === "strength" || session.type.startsWith("Strength:"))
    .map((session) => session.protocol)
    .join("\n");

  assert.doesNotMatch(combinedProtocol, /^Bench Press:/m);
  assert.doesNotMatch(combinedProtocol, /^Bulgarian Split Squat:/m);
  assert.doesNotMatch(combinedProtocol, /^Incline Bench Press:/m);

  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: loadLivePremadeCatalogRows(),
    userExercises: [],
  });
  const sessions = plan.sessions.map((session, index) => ({
    ...session,
    id: `hybrid-session-${index + 1}`,
  }));

  const compileResult = compileBuilderPlan({
    sessions,
    approvedCatalog,
  });

  assert.equal(compileResult.status, "ok");
});

test("premade smart-pin prefers the official baseline match when a user duplicate exists", () => {
  const officialExercises = loadLivePremadeCatalogRows();
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises,
    userExercises: [
      {
        id: "user-bench",
        canonical_name: "Bench Press",
        variation: "Base",
        position: "Supine",
        grip: "Overhand",
        equipment: "Barbell",
      },
    ],
  });

  const template = PREMADE_TEMPLATES.find((entry) => entry.id === "tactical-ppl");
  assert.ok(template, "expected tactical-ppl premade template to exist");

  const sessions = template.build().sessions.map((session, index) => ({
    ...session,
    id: `premade-session-${index + 1}`,
  }));

  const unresolved = compileBuilderPlan({
    sessions,
    approvedCatalog,
  });

  assert.equal(unresolved.status, "review");
  assert.ok(
    unresolved.issues.some(
      (issue) =>
        issue.kind === "unresolved_ambiguous" &&
        issue.exerciseName === "Bench Press — Base — Supine — Overhand — Barbell",
    ),
  );

  const selectionsBySession = buildPremadeOfficialSelections(sessions, approvedCatalog);
  const resolved = compileBuilderPlan({
    sessions,
    selectionsBySession,
    approvedCatalog,
  });

  assert.equal(resolved.status, "ok");

  const benchSelection = Object.values(selectionsBySession)
    .flat()
    .find((selection) => selection.deterministicLabel === "Bench Press — Base — Supine — Overhand — Barbell");
  assert.ok(benchSelection);
  assert.equal(benchSelection.sourceType, "official");

  const benchRow = resolved.compiledPlan.sessions
    .flatMap((session) => session.liftingRows)
    .find((row) => row.deterministicLabel === "Bench Press — Base — Supine — Overhand — Barbell");
  assert.ok(benchRow);
  assert.equal(benchRow.sourceType, "official");

  const resolvedLabels = new Set(
    resolved.compiledPlan.sessions.flatMap((session) =>
      session.liftingRows.map((row) => row.deterministicLabel),
    ),
  );
  assert.ok(resolvedLabels.has("Arnold Press — Base — Seated — Dumbbell"));
  assert.ok(resolvedLabels.has("Bench Press — Base — Supine — Overhand — Barbell"));
  assert.ok(resolvedLabels.has("Concentration Curl — Base — Seated — Dumbbell"));
  assert.ok(resolvedLabels.has("Deadlift — Conventional — Mixed — Barbell"));
  assert.ok(resolvedLabels.has("Face Pull — Base — Standing — Neutral — Cable"));
  assert.ok(resolvedLabels.has("Rear Delt Fly — Base — Standing — Dumbbell"));
});

test("premade smart-pin skips non-unique official matches and compile remains in review", () => {
  const officialExercises = loadLivePremadeCatalogRows();
  const benchRow = officialExercises.find(
    (row) =>
      row.canonical_name === "Bench Press" &&
      row.variation === "Base" &&
      row.position === "Supine" &&
      row.grip === "Overhand" &&
      row.equipment === "Barbell",
  );
  assert.ok(benchRow, "expected official bench row in the catalog fixture");

  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      ...officialExercises,
      {
        ...benchRow,
        id: "official-bench-duplicate",
      },
    ],
    userExercises: [],
  });

  const sessions = [
    buildSession({
      protocol: "Bench Press — Base — Supine — Overhand — Barbell: 5 @ bar, 8 @ 185lb RPE 7 [Rest: 120s]",
    }),
  ];

  const selectionsBySession = buildPremadeOfficialSelections(sessions, approvedCatalog);
  assert.deepEqual(selectionsBySession, {});

  const result = compileBuilderPlan({
    sessions,
    selectionsBySession,
    approvedCatalog,
  });

  assert.equal(result.status, "review");
  assert.equal(result.issues[0].kind, "unresolved_ambiguous");
});

test("premade smart-pin resolves hybrid premades against a live-like catalog with omitted Base variation", () => {
  const template = PREMADE_TEMPLATES.find((entry) => entry.id === "hybrid-onramp");
  assert.ok(template, "expected hybrid-onramp premade template to exist");

  const sessions = template.build().sessions.map((session, index) => ({
    ...session,
    id: `hybrid-session-${index + 1}`,
  }));

  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: "official-back-squat",
        canonical_name: "Back Squat",
        variation: "Base",
        equipment: "Barbell",
      },
      {
        id: "official-bench-dumbbell",
        canonical_name: "Bench Press",
        variation: null,
        position: "Supine",
        grip: "Neutral",
        equipment: "Dumbbell",
        search_aliases: ["Bench Press (Dumbbell)"],
      },
      {
        id: "official-barbell-row",
        canonical_name: "Barbell Row",
        variation: null,
        equipment: "Barbell",
        search_aliases: ["Barbell Row (Barbell)"],
      },
      {
        id: "official-plank",
        canonical_name: "Plank",
        variation: null,
        position: "Prone",
        equipment: "Bodyweight",
        search_aliases: ["Plank (Bodyweight)"],
      },
      {
        id: "official-rdl",
        canonical_name: "Romanian Deadlift",
        variation: null,
        equipment: "Barbell",
        search_aliases: ["Romanian Deadlift (Barbell)"],
      },
      {
        id: "official-ohp",
        canonical_name: "Overhead Press",
        variation: null,
        equipment: "Barbell",
        search_aliases: ["Overhead Press (Barbell)"],
      },
      {
        id: "official-lat-pulldown",
        canonical_name: "Lat Pulldown",
        variation: null,
        equipment: "Cable",
        search_aliases: ["Lat Pulldown (Cable)"],
      },
      {
        id: "official-dead-bug",
        canonical_name: "Dead Bug",
        variation: null,
        position: "Supine",
        equipment: "Bodyweight",
        search_aliases: ["Dead Bug (Bodyweight)"],
      },
      {
        id: "official-bulgarian-split",
        canonical_name: "Squat",
        variation: "Bulgarian Split",
        equipment: "Dumbbell",
      },
      {
        id: "official-bench-incline-dumbbell",
        canonical_name: "Bench Press",
        variation: "Incline",
        position: "Supine",
        grip: "Neutral",
        equipment: "Dumbbell",
      },
      {
        id: "official-seated-row",
        canonical_name: "Seated Row",
        variation: null,
        position: "Seated",
        grip: "Neutral",
        equipment: "Cable",
        search_aliases: ["Seated Row (Cable)"],
      },
      {
        id: "official-pallof-press",
        canonical_name: "Pallof Press",
        variation: null,
        position: "Standing",
        equipment: "Cable",
        search_aliases: ["Pallof Press (Cable)"],
      },
    ],
    userExercises: [],
  });

  const unresolved = compileBuilderPlan({
    sessions,
    approvedCatalog,
  });

  assert.equal(unresolved.status, "review");
  assert.ok(
    unresolved.issues.some(
      (issue) => issue.exerciseName === "Bench Press — Base — Supine — Neutral — Dumbbell",
    ),
  );

  const selectionsBySession = buildPremadeOfficialSelections(sessions, approvedCatalog);
  const resolved = compileBuilderPlan({
    sessions,
    selectionsBySession,
    approvedCatalog,
  });

  assert.equal(resolved.status, "ok");

  const resolvedLabels = new Set(
    resolved.compiledPlan.sessions.flatMap((session) =>
      session.liftingRows.map((row) => row.deterministicLabel),
    ),
  );
  assert.ok(resolvedLabels.has("Bench Press — Supine — Neutral — Dumbbell"));
  assert.ok(resolvedLabels.has("Bench Press — Incline — Supine — Neutral — Dumbbell"));
  assert.ok(resolvedLabels.has("Dead Bug — Supine — Bodyweight"));
  assert.ok(resolvedLabels.has("Pallof Press — Standing — Cable"));
  assert.ok(resolvedLabels.has("Plank — Prone — Bodyweight"));
  assert.ok(resolvedLabels.has("Seated Row — Seated — Neutral — Cable"));
  assert.ok(resolvedLabels.has("Squat — Bulgarian Split — Dumbbell"));
});

test("premade smart-pin leaves structured official ambiguities unresolved", () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: [
      {
        id: "official-bench-a",
        canonical_name: "Bench Press",
        variation: null,
        position: "Supine",
        grip: "Neutral",
        equipment: "Dumbbell",
        search_aliases: ["Bench Press (Dumbbell)"],
      },
      {
        id: "official-bench-b",
        canonical_name: "Bench Press",
        variation: null,
        position: "Supine",
        grip: "Neutral",
        equipment: "Dumbbell",
        search_aliases: ["Bench Press (Neutral Grip Dumbbell)"],
      },
    ],
    userExercises: [],
  });

  const sessions = [
    buildSession({
      protocol: "Bench Press — Base — Supine — Neutral — Dumbbell: 10 @ 45lb, 10 @ 45lb [Rest: 90s]",
    }),
  ];

  const selectionsBySession = buildPremadeOfficialSelections(sessions, approvedCatalog);
  assert.deepEqual(selectionsBySession, {});

  const result = compileBuilderPlan({
    sessions,
    selectionsBySession,
    approvedCatalog,
  });

  assert.equal(result.status, "review");
  assert.equal(result.issues[0].kind, "unresolved_not_found");
});

test("every starter plan compiles against the live catalog once premade lifts are pinned", () => {
  const approvedCatalog = buildApprovedExerciseCatalog({
    officialExercises: loadLivePremadeCatalogRows(),
    userExercises: [],
  });

  for (const template of PREMADE_TEMPLATES) {
    const plan = template.build();
    const sessions = plan.sessions.map((session, index) => ({ ...session, id: `${template.id}-${index + 1}` }));
    const lastDay = Math.max(...sessions.map((session) => Number.parseInt(session.date, 10)));
    assert.ok(lastDay <= template.weeks * 7, `${template.id} has a session after its last week`);

    const selectionsBySession = buildPremadeOfficialSelections(sessions, approvedCatalog);
    const result = compileBuilderPlan({ sessions, selectionsBySession, approvedCatalog });
    assert.equal(result.status, "ok", `${template.id} did not compile: ${JSON.stringify(result.status === "ok" ? [] : result.issues.slice(0, 3))}`);
  }
});
