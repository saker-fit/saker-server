import type { User } from "@supabase/supabase-js";

import type { AppUserSummary } from "@/lib/app-hub/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseLikeClient = {
  from: (table: string) => any;
};

export function resolveAppUserSummary(user: User): AppUserSummary {
  const metadata = user.user_metadata ?? {};
  const nameCandidates = [
    metadata.full_name,
    metadata.name,
    metadata.display_name,
    user.email?.split("@")[0],
  ];

  return {
    name:
      nameCandidates
        .find((value): value is string => typeof value === "string" && value.trim().length > 0)
        ?.trim() ?? "Saker athlete",
    email: user.email ?? null,
  };
}

export async function loadAppUserSummary(input: {
  user: User;
  client?: SupabaseLikeClient;
}): Promise<AppUserSummary> {
  const fallback = resolveAppUserSummary(input.user);
  const client = input.client ?? (await createSupabaseServerClient());
  const response = await client
    .from("user_profiles")
    .select("display_name, username, onboarding_completed_at")
    .eq("id", input.user.id)
    .maybeSingle();

  if (response.error || !response.data) {
    return fallback;
  }

  const displayName =
    typeof response.data.display_name === "string" ? response.data.display_name.trim() : "";
  const username = typeof response.data.username === "string" ? response.data.username.trim() : "";

  return {
    ...fallback,
    name: displayName || username || fallback.name,
    // Set by finishing setup in the app or at /onboarding.
    needsOnboarding: !response.data.onboarding_completed_at,
  };
}
