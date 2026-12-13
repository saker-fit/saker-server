import type { User } from "@supabase/supabase-js";

type SupabaseUserWithAnonymousFlag = User & {
  is_anonymous?: boolean;
};

export function isSakerAccountUser(user: User | null | undefined): user is User {
  if (!user) {
    return false;
  }

  const candidate = user as SupabaseUserWithAnonymousFlag;
  return candidate.is_anonymous !== true && user.app_metadata?.provider !== "anonymous";
}

export function getSakerAccountUser(user: User | null | undefined) {
  return isSakerAccountUser(user) ? user : null;
}
