"use server";

import { checkRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { revalidatePath } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import {
  overlapsExisting,
  stravaActivityRow,
  validateStravaBatch,
} from "@/lib/imports/strava-activities";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type StravaBatchResult = {
  ok: boolean;
  message: string;
  imported: number;
  /** Already imported from Strava before. */
  alreadyImported: number;
  /** Already in Saker from the phone or a FIT file at the same time. */
  overlapping: number;
};

function failure(message: string): StravaBatchResult {
  return { ok: false, message, imported: 0, alreadyImported: 0, overlapping: 0 };
}

/**
 * Saves one batch of activities read from a Strava export in the browser.
 * Re-importing the same export adds nothing: rows are keyed by
 * `strava:<activity id>`, and a session that is already in Saker from another
 * source (started within three minutes) is left out.
 */
export async function importStravaBatchAction(input: unknown): Promise<StravaBatchResult> {
  const user = await getSessionUser();
  if (!user) return failure("Sign in again to import from Strava.");
  if (!(await checkRateLimit(RATE_LIMITS.stravaImport, user.id)).allowed)
    return failure("Too many batches at once. Wait a minute and retry.");

  const drafts = validateStravaBatch(input);
  if (typeof drafts === "string") return failure(drafts);

  const supabase = await createSupabaseServerClient();
  const starts = drafts.map((d) => Date.parse(d.startTime));
  const windowMs = 10 * 60 * 1000;
  const from = new Date(Math.min(...starts) - windowMs).toISOString();
  const to = new Date(Math.max(...starts) + windowMs).toISOString();

  // The API returns at most 1,000 rows per request, so page through the
  // window in a fixed order; a partial list would let duplicates through.
  const pageSize = 1000;
  const maxPages = 50;
  const existingRows: { external_id: unknown; start_time: unknown }[] = [];
  for (let page = 0; ; page++) {
    if (page >= maxPages) {
      return failure("Too many activities overlap this batch to check. Please contact support.");
    }
    const existing = await supabase
      .from("health_activities")
      .select("id, external_id, start_time")
      .eq("user_id", user.id)
      .gte("start_time", from)
      .lte("start_time", to)
      .order("start_time", { ascending: true })
      .order("id", { ascending: true })
      .range(page * pageSize, page * pageSize + pageSize - 1);
    if (existing.error) {
      reportDiagnostic("imports.strava_existing", "failed", existing.error);
      return failure("Saker could not check your existing activities. Please retry.");
    }
    const data = existing.data ?? [];
    existingRows.push(...data);
    if (data.length < pageSize) break;
  }

  const stravaIds = new Set<string>();
  const otherStarts: number[] = [];
  for (const row of existingRows) {
    const externalId = typeof row.external_id === "string" ? row.external_id : "";
    if (externalId.startsWith("strava:")) {
      stravaIds.add(externalId);
    } else if (typeof row.start_time === "string") {
      const ms = Date.parse(row.start_time);
      if (Number.isFinite(ms)) otherStarts.push(ms);
    }
  }

  let alreadyImported = 0;
  let overlapping = 0;
  const importedAt = new Date().toISOString();
  const rows: ReturnType<typeof stravaActivityRow>[] = [];
  for (const draft of drafts) {
    if (stravaIds.has(`strava:${draft.stravaId}`)) {
      alreadyImported++;
    } else if (overlapsExisting(draft, otherStarts)) {
      overlapping++;
    } else {
      rows.push(stravaActivityRow(user.id, draft, importedAt));
    }
  }

  let imported = 0;
  if (rows.length > 0) {
    const insert = await supabase
      .from("health_activities")
      .upsert(rows, { onConflict: "user_id,external_id", ignoreDuplicates: true })
      .select("id");
    if (insert.error) {
      reportDiagnostic("imports.strava_insert", "failed", insert.error);
      return failure("These activities could not be saved. Please retry.");
    }
    imported = insert.data?.length ?? 0;
    alreadyImported += rows.length - imported;
  }

  if (imported > 0) {
    for (const path of ["/activities", "/calendar", "/dashboard", "/performance", "/imports"]) {
      revalidatePath(path);
    }
  }
  return { ok: true, message: "", imported, alreadyImported, overlapping };
}
