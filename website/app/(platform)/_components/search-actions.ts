"use server";

import { getSessionUser } from "@/lib/auth/session";
import { normalizeSearchQuery, searchMyData, type SearchResponse } from "@/lib/search/search-data";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type SearchActionResult = SearchResponse & { message: string | null };

const none = (message: string | null): SearchActionResult => ({ results: [], failed: [], message });

/** Search the signed-in person's own activities, exercises and planned sessions by name. */
export async function searchMyDataAction(raw: string): Promise<SearchActionResult> {
  const query = normalizeSearchQuery(raw);
  if (!query) return none(null);
  const user = await getSessionUser();
  if (!user) return none("Sign in to search your data.");
  const limit = await checkRateLimit(RATE_LIMITS.search, user.id);
  if (!limit.allowed) return none(`Too many searches. Wait ${limit.retryAfterSeconds} seconds.`);
  const response = await searchMyData((await createSupabaseServerClient()) as never, user.id, query);
  return { ...response, message: null };
}
