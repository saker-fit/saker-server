import { getPlanWeekday } from "../plans/planDates.ts";
import { normalizeSessionSnapshot, type SessionSnapshot } from "./snapshots.ts";

function stableStringify(value: unknown): string {
  if (value == null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);

  return `{${entries.join(",")}}`;
}

export function buildMaterializationHash(input: {
  scheduledDate: string;
  sortOrder: number;
  sessionTypeKey: string;
  sessionSnapshot: SessionSnapshot;
}): string {
  return stableStringify(input);
}

export interface PlanSessionMaterializationInput {
  userId: string;
  planId: number | string;
  planSessionId: number | string;
  sortOrder: number;
  scheduledDate: string;
  displayName: string;
  durationMinutes: number | null;
  notes: string;
  workoutType: string;
  targetHrZone?: number | null;
  sessionTypeKey: string;
  sessionTypeLabel: string;
  sourceTemplateId: string | null;
  sourceTemplateVersionId: string | null;
  sessionSnapshot: SessionSnapshot;
}

/** Materialization is owned by publish_builder_plan's PostgreSQL transaction.
 * This seam can only be injected with an atomic implementation. There is no
 * independent client-side multi-write or best-effort supersession fallback.
 */
export async function materializePlanSessionToPlannedWorkout(input:{
  client:{materializeBuilderPlanSessionAtomic?:(row:PlanSessionMaterializationInput)=>Promise<{id:number|string;action:'inserted'|'updated'|'unchanged'|'superseded'}>};
  row:PlanSessionMaterializationInput;
}) {
  if(!input.client.materializeBuilderPlanSessionAtomic) throw new Error('Use atomic Builder plan publication to materialize sessions.');
  return input.client.materializeBuilderPlanSessionAtomic(input.row);
}

export async function startWorkoutSessionFromPlannedWorkout(input: {
  client: any;
  userId: string;
  plannedWorkoutId: number | string;
}): Promise<any> {
  const plannedWorkoutResponse = await input.client
    .from("planned_workouts")
    .select("*")
    .eq("id", input.plannedWorkoutId)
    .maybeSingle();

  if (plannedWorkoutResponse.error || !plannedWorkoutResponse.data) {
    throw plannedWorkoutResponse.error || new Error("Planned workout not found.");
  }

  const plannedWorkout = plannedWorkoutResponse.data;
  const startSnapshot = normalizeSessionSnapshot(plannedWorkout.session_snapshot);

  const existingResponse = await input.client
    .from("workout_sessions")
    .select("*")
    .eq("planned_workout_id", plannedWorkout.id)
    .maybeSingle();

  if (existingResponse.error) {
    throw existingResponse.error;
  }

  if (existingResponse.data) {
    return existingResponse.data;
  }

  // A planned workout maps to exactly one canonical workout_session row.
  // Concurrent starts should collapse back to that row instead of creating a retry record.
  const insertResponse = await input.client
    .from("workout_sessions")
    .insert({
      planned_workout_id: plannedWorkout.id,
      user_id: input.userId,
      started_at: new Date().toISOString(),
      completed_at: null,
      status: "in_progress",
      source_template_id: plannedWorkout.source_template_id ?? startSnapshot.provenance.sourceTemplateId,
      source_template_version_id: plannedWorkout.source_template_version_id ?? startSnapshot.provenance.sourceTemplateVersionId,
      started_from_plan_session_id: plannedWorkout.plan_session_id ?? null,
      session_type_key: plannedWorkout.builder_session_type_key || startSnapshot.sessionTypeKey,
      session_type_label: plannedWorkout.builder_session_type_label || startSnapshot.sessionTypeLabel,
      start_snapshot: startSnapshot,
      execution_data: {},
      summary: {},
    })
    .select("*")
    .single();

  if (insertResponse.error?.code === "23505") {
    const retryResponse = await input.client
      .from("workout_sessions")
      .select("*")
      .eq("planned_workout_id", plannedWorkout.id)
      .maybeSingle();

    if (retryResponse.error || !retryResponse.data) {
      throw retryResponse.error || insertResponse.error;
    }

    return retryResponse.data;
  }

  if (insertResponse.error || !insertResponse.data) {
    throw insertResponse.error || new Error("Failed to start workout session.");
  }

  return insertResponse.data;
}
