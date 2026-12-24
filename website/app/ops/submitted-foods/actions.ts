"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";

const PATHS = ["/ops/submitted-foods", "/ops"];
const CHANGED = "Nothing changed: this food was already decided, or the person sent new numbers. Reload to see it.";

/**
 * Approve or decline one submitted food. Either runs only while the food still
 * waits and is the version shown on the page (`last_synced`), so numbers the
 * person changed in the meantime are never approved unseen.
 */
export async function decideSubmittedFoodAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const barcode = String(formData.get("barcode") ?? "");
  const version = String(formData.get("last_synced") ?? "");
  const decision = String(formData.get("decision") ?? "");
  if (!barcode || !Number.isFinite(Date.parse(version))) return { status: "error", message: "That food could not be found. Reload the page." };
  if (decision !== "approve" && decision !== "decline") return { status: "error", message: "Choose approve or decline." };

  try {
    const changed = await runAdminMutation({
      action: `submitted_food_${decision}`,
      targetTable: "food_cache",
      revalidatePaths: PATHS,
      intent: { targetId: barcode, payload: { decision } },
      mutate: async ({ supabase }) => {
        const table = supabase.from("food_cache");
        // Declining removes the shared entry only; the person keeps the food in
        // their own library. The audit log keeps what was removed.
        const { data, error } = await (decision === "approve" ? table.update({ is_verified: true }) : table.delete())
          .eq("barcode", barcode)
          .eq("last_synced", version)
          .eq("is_manual_contribution", true)
          .eq("is_verified", false)
          .eq("is_quarantined", false)
          .select("barcode, name, brand, calories_100g, protein_100g, carbs_100g, fat_100g, serving_size_g, serving_description");
        if (error) throw new Error("decision failed");
        return { result: (data ?? []).length, targetId: barcode, payload: { decision, foods: data ?? [] } };
      },
    });
    if (changed === 0) return { status: "error", message: CHANGED };
    return opsSuccess(
      decision === "approve"
        ? "Approved. Everyone who scans or searches for it sees these numbers."
        : "Declined. The person who sent it keeps it in their own foods.",
    );
  } catch (error) {
    return opsFailure(error);
  }
}
