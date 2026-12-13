// Progression in the athlete profile export: derived, read-only data computed
// by Saker from the athlete's training. It is never importable and carries no
// internal ids (ledger rows omit `id` and `source_ref`).

import type { ProgressionXpEvent } from "./model.ts";
import {
  fetchMyBadges,
  fetchMyProgression,
  fetchMyXpEvents,
  type ProgressionRpcClient,
} from "./rpc.ts";

const LEDGER_PAGE_LIMIT = 200;
const LEDGER_MAX_ROWS = 1000;

/** Details keys safe to export (no source ids, hashes or linked ids). */
const EXPORTED_DETAIL_KEYS = [
  "sport",
  "distance_m",
  "duration_s",
  "sets_counted",
  "base_xp",
  "hr_bonus",
  "multiplier",
  "flag",
  "zero_reason",
  "capped_by",
  "badge_key",
  "badge_name",
  "tier_index",
  "rarity",
  "verification",
  "discipline",
  "display_value",
  "unit",
  "week_start",
  "min_active_days",
] as const;

export type ProgressionExportLevel = {
  level: number;
  xp: number;
  level_start_xp: number;
  next_level_xp: number;
  xp_to_next_level: number;
};

export type ProgressionExportLedgerEntry = {
  occurred_at: string;
  local_day: string | null;
  source_kind: string;
  track: string;
  xp: number;
  ranked: boolean;
  evidence_class: string | null;
  rule_version: number | null;
  title: string;
  details: Record<string, string | number | boolean>;
};

export type ProgressionExport = {
  derived: true;
  read_only: true;
  schema_version: 1;
  status: "ready" | "pending";
  rule_version: number | null;
  saker_level: (ProgressionExportLevel & { title: string; title_key: string }) | null;
  tracks: Record<"run" | "ride" | "strength" | "move", ProgressionExportLevel> | null;
  general_xp: number | null;
  badges: Array<{
    key: string;
    name: string;
    tiers: Array<{
      tier_index: number;
      title: string;
      rarity: string;
      xp: number;
      xp_pending_evidence: boolean;
      earned_at: string | null;
      achieved_on: string | null;
    }>;
  }>;
  ledger: ProgressionExportLedgerEntry[];
  ledger_from: string;
  ledger_complete: boolean;
  updated_at: string | null;
};

export type ProgressionExportResult =
  | { kind: "ok"; data: ProgressionExport }
  | { kind: "unavailable" }
  | { kind: "error"; error: unknown };

function exportDetails(details: Record<string, unknown>) {
  const out: Record<string, string | number | boolean> = {};
  for (const key of EXPORTED_DETAIL_KEYS) {
    const value = details[key];
    if (typeof value === "string" || typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  }
  return out;
}

function ledgerEntry(event: ProgressionXpEvent): ProgressionExportLedgerEntry {
  return {
    occurred_at: event.occurredAt,
    local_day: event.localDay,
    source_kind: event.sourceKind,
    track: event.track,
    xp: event.xp,
    ranked: event.ranked,
    evidence_class: event.evidenceClass,
    rule_version: event.ruleVersion,
    title: event.title,
    details: exportDetails(event.details),
  };
}

function level(block: { level: number; xp: number; levelStartXp: number; nextLevelXp: number; xpToNextLevel: number }): ProgressionExportLevel {
  return {
    level: block.level,
    xp: block.xp,
    level_start_xp: block.levelStartXp,
    next_level_xp: block.nextLevelXp,
    xp_to_next_level: block.xpToNextLevel,
  };
}

/**
 * Build the progression section. `unavailable` when the database has no
 * progression RPCs (an older or self-hosted schema): the export omits the
 * section without marking itself partial.
 */
export async function buildProgressionExport(input: {
  client: ProgressionRpcClient;
  /** Ledger rows on or after this instant are exported (newest first). */
  ledgerFrom: Date;
}): Promise<ProgressionExportResult> {
  const summary = await fetchMyProgression(input.client, 0);
  if (summary.kind !== "ok") return summary;
  const ledgerFromIso = input.ledgerFrom.toISOString();
  const fromMs = input.ledgerFrom.getTime();

  const ledger: ProgressionExportLedgerEntry[] = [];
  let complete = true;
  let cursor: { beforeOccurredAt: string; beforeId: number } | null = null;
  for (;;) {
    const page = await fetchMyXpEvents(input.client, {
      beforeOccurredAt: cursor?.beforeOccurredAt ?? null,
      beforeId: cursor?.beforeId ?? null,
      limit: LEDGER_PAGE_LIMIT,
      includeZero: true,
    });
    if (page.kind === "error") return page;
    if (page.kind === "unavailable") break;
    let reachedWindowStart = false;
    for (const event of page.data.events) {
      const at = Date.parse(event.occurredAt);
      if (Number.isFinite(at) && at < fromMs) {
        reachedWindowStart = true;
        break;
      }
      if (ledger.length >= LEDGER_MAX_ROWS) {
        complete = false;
        reachedWindowStart = true;
        break;
      }
      ledger.push(ledgerEntry(event));
    }
    if (reachedWindowStart || !page.data.nextCursor) break;
    cursor = page.data.nextCursor;
  }

  const badgesResult = await fetchMyBadges(input.client);
  if (badgesResult.kind === "error") return badgesResult;
  const badges = badgesResult.kind === "ok"
    ? badgesResult.data.badges
        .map((badge) => ({
          key: badge.key,
          name: badge.name,
          tiers: badge.tiers
            .filter((tier) => tier.earned)
            .map((tier) => ({
              tier_index: tier.tierIndex,
              title: tier.title,
              rarity: tier.rarity,
              xp: tier.xp,
              xp_pending_evidence: tier.xpPendingEvidence,
              earned_at: tier.earnedAt,
              achieved_on: tier.achievedOn,
            })),
        }))
        .filter((badge) => badge.tiers.length > 0)
    : [];

  const data = summary.data;
  return {
    kind: "ok",
    data: {
      derived: true,
      read_only: true,
      schema_version: 1,
      status: data.status,
      rule_version: data.ruleVersion,
      saker_level:
        data.status === "ready"
          ? { ...level(data.overall), title: data.title, title_key: data.titleKey }
          : null,
      tracks:
        data.status === "ready"
          ? {
              run: level(data.tracks.run),
              ride: level(data.tracks.ride),
              strength: level(data.tracks.strength),
              move: level(data.tracks.move),
            }
          : null,
      general_xp: data.status === "ready" ? data.generalXp : null,
      badges,
      ledger,
      ledger_from: ledgerFromIso,
      ledger_complete: complete,
      updated_at: data.status === "ready" ? data.updatedAt : null,
    },
  };
}
