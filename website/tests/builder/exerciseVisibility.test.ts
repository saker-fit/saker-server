import test from "node:test";
import assert from "node:assert/strict";

import { buildExerciseSourceKey, filterApprovedExerciseOptions, getApprovedExerciseEquipmentOptions } from "../../builder/exerciseVisibility.ts";

const options = [
  {
    sourceType: "official" as const,
    sourceId: "barbell-bench",
    slug: null,
    displayLabel: "Bench Press",
    equipmentLabel: "Barbell",
    deterministicLabel: "Bench Press — Base — Barbell",
    canonical_name: "Bench Press",
    variation: "Base",
    position: null,
    grip: null,
    equipment: "Barbell",
    loggedMetrics: [],
    exactImportKeys: [],
    searchableText: "",
  },
  {
    sourceType: "official" as const,
    sourceId: "dumbbell-bench",
    slug: null,
    displayLabel: "Bench Press",
    equipmentLabel: "Dumbbell",
    deterministicLabel: "Bench Press — Base — Dumbbell",
    canonical_name: "Bench Press",
    variation: "Base",
    position: null,
    grip: null,
    equipment: "Dumbbell",
    loggedMetrics: [],
    exactImportKeys: [],
    searchableText: "",
  },
];

test("exercise visibility hides individually blocked exercises by stable source key", () => {
  const visible = filterApprovedExerciseOptions(options, {
    nutritionEnabled: true,
    exerciseFilterMode: "all",
    filteredEquipment: [],
    hiddenExerciseKeys: [buildExerciseSourceKey(options[0])],
  });

  assert.deepEqual(visible.map((option) => option.sourceId), ["dumbbell-bench"]);
});

test("exercise visibility can exclude selected equipment groups", () => {
  const visible = filterApprovedExerciseOptions(options, {
    nutritionEnabled: true,
    exerciseFilterMode: "exclude_equipment",
    filteredEquipment: ["barbell"],
    hiddenExerciseKeys: [],
  });

  assert.deepEqual(visible.map((option) => option.sourceId), ["dumbbell-bench"]);
});

test("exercise visibility can allow only selected equipment groups", () => {
  const visible = filterApprovedExerciseOptions(options, {
    nutritionEnabled: true,
    exerciseFilterMode: "include_only_equipment",
    filteredEquipment: ["dumbbell"],
    hiddenExerciseKeys: [],
  });

  assert.deepEqual(visible.map((option) => option.sourceId), ["dumbbell-bench"]);
});

test("equipment filter options are normalized and deduplicated", () => {
  const equipmentOptions = getApprovedExerciseEquipmentOptions([
    ...options,
    {
      ...options[0],
      sourceId: "barbell-row",
      displayLabel: "Bent Over Row",
    },
  ]);

  assert.deepEqual(equipmentOptions, [
    { value: "barbell", label: "Barbell" },
    { value: "dumbbell", label: "Dumbbell" },
  ]);
});
