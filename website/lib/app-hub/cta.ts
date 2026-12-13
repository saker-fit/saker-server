import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import type { CtaAction, WorkoutModality } from "@/lib/app-hub/types";

export const arenaModes = {
  bike: "free_ride",
  run: "free_run",
} as const;

export function createFreeRideCta(kind: CtaAction["kind"] = "secondary"): CtaAction {
  return {
    label: "Free Ride",
    href: `/arena?mode=${arenaModes.bike}`,
    kind,
  };
}

export function createFreeRunCta(
  kind: CtaAction["kind"] = "secondary",
  label = "Free Run",
): CtaAction {
  return {
    label,
    href: `/arena?mode=${arenaModes.run}`,
    kind,
  };
}

export function createOpenBuilderCta(kind: CtaAction["kind"] = "secondary"): CtaAction {
  return {
    label: "Open Builder",
    href: "/builder",
    kind,
  };
}

export function createStrengthCta(kind: CtaAction["kind"] = "secondary"): CtaAction {
  return {
    label: "Strength Session",
    href: "/builder",
    kind,
  };
}

export function createPlanTodayCta(kind: CtaAction["kind"] = "primary"): CtaAction {
  return {
    label: "Plan Today",
    href: "/builder",
    kind,
  };
}

export function createEnduranceWorkoutCta(input: {
  plannedWorkoutId: string | number;
  kind?: CtaAction["kind"];
  effectiveDate?: string | null;
  label?: string;
}): CtaAction {
  const params = new URLSearchParams({
    workoutId: String(input.plannedWorkoutId),
  });

  if (input.effectiveDate) {
    params.set("date", input.effectiveDate);
  }

  if (!isArenaEnabled()) {
    return createCalendarWorkoutCta({
      effectiveDate: input.effectiveDate,
      kind: input.kind,
      label: input.label,
    });
  }

  return {
    label: input.label ?? "Enter Arena",
    href: `/arena?${params.toString()}`,
    kind: input.kind ?? "primary",
  };
}

// Arena-hidden fallback for endurance workouts: open the day in Calendar.
export function createCalendarWorkoutCta(input: {
  effectiveDate?: string | null;
  kind?: CtaAction["kind"];
  label?: string;
}): CtaAction {
  const params = new URLSearchParams();
  if (input.effectiveDate) {
    params.set("date", input.effectiveDate);
  }
  const query = params.toString();

  return {
    label: input.label ?? "View in Calendar",
    href: query ? `/calendar?${query}` : "/calendar",
    kind: input.kind ?? "primary",
  };
}

export function createPlannedWorkoutCta(input: {
  plannedWorkoutId: string | number | null;
  effectiveDate?: string | null;
  kind?: CtaAction["kind"];
  label?: string;
  modality: WorkoutModality;
}): CtaAction {
  if ((input.modality === "run" || input.modality === "bike") && input.plannedWorkoutId != null) {
    return createEnduranceWorkoutCta({
      plannedWorkoutId: input.plannedWorkoutId,
      effectiveDate: input.effectiveDate,
      kind: input.kind,
      label: input.label,
    });
  }

  if ((input.modality === "run" || input.modality === "bike") && !isArenaEnabled()) {
    return {
      ...createOpenBuilderCta(input.kind ?? "primary"),
      label: input.label ?? "Open Builder",
    };
  }

  if (input.modality === "run") {
    return createFreeRunCta(input.kind ?? "primary", input.label);
  }

  if (input.modality === "bike") {
    return {
      ...createFreeRideCta(input.kind ?? "primary"),
      label: input.label ?? "Free Ride",
    };
  }

  if (input.modality === "strength") {
    return {
      ...createOpenBuilderCta(input.kind ?? "primary"),
      label: input.label ?? "Open Builder",
    };
  }

  return {
    ...createOpenBuilderCta(input.kind ?? "primary"),
    label: input.label ?? "Open Builder",
  };
}

export function createSuggestedWorkoutHref(modality: WorkoutModality) {
  if (!isArenaEnabled()) return createOpenBuilderCta().href;
  if (modality === "run") return createFreeRunCta().href;
  if (modality === "bike") return createFreeRideCta().href;
  return createOpenBuilderCta().href;
}

export function createAppHubQuickLaunchActions(): CtaAction[] {
  if (!isArenaEnabled()) {
    return [createOpenBuilderCta()];
  }

  return [
    createFreeRideCta(),
    createFreeRunCta(),
    createOpenBuilderCta(),
  ];
}
