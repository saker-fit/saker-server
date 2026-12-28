"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";
import { UUID_RE } from "@/lib/admin/races";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

const PATHS = ["/ops/races", "/ops"];

/**
 * Approve, reject or merge one race a person added. Each runs only while the
 * race is still pending, so a second click or a second admin cannot undo a
 * decision by accident, and only while it is unchanged since the page showed
 * it: the person who added it can still edit it while it waits.
 */
export async function decideRaceAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const id = String(formData.get("race_id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const reviewedAt = String(formData.get("reviewed_at") ?? "");
  const mergeInto = String(formData.get("merge_into") ?? "");
  if (!UUID_RE.test(id)) return { status: "error", message: "That race could not be found. Reload the page." };
  if (!reviewedAt || Number.isNaN(Date.parse(reviewedAt))) {
    return { status: "error", message: "Reload the page, check the race again, then decide." };
  }
  if (!["approve", "reject", "merge"].includes(decision)) return { status: "error", message: "Choose approve, reject or merge." };
  if (decision === "merge" && (!UUID_RE.test(mergeInto) || mergeInto === id)) {
    return { status: "error", message: "Choose the approved race it duplicates first." };
  }

  try {
    const changed = await runAdminMutation({
      action: `race_${decision}`,
      targetTable: "event_instances",
      revalidatePaths: PATHS,
      intent: { targetId: id, payload: decision === "merge" ? { decision, merge_into: mergeInto } : { decision } },
      mutate: async ({ supabase }) => {
        const update =
          decision === "approve"
            ? { approval_status: "approved", approved_at: new Date().toISOString() }
            : decision === "reject"
              ? { approval_status: "rejected", approved_at: null }
              : { duplicate_of_event_instance_id: mergeInto };
        // A merge leaves the race pending, so every decision also requires
        // that it was not merged in the meantime.
        const { data, error } = await supabase
          .from("event_instances")
          .update(update)
          .eq("id", id)
          .eq("approval_status", "pending")
          .eq("updated_at", reviewedAt)
          .is("duplicate_of_event_instance_id", null)
          .select("id");
        if (error) throw new Error("update failed");
        return { result: (data ?? []).length, targetId: id, payload: { decision, rows: (data ?? []).length } };
      },
    });
    if (changed === 0) return { status: "error", message: "Nothing changed: the race was edited or already decided. Reload the page and check it again." };
    return opsSuccess(
      decision === "approve"
        ? "Approved. Everyone can find it now, and its medal can be made."
        : decision === "reject"
          ? "Rejected. Only the person who added it still sees it."
          : "Merged. It now points at the approved race and stays private to its creator.",
    );
  } catch (error) {
    return opsFailure(error);
  }
}

const KIT_ANSWERS: Record<string, string> = {
  already_decided: "Nothing changed: this request was already decided. Reload to see it.",
  race_not_approved: "Approve the race itself first, above. Then approve its finish-line code.",
  race_has_kit: "This race already has an approved finish-line code from someone else.",
};

/** Approve or reject a request for a finish-line code, or close an approved one. The database checks its state again. */
export async function decideRaceDayKitAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const id = String(formData.get("kit_id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!UUID_RE.test(id)) return { status: "error", message: "That request could not be found. Reload the page." };
  if (!["approve", "reject", "close"].includes(decision)) return { status: "error", message: "Choose approve, reject or close." };
  try {
    const answer = await runAdminMutation({
      action: `race_day_kit_${decision}`,
      targetTable: "race_day_kits",
      revalidatePaths: PATHS,
      intent: { targetId: id, payload: { decision } },
      mutate: async ({ supabase }) => {
        const { data, error } = await rpcNotInSnapshot(supabase, "admin_decide_race_day_kit", { p_kit_id: id, p_decision: decision });
        if (error) throw new Error("decision failed");
        const row = (data ?? {}) as { result?: string; medals_queued?: number };
        const result = String(row.result ?? "");
        const medals = Number(row.medals_queued) || 0;
        return { result: { result, medals }, targetId: id, payload: { decision, result, medals_queued: medals } };
      },
    });
    if (answer.result !== "done") {
      return { status: "error", message: KIT_ANSWERS[answer.result] ?? "Nothing changed. Reload the page." };
    }
    if (decision === "reject") return opsSuccess("Rejected. The organizer can ask again with more details.");
    if (decision === "close") return opsSuccess("Closed. Nobody can claim a medal with this code any more.");
    return opsSuccess(
      answer.medals
        ? `Approved. The organizer sees the code in the app, and ${answer.medals} ${answer.medals === 1 ? "medal design was" : "medal designs were"} queued.`
        : "Approved. The organizer sees the code in the app. Its medals were already designed or queued.",
    );
  } catch (error) {
    return opsFailure(error);
  }
}
