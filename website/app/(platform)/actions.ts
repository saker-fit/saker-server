"use server";

import { reportDiagnostic } from '@/lib/security/diagnostics';

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { buildSignedOutRedirectPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import type { ActivityVisibility } from "@/lib/app-hub/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type UpdatePrivacySettingsInput = {
  activityVisibility: ActivityVisibility;
  arenaPresenceVisible: boolean;
};

const activityVisibilityValues = new Set<ActivityVisibility>([
  "private",
  "friends",
  "followers",
  "public",
]);

function normalizeActivityVisibility(value: unknown): ActivityVisibility {
  return typeof value === "string" && activityVisibilityValues.has(value as ActivityVisibility)
    ? (value as ActivityVisibility)
    : "private";
}

export async function signOutAction() {
  const supabase = await createSupabaseServerClient({ signingOut: true });
  await supabase.auth.signOut({ scope: "local" });
  redirect(buildSignedOutRedirectPath("/"));
}

export async function updatePrivacySettingsAction(input: UpdatePrivacySettingsInput) {
  const user = await getSessionUser();
  if (!user) {
    return {
      ok: false,
      message: "Sign in again to update privacy settings.",
    };
  }

  const activityVisibility = normalizeActivityVisibility(input.activityVisibility);
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.from("user_privacy_settings").upsert(
    {
      user_id: user.id,
      activity_visibility: activityVisibility,
      arena_presence_visible: input.arenaPresenceVisible === true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );

  if (error) {
    reportDiagnostic('hub.privacy', 'failed', error);

    return {
      ok: false,
      message:
        "Privacy settings could not be saved. Please refresh and try again.",
    };
  }

  revalidatePath("/");
  revalidatePath("/dashboard");
  revalidatePath("/settings");
  revalidatePath("/calendar");
  revalidatePath("/activities");

  return { ok: true };
}
