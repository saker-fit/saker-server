import test from "node:test";
import assert from "node:assert/strict";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

const { parseExerciseProtocol, serializeExerciseProtocol } = await import("../../builder/exerciseProtocol.ts");
const { reorderSessionExerciseSelections } = await import("../../builder/exerciseSelections.ts");

function buildSelection(lineIndex: number, sourceId: string, displayLabel: string) {
  return {
    lineIndex,
    sourceType: "official" as const,
    sourceId,
    slug: null,
    displayLabel,
    equipmentLabel: "Barbell",
    deterministicLabel: `${displayLabel} — Base — Barbell`,
    canonical_name: displayLabel,
    variation: "Base",
    position: null,
    grip: null,
    equipment: "Barbell",
  };
}

test("serializeExerciseProtocol adds explicit unit suffixes for bare weight inputs", () => {
  const entries = [{
    name: "Bench Press",
    prescriptionType: "reps" as const,
    sets: [{ reps: "8", weight: "135", rpe: "", time: "" }],
    restSeconds: 120,
    notes: "",
  }];

  assert.equal(
    serializeExerciseProtocol(entries, "lbs"),
    "Bench Press: 8 @ 135lb [Rest: 120s]",
  );

  assert.equal(
    serializeExerciseProtocol(entries.map((entry) => ({
      ...entry,
      sets: [{ reps: "8", weight: "60", rpe: "", time: "" }],
    })), "kg"),
    "Bench Press: 8 @ 60kg [Rest: 120s]",
  );
});

test("parseExerciseProtocol renders existing lb, kg, and bar weights for the preferred unit", () => {
  const parsed = parseExerciseProtocol(
    "Bench Press: 8 @ 135lb, 8 @ 60kg, 5 @ bar [Rest: 120s]",
    "kg",
  );

  assert.deepEqual(
    parsed[0]?.sets.map((set) => set.weight),
    ["61.2", "60", "bar"],
  );

  assert.equal(
    serializeExerciseProtocol(parsed, "kg"),
    "Bench Press: 8 @ 61.2kg, 8 @ 60kg, 5 @ bar [Rest: 120s]",
  );
});

test("reordering exercises remaps protocol order and approved exercise line indexes together", () => {
  const entries = parseExerciseProtocol([
    "Bench Press: 8 @ 135lb [Rest: 120s]",
    "Split Squat: 10 @ 50lb [Rest: 90s]",
  ].join("\n"), "lbs");

  const reorderedEntries = [entries[1], entries[0]];
  const reorderedSelections = reorderSessionExerciseSelections(
    [
      buildSelection(0, "bench", "Bench Press"),
      buildSelection(1, "split-squat", "Split Squat"),
    ],
    entries.length,
    0,
    1,
  );

  assert.equal(
    serializeExerciseProtocol(reorderedEntries, "lbs"),
    [
      "Split Squat: 10 @ 50lb [Rest: 90s]",
      "Bench Press: 8 @ 135lb [Rest: 120s]",
    ].join("\n"),
  );
  assert.deepEqual(
    reorderedSelections.map((selection) => [selection.lineIndex, selection.sourceId]),
    [
      [0, "split-squat"],
      [1, "bench"],
    ],
  );
});
