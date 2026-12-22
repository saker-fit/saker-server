"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { runAdminMutation } from "@/lib/admin/mutate";
import { adminConsoleRpcsInstalled, NEEDS_CONSOLE_UPDATE } from "@/lib/admin/console-rpc";
import { MEDAL_KEY_RE } from "@/lib/admin/medals";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

/** Pull a medal (hide its art) or send it back to the worker for new art. */
export async function medalAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const key = String(formData.get("medal_key") ?? "");
  const action = String(formData.get("medal_action") ?? "");
  if (!MEDAL_KEY_RE.test(key)) return { status: "error", message: "That medal could not be found. Reload the page." };
  if (action !== "pull" && action !== "regenerate") return { status: "error", message: "Choose pull or regenerate." };
  try {
    if (!(await adminConsoleRpcsInstalled())) return { status: "error", message: NEEDS_CONSOLE_UPDATE };
    await runAdminMutation({
      action: `medal_${action}`,
      targetTable: "race_medals",
      revalidatePaths: ["/ops/medals", "/ops"],
      intent: { targetId: key, payload: { action } },
      mutate: async ({ supabase }) => {
        const { error } = await rpcNotInSnapshot(supabase, "admin_medal_action", { p_medal_key: key, p_action: action });
        if (error) throw new Error("medal action failed");
        return { result: true, targetId: key, payload: { action } };
      },
    });
    return opsSuccess(action === "pull" ? "Pulled. The app stops showing this art and draws the placeholder." : "Queued again. The next medal worker run designs new art.");
  } catch (error) {
    return opsFailure(error);
  }
}
