"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

/** Pause or resume every built-in AI request (the operator switch in the database). */
export async function setAiPausedAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const raw = formData.get("paused");
  if (raw !== "true" && raw !== "false") return { status: "error", message: "Choose whether to pause or resume." };
  const paused = raw === "true";
  try {
    await runAdminMutation({
      action: paused ? "pause_built_in_ai" : "resume_built_in_ai",
      targetTable: "private.ai_service_control",
      revalidatePaths: ["/ops"],
      intent: { targetId: "ai_service_control", payload: { paused } },
      mutate: async ({ supabase }) => {
        const { data, error } = await rpcNotInSnapshot(supabase, "admin_set_ai_paused", { p_paused: paused });
        if (error) throw new Error("switch failed");
        const confirmed = (data as { paused?: unknown } | null)?.paused === paused;
        if (!confirmed) throw new Error("switch not confirmed");
        return { result: paused, targetId: "ai_service_control", payload: { paused } };
      },
    });
    return opsSuccess(paused ? "Built-in AI is paused. Requests are refused until you turn it back on." : "Built-in AI is on again.");
  } catch (error) {
    return opsFailure(error);
  }
}
