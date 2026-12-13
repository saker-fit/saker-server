import type { BuilderExerciseSelection, NutritionTarget, Session } from './types.ts';
export interface BuilderDraftSignatureInput {
  name: string; description: string; sessions: Session[]; weekCount: number;
  nutritionTargets: Record<string,NutritionTarget>;
  exerciseSelectionsBySession: Record<string,BuilderExerciseSelection[]>;
}
export function buildBuilderPlanSignature(input: BuilderDraftSignatureInput): string {
  const stable = (record: Record<string,unknown>) => Object.fromEntries(Object.entries(record).sort(([a],[b])=>a.localeCompare(b)));
  const selections = Object.fromEntries(Object.entries(input.exerciseSelectionsBySession).sort(([a],[b])=>a.localeCompare(b))
    .map(([id,entries])=>[id,[...entries].sort((a,b)=>a.lineIndex-b.lineIndex || `${a.sourceType}:${a.sourceId}`.localeCompare(`${b.sourceType}:${b.sourceId}`))]));
  return JSON.stringify({name:input.name,description:input.description,sessions:input.sessions,weekCount:input.weekCount,
    nutritionTargets:stable(input.nutritionTargets),exerciseSelectionsBySession:selections});
}
