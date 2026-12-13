import { loadCompletedPlannerActivityResult } from "@/lib/activities/completedActivities";
import { loadBodyPreferences } from "@/lib/body/body-data";
import { dayKey } from "@/lib/body/model";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { buildStrengthHistory, type StrengthHistory } from "./views";

type Client = { from: (table: string) => any };

export type StrengthLoad =
  | { state: "ready"; timeZone: string; history: StrengthHistory }
  | { state: "empty" | "unavailable"; timeZone: string; history: StrengthHistory };

/**
 * Every workout the person logged set by set, with its exercises and sets.
 *
 * The whole history is read on purpose: whether a set was a personal best, and
 * what the previous session of an exercise was, depend on everything before
 * it. It comes from the same loader as Activities, limited to logged workouts.
 */
export async function loadStrengthHistory(input: { userId: string; client?: Client; now?: Date }): Promise<StrengthLoad> {
  const client = input.client ?? ((await createSupabaseServerClient()) as unknown as Client);
  const { timeZone, weightUnit } = await loadBodyPreferences(client, input.userId);
  const today = dayKey(input.now ?? new Date(), timeZone) as string;
  try {
    const result = await loadCompletedPlannerActivityResult({
      client,
      userId: input.userId,
      lookbackDate: "1970-01-01",
      timeZone,
      sources: ["logged_workout"],
    });
    const history = buildStrengthHistory({ workouts: result.activities, today, weightUnit });
    if (result.sourceStatus.loggedWorkouts === "error") {
      reportDiagnostic("strength.read", "failed");
      // Sets that could not be read would make every number here wrong, so show none.
      return { state: "unavailable", timeZone, history: buildStrengthHistory({ workouts: [], today, weightUnit }) };
    }
    return { state: history.workouts.length ? "ready" : "empty", timeZone, history };
  } catch (error) {
    reportDiagnostic("strength.read", "failed", error);
    return { state: "unavailable", timeZone, history: buildStrengthHistory({ workouts: [], today, weightUnit }) };
  }
}
