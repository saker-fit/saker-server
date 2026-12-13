"use server";

import { runAdminMutation } from "@/lib/admin/mutate";
import { generateShareToken } from "@/lib/share/token-generator";
import { parseShareTokenCreateForm } from "@/lib/validation/admin";

export async function createShareTokenAction(formData: FormData) {
  const values = parseShareTokenCreateForm(formData);

  await runAdminMutation({
    action: "create",
    targetTable: "event_share_tokens",
    revalidatePaths: ["/ops", "/ops/share-tokens"],
    mutate: async ({ supabase, adminUserId }) => {
      let token = "";
      let lastError: Error | null = null;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        token = generateShareToken();
        const { data, error } = await supabase
          .from("event_share_tokens")
          .insert({
            token,
            event_instance_id: values.event_instance_id,
            created_by_user_id: adminUserId,
            expires_at: values.expires_at,
          })
          .select("token")
          .single();

        if (!error) {
          return {
            result: data,
            targetId: token,
            payload: {
              event_instance_id: values.event_instance_id,
              expires_at: values.expires_at,
            },
          };
        }

        lastError = error;
      }

      throw lastError ?? new Error("Failed to generate a unique share token");
    },
  });
}

export async function revokeShareTokenAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");

  await runAdminMutation({
    action: "revoke",
    targetTable: "event_share_tokens",
    revalidatePaths: ["/ops", "/ops/share-tokens"],
    mutate: async ({ supabase }) => {
      const revokedAt = new Date().toISOString();
      const { data, error } = await supabase
        .from("event_share_tokens")
        .update({ revoked_at: revokedAt })
        .eq("token", token)
        .select("token")
        .single();

      if (error) throw error;

      return {
        result: data,
        targetId: token,
        payload: { revoked_at: revokedAt },
      };
    },
  });
}
