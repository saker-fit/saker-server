"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { adminConsoleRpcsInstalled, NEEDS_CONSOLE_UPDATE } from "@/lib/admin/console-rpc";
import { runAdminMutation } from "@/lib/admin/mutate";
import { normalizeOrigin } from "@/lib/admin/servers";
import { rpcNotInSnapshot } from "@/lib/supabase/typed";

const PATHS = ["/ops/servers", "/ops"];

export async function setServerBlockedAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const origin = normalizeOrigin(formData.get("origin"));
  const blocked = formData.get("blocked") === "true";
  if (!origin) return { status: "error", message: "Enter the server's address, for example fit.example.com." };
  try {
    if (!(await adminConsoleRpcsInstalled())) return { status: "error", message: NEEDS_CONSOLE_UPDATE };
    await runAdminMutation({
      action: blocked ? "block_server" : "unblock_server",
      targetTable: "saker_fed.blocked_origins",
      revalidatePaths: PATHS,
      intent: { targetId: origin, payload: { blocked } },
      mutate: async ({ supabase }) => {
        const { data, error } = await rpcNotInSnapshot(supabase, "admin_set_server_blocked", { p_origin: origin, p_blocked: blocked });
        if (error) throw new Error("block failed");
        if ((data as { blocked?: unknown } | null)?.blocked !== blocked) throw new Error("block not confirmed");
        return { result: true, targetId: origin, payload: { blocked } };
      },
    });
    return opsSuccess(blocked ? `Blocked ${origin}. Nobody here can follow or be followed from it, and its posts are gone from feeds.` : `Unblocked ${origin}.`);
  } catch (error) {
    return opsFailure(error);
  }
}

export async function setFederationAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const key = String(formData.get("key") ?? "");
  const enabled = formData.get("enabled") === "true";
  if (key !== "enabled" && key !== "clubs_enabled") return { status: "error", message: "Choose a switch." };
  try {
    if (!(await adminConsoleRpcsInstalled())) return { status: "error", message: NEEDS_CONSOLE_UPDATE };
    await runAdminMutation({
      action: `federation_${key}_${enabled ? "on" : "off"}`,
      targetTable: "saker_fed.settings",
      revalidatePaths: PATHS,
      intent: { targetId: key, payload: { enabled } },
      mutate: async ({ supabase }) => {
        const { error } = await rpcNotInSnapshot(supabase, "admin_set_federation", { p_key: key, p_enabled: enabled });
        if (error) throw new Error("switch failed");
        return { result: true, targetId: key, payload: { enabled } };
      },
    });
    const what = key === "enabled" ? "Following across servers" : "Clubs across servers";
    return opsSuccess(`${what} is ${enabled ? "on" : "off"}.`);
  } catch (error) {
    return opsFailure(error);
  }
}
