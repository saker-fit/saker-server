"use server";

import { opsFailure, opsSuccess, type OpsActionState } from "@/app/ops/_components/action-state";
import { challengeTitle, newChallenge } from "@/lib/admin/challenges-model";
import { runAdminMutation } from "@/lib/admin/mutate";
import { untypedClient } from "@/lib/admin/word-filter";

const PATHS = ["/ops/challenges"];

export async function setChallengeActiveAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const id = String(formData.get("id") ?? "");
  const active = formData.get("active") === "true";
  if (!/^[a-z0-9_]{3,64}$/.test(id)) return { status: "error", message: "That challenge could not be found. Reload the page." };
  try {
    await runAdminMutation({
      action: active ? "challenge_on" : "challenge_off",
      targetTable: "challenges",
      revalidatePaths: PATHS,
      intent: { targetId: id, payload: { active } },
      mutate: async ({ supabase }) => {
        const { error } = await untypedClient(supabase).from("challenges").update({ active }).eq("id", id);
        if (error) throw new Error("update failed");
        return { result: true, targetId: id, payload: { active } };
      },
    });
    return opsSuccess(active ? "On. It shows in Challenges from now on." : "Off. It leaves the Challenges list; people's history is kept.");
  } catch (error) {
    return opsFailure(error);
  }
}

export async function addChallengeAction(_state: OpsActionState, formData: FormData): Promise<OpsActionState> {
  const challenge = newChallenge({ metric: formData.get("metric"), sport: formData.get("sport"), target: formData.get("target") });
  if (!challenge) return { status: "error", message: "Enter a target that fits the challenge: km for distance (up to 5,000), whole numbers otherwise." };
  try {
    const added = await runAdminMutation({
      action: "challenge_add",
      targetTable: "challenges",
      revalidatePaths: PATHS,
      intent: { targetId: challenge.id, payload: { metric: challenge.metric, sport: challenge.sport, target: challenge.target } },
      mutate: async ({ supabase }) => {
        const client = untypedClient(supabase);
        const { data: last } = await client.from("challenges").select("sort_order").order("sort_order", { ascending: false }).limit(1);
        const sortOrder = Number(last?.[0]?.sort_order ?? 0) + 10;
        const { data, error } = await client
          .from("challenges")
          .upsert({ ...challenge, cadence: "monthly", sort_order: sortOrder, active: true }, { onConflict: "id", ignoreDuplicates: true })
          .select("id");
        if (error) throw new Error("insert failed");
        return { result: (data ?? []).length > 0, targetId: challenge.id, payload: { added: (data ?? []).length > 0 } };
      },
    });
    return added
      ? opsSuccess(`Added "${challengeTitle(challenge)}". It shows in the app's Challenges right away.`)
      : { status: "error", message: "That challenge already exists. Switch it on below instead." };
  } catch (error) {
    return opsFailure(error);
  }
}
