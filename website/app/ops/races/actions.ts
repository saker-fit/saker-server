"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";
import { UUID_RE } from "@/lib/admin/races";

const PATHS = ["/ops/races", "/ops"];

/**
 * Approve, reject or merge one race a person added. Each runs only while the
 * race is still pending, so a second click or a second admin cannot undo a
 * decision by accident.
 */
export async function decideRaceAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const id = String(formData.get("race_id") ?? "");
  const decision = String(formData.get("decision") ?? "");
  const mergeInto = String(formData.get("merge_into") ?? "");
  if (!UUID_RE.test(id)) return { status: "error", message: "That race could not be found. Reload the page." };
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
          .is("duplicate_of_event_instance_id", null)
          .select("id");
        if (error) throw new Error("update failed");
        return { result: (data ?? []).length, targetId: id, payload: { decision, rows: (data ?? []).length } };
      },
    });
    if (changed === 0) return { status: "error", message: "Nothing changed: the race was already decided. Reload to see it." };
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
