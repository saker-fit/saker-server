"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";
import { CLUB_KINDS, CLUB_MATCHES, normalizeBannedWord, normalizeClubTerm, type ClubKind, type ClubMatch } from "@/lib/admin/word-filter-model";
import { untypedClient } from "@/lib/admin/word-filter";

const PATHS = ["/ops/word-filter"];

export async function addBannedWordAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const word = normalizeBannedWord(formData.get("word"));
  if (!word) return { status: "error", message: "Enter one word or short phrase: letters, digits, spaces, apostrophes or hyphens, 2 to 40 characters." };
  try {
    const added = await runAdminMutation({
      action: "add_banned_word",
      targetTable: "banned_words",
      revalidatePaths: PATHS,
      // The word itself is not written to the audit log: it is usually a slur.
      intent: { targetId: "banned_words", payload: { length: word.length } },
      mutate: async ({ supabase }) => {
        const { data, error } = await supabase.from("banned_words").upsert({ word }, { onConflict: "word", ignoreDuplicates: true }).select("id");
        if (error) throw new Error("insert failed");
        const id = data?.[0]?.id;
        return { result: !!id, targetId: id ? String(id) : "banned_words", payload: { added: !!id } };
      },
    });
    return added ? opsSuccess("Added. New posts, comments, profiles and food names with it are refused from now on.") : opsSuccess("It was already on the list.");
  } catch (error) {
    return opsFailure(error);
  }
}

export async function removeBannedWordAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) return { status: "error", message: "That word could not be found. Reload the page." };
  try {
    await runAdminMutation({
      action: "remove_banned_word",
      targetTable: "banned_words",
      revalidatePaths: PATHS,
      intent: { targetId: String(id), payload: {} },
      mutate: async ({ supabase }) => {
        const { error } = await supabase.from("banned_words").delete().eq("id", id);
        if (error) throw new Error("delete failed");
        return { result: true, targetId: String(id), payload: { removed: true } };
      },
    });
    return opsSuccess("Removed.");
  } catch (error) {
    return opsFailure(error);
  }
}

export async function addClubTermAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const term = normalizeClubTerm(formData.get("term"));
  const match = String(formData.get("match") ?? "") as ClubMatch;
  const kind = String(formData.get("kind") ?? "") as ClubKind;
  if (!term) return { status: "error", message: "Enter letters, digits and spaces only, 2 to 48 characters." };
  if (!CLUB_MATCHES.includes(match) || !CLUB_KINDS.includes(kind)) return { status: "error", message: "Choose how it matches and where it applies." };
  try {
    await runAdminMutation({
      action: "set_club_blocked_term",
      targetTable: "club_blocked_terms",
      revalidatePaths: PATHS,
      intent: { targetId: term, payload: { match, kind } },
      mutate: async ({ supabase }) => {
        const { error } = await untypedClient(supabase).from("club_blocked_terms").upsert({ term, match, kind }, { onConflict: "term" });
        if (error) throw new Error("upsert failed");
        return { result: true, targetId: term, payload: { match, kind } };
      },
    });
    return opsSuccess("Saved. New clubs and renames are checked against it at once.");
  } catch (error) {
    return opsFailure(error);
  }
}

export async function removeClubTermAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const term = normalizeClubTerm(formData.get("term"));
  if (!term) return { status: "error", message: "That term could not be found. Reload the page." };
  try {
    await runAdminMutation({
      action: "remove_club_blocked_term",
      targetTable: "club_blocked_terms",
      revalidatePaths: PATHS,
      intent: { targetId: term, payload: {} },
      mutate: async ({ supabase }) => {
        const { error } = await untypedClient(supabase).from("club_blocked_terms").delete().eq("term", term);
        if (error) throw new Error("delete failed");
        return { result: true, targetId: term, payload: { removed: true } };
      },
    });
    return opsSuccess("Removed.");
  } catch (error) {
    return opsFailure(error);
  }
}
