import type { ApprovedExerciseOption, ExerciseMatchIdentity } from "../lib/exercises/approvedCatalog.ts";
import type { BuilderSettings } from "./types.ts";

export interface ExerciseEquipmentOption {
    value: string;
    label: string;
}

type ExerciseVisibilitySubject = Pick<ExerciseMatchIdentity, "sourceType" | "sourceId" | "equipment" | "equipmentLabel">;

const DEFAULT_EXERCISE_SETTINGS: BuilderSettings = {
    nutritionEnabled: true,
    exerciseFilterMode: "all",
    filteredEquipment: [],
    hiddenExerciseKeys: [],
};

export function buildExerciseSourceKey(subject: Pick<ExerciseMatchIdentity, "sourceType" | "sourceId">): string {
    return `${subject.sourceType}:${subject.sourceId}`;
}

export function normalizeEquipmentFilterValue(value: string | null | undefined): string {
    return (value ?? "")
        .trim()
        .toLowerCase()
        .replace(/[\s_-]+/g, " ");
}

function resolveExerciseEquipmentValue(subject: ExerciseVisibilitySubject): string {
    return normalizeEquipmentFilterValue(subject.equipmentLabel || subject.equipment || "");
}

function getResolvedSettings(settings?: Partial<BuilderSettings> | null): BuilderSettings {
    return {
        ...DEFAULT_EXERCISE_SETTINGS,
        ...(settings || {}),
        filteredEquipment: [...(settings?.filteredEquipment ?? DEFAULT_EXERCISE_SETTINGS.filteredEquipment)],
        hiddenExerciseKeys: [...(settings?.hiddenExerciseKeys ?? DEFAULT_EXERCISE_SETTINGS.hiddenExerciseKeys)],
    };
}

export function isExerciseVisible(
    subject: ExerciseVisibilitySubject,
    settings?: Partial<BuilderSettings> | null,
): boolean {
    const resolved = getResolvedSettings(settings);
    if (resolved.hiddenExerciseKeys.includes(buildExerciseSourceKey(subject))) {
        return false;
    }

    if (resolved.exerciseFilterMode === "all" || resolved.filteredEquipment.length === 0) {
        return true;
    }

    const equipmentValue = resolveExerciseEquipmentValue(subject);
    const filteredEquipment = new Set(
        resolved.filteredEquipment
            .map((value) => normalizeEquipmentFilterValue(value))
            .filter(Boolean),
    );

    if (resolved.exerciseFilterMode === "exclude_equipment") {
        return !filteredEquipment.has(equipmentValue);
    }

    return filteredEquipment.has(equipmentValue);
}

export function filterApprovedExerciseOptions(
    options: ApprovedExerciseOption[],
    settings?: Partial<BuilderSettings> | null,
): ApprovedExerciseOption[] {
    return options.filter((option) => isExerciseVisible(option, settings));
}

export function getApprovedExerciseEquipmentOptions(
    options: ApprovedExerciseOption[],
): ExerciseEquipmentOption[] {
    const uniqueByValue = new Map<string, ExerciseEquipmentOption>();

    for (const option of options) {
        const label = (option.equipmentLabel || option.equipment || "").trim();
        const value = normalizeEquipmentFilterValue(label);
        if (!label || !value || uniqueByValue.has(value)) {
            continue;
        }
        uniqueByValue.set(value, { value, label });
    }

    return [...uniqueByValue.values()].sort((left, right) => left.label.localeCompare(right.label));
}
