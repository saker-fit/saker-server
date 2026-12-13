import { NextResponse } from "next/server";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { renderAthleteCardPng } from "@/lib/performance/athlete-card-png";
import { isPerformanceEnabled } from "@/lib/performance/feature";
import { loadPerformancePageData } from "@/lib/performance/performance-data";
import { MutationRequestError, readMutationJson } from "@/lib/security/mutations";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { isProgressionEnabled } from "@/lib/progression/feature";
import { loadAthleteCardProgression } from "@/lib/progression/progression-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const exportOptionsSchema = z
  .object({
    includeExactPerformances: z.boolean().default(false),
    includeHeartRate: z.boolean().default(false),
    includeBodyweight: z.boolean().default(false),
    includeLevel: z.boolean().default(true),
  })
  .strict();

export const runtime = "nodejs";

const noStore = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  if (!isPerformanceEnabled()) {
    return NextResponse.json(
      { message: "Performance is not available." },
      { status: 404 },
    );
  }
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { message: "Sign in to export your Athlete Card." },
      { status: 401, headers: noStore },
    );
  }
  let body: unknown;
  try {
    body = await readMutationJson(request, 1024);
  } catch (error) {
    return NextResponse.json(
      { message: error instanceof MutationRequestError ? error.message : "Invalid Athlete Card options." },
      { status: error instanceof MutationRequestError ? error.status : 400, headers: noStore },
    );
  }
  const parsed = exportOptionsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { message: "Invalid Athlete Card options." },
      { status: 400, headers: noStore },
    );
  }
  // Rendering the card loads full history and runs sharp, so limit how often
  // one account can request it.
  const limit = await checkRateLimit(RATE_LIMITS.athleteCard, user.id);
  if (!limit.allowed) {
    return NextResponse.json(
      { message: "Too many Athlete Card exports. Wait a minute and try again." },
      { status: 429, headers: { ...noStore, "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const client = await createSupabaseServerClient();
  // Level and title are additive: a database without progression renders the card as before.
  const [data, progression] = await Promise.all([
    loadPerformancePageData({ user, client }),
    // The emergency switch also keeps the level off the card.
    isProgressionEnabled() && parsed.data.includeLevel
      ? loadAthleteCardProgression(client).catch(() => null)
      : Promise.resolve(null),
  ]);
  const png = await renderAthleteCardPng(data, parsed.data, progression);
  return new Response(new Uint8Array(png), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, no-store",
      "Content-Disposition": 'attachment; filename="saker-athlete-card.png"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
