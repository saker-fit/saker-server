import type { User } from "@supabase/supabase-js";

import type {
  DistanceUnit,
  ProgressionBadges,
  ProgressionEventsPage,
  ProgressionRules,
  ProgressionSummary,
} from "@/lib/progression/model";
import {
  fetchMyBadges,
  fetchMyProgression,
  fetchMyXpEvents,
  fetchProgressionRules,
  type ProgressionRpcClient,
} from "@/lib/progression/rpc";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseLikeClient = ProgressionRpcClient & {
  from?: (table: string) => any;
};

export type ProgressionLedgerView = {
  includeZero: boolean;
  cursor: { beforeOccurredAt: string; beforeId: number } | null;
};

export type ProgressionLoadedPageData = {
  state: "pending" | "ready";
  summary: ProgressionSummary;
  ledger: ProgressionEventsPage | null;
  badges: ProgressionBadges | null;
  rules: ProgressionRules | null;
  distanceUnit: DistanceUnit;
  view: ProgressionLedgerView;
};

/** Each optional section degrades on its own; only the summary decides availability. */
export type ProgressionPageData =
  | { state: "unavailable" }
  | { state: "error" }
  | ProgressionLoadedPageData;

export const LEDGER_PAGE_SIZE = 50;

async function loadDistanceUnit(client: SupabaseLikeClient, userId: string): Promise<DistanceUnit> {
  if (typeof client.from !== "function") return "km";
  try {
    const [settings, profile] = await Promise.all([
      client.from("user_settings").select("distance_unit, unit_system").eq("user_id", userId).limit(1),
      client.from("user_profiles").select("unit_system").eq("id", userId).limit(1),
    ]);
    const settingsRow = !settings?.error ? settings?.data?.[0] : null;
    const profileRow = !profile?.error ? profile?.data?.[0] : null;
    if (settingsRow?.distance_unit === "km" || settingsRow?.distance_unit === "mi") {
      return settingsRow.distance_unit;
    }
    const system = settingsRow?.unit_system ?? profileRow?.unit_system;
    return system === "imperial" ? "mi" : "km";
  } catch {
    return "km";
  }
}

export async function loadProgressionPageData(input: {
  user: User;
  client?: SupabaseLikeClient;
  view?: Partial<ProgressionLedgerView>;
}): Promise<ProgressionPageData> {
  const client = input.client ?? ((await createSupabaseServerClient()) as SupabaseLikeClient);
  const view: ProgressionLedgerView = {
    includeZero: input.view?.includeZero === true,
    cursor: input.view?.cursor ?? null,
  };
  const [summary, ledger, badges, rules, distanceUnit] = await Promise.all([
    fetchMyProgression(client, 20),
    fetchMyXpEvents(client, {
      beforeOccurredAt: view.cursor?.beforeOccurredAt ?? null,
      beforeId: view.cursor?.beforeId ?? null,
      limit: LEDGER_PAGE_SIZE,
      includeZero: view.includeZero,
    }),
    fetchMyBadges(client),
    fetchProgressionRules(client),
    loadDistanceUnit(client, input.user.id),
  ]);

  if (summary.kind === "unavailable") return { state: "unavailable" };
  if (summary.kind === "error") {
    reportDiagnostic("progression.read", "failed", summary.error);
    return { state: "error" };
  }
  for (const part of [ledger, badges, rules]) {
    if (part.kind === "error") reportDiagnostic("progression.read", "failed", part.error, "warn");
  }
  return {
    state: summary.data.status,
    summary: summary.data,
    ledger: ledger.kind === "ok" ? ledger.data : null,
    badges: badges.kind === "ok" ? badges.data : null,
    rules: rules.kind === "ok" ? rules.data : null,
    distanceUnit,
    view,
  };
}

/**
 * Level and title for the Athlete Card. Null whenever progression is absent,
 * pending or failing, so the card renders exactly as before.
 */
export async function loadAthleteCardProgression(client: SupabaseLikeClient) {
  const result = await fetchMyProgression(client, 0);
  if (result.kind === "error") {
    reportDiagnostic("progression.read", "failed", result.error, "warn");
    return null;
  }
  if (result.kind !== "ok" || result.data.status !== "ready") return null;
  return { level: result.data.overall.level, title: result.data.title };
}
