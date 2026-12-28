import "server-only";

import { reportDiagnostic } from "@/lib/security/diagnostics";

import type { Challenge } from "./challenges-model";
import { createGuardedAdminClient } from "./client";
import { untypedClient } from "./word-filter";

export interface ChallengeOverview {
  challenges: Challenge[];
  /** People who joined each challenge this month (UTC month). */
  joinedThisMonth: Record<string, number>;
}

export async function loadChallenges(now: Date = new Date()): Promise<ChallengeOverview> {
  const client = untypedClient(await createGuardedAdminClient());
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const [list, joined] = await Promise.all([
    client.from("challenges").select("id, metric, sport, target, sort_order, active").order("sort_order"),
    client.from("challenge_participants").select("challenge_id").gte("period_start", monthStart).limit(10000),
  ]);
  if (list.error) {
    reportDiagnostic("admin.query", "failed", list.error);
    throw new Error("Challenges could not be loaded. Please try again.");
  }
  const joinedThisMonth: Record<string, number> = {};
  for (const row of (joined.data ?? []) as Array<{ challenge_id: string }>) joinedThisMonth[row.challenge_id] = (joinedThisMonth[row.challenge_id] ?? 0) + 1;
  return {
    challenges: ((list.data ?? []) as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.id),
      metric: row.metric as Challenge["metric"],
      sport: (row.sport as Challenge["sport"]) ?? null,
      target: Number(row.target),
      sortOrder: Number(row.sort_order ?? 0),
      active: row.active === true,
    })),
    joinedThisMonth,
  };
}
