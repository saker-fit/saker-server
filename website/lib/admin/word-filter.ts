import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { reportDiagnostic } from "@/lib/security/diagnostics";

import { createGuardedAdminClient } from "./client";
import type { ClubKind, ClubMatch } from "./word-filter-model";

/**
 * `club_blocked_terms` and `challenges` came after the website's schema
 * snapshot (2026-12-05), so they are not in the generated types. Reads and
 * writes to them go through this untyped view of the same client; each use
 * is listed in scripts/db-drift-allowlist.json.
 */
export function untypedClient(client: unknown): SupabaseClient {
  return client as SupabaseClient;
}

export interface WordLists {
  banned: Array<{ id: number; word: string }> | null;
  club: Array<{ term: string; match: ClubMatch; kind: ClubKind }> | null;
}

export async function loadWordLists(): Promise<WordLists> {
  const supabase = await createGuardedAdminClient();
  const [banned, club] = await Promise.all([
    supabase.from("banned_words").select("id, word").order("word"),
    untypedClient(supabase).from("club_blocked_terms").select("term, match, kind").order("kind").order("term"),
  ]);
  if (banned.error) reportDiagnostic("admin.moderation", "failed", banned.error);
  if (club.error) reportDiagnostic("admin.moderation", "failed", club.error);
  return {
    banned: banned.error ? null : (banned.data ?? []).map((row) => ({ id: row.id, word: row.word })),
    club: club.error ? null : ((club.data ?? []) as WordLists["club"]),
  };
}
