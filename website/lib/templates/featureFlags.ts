function envFlag(raw: string | undefined, fallback: boolean): boolean {
  if (raw == null) {
    return fallback;
  }

  return raw === "1" || raw.toLowerCase() === "true" || raw.toLowerCase() === "yes";
}

export function isCanonicalTemplateReadEnabled(): boolean {
  return envFlag(process.env.NEXT_PUBLIC_SAKER_CANONICAL_TEMPLATE_READ, true);
}

export function isCanonicalPlanSessionWriteEnabled(): boolean {
  return envFlag(process.env.NEXT_PUBLIC_SAKER_CANONICAL_PLAN_SESSION_WRITE, true);
}

export function isCanonicalPlannedWorkoutReadEnabled(): boolean {
  return envFlag(process.env.NEXT_PUBLIC_SAKER_CANONICAL_PLANNED_WORKOUT_READ, true);
}

export function isCanonicalWorkoutStartEnabled(): boolean {
  return envFlag(process.env.NEXT_PUBLIC_SAKER_CANONICAL_WORKOUT_START, true);
}
