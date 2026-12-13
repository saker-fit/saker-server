import { NextResponse } from "next/server";

import { getSakerAccountUser } from "@/lib/auth/saker-account";
import { startWorkoutSessionFromPlannedWorkout } from "@/lib/templates/materialization";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { MutationRequestError, requireMutationOrigin } from "@/lib/security/mutations";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();
  const user = getSakerAccountUser(authUser);

  if (!user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    requireMutationOrigin(request);
    const limit = await checkRateLimit(RATE_LIMITS.builderWrite, user.id);
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Wait a minute and try again." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(limit.retryAfterSeconds) } },
      );
    }
    const workoutSession = await startWorkoutSessionFromPlannedWorkout({
      client: supabase,
      userId: user.id,
      plannedWorkoutId: id,
    });

    return NextResponse.json({ workoutSession }, { headers: { "Cache-Control": "no-store" } });
  } catch (error: unknown) {
    if (error instanceof MutationRequestError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (error instanceof Error && error.message === "Planned workout not found.") {
      return NextResponse.json(
        { error: error.message },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    // Database errors can include table, constraint or query details.
    console.error("[planned-workouts/start] failed to start workout session");
    return NextResponse.json(
      { error: "Failed to start workout session." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
}
