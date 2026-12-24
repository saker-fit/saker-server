"use server";

import { checkRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { reportDiagnostic } from '@/lib/security/diagnostics';

import { createHash } from "node:crypto";

import { revalidatePath } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import {
  FIT_ACTIVITY_MAX_BYTES,
  FitActivityImportError,
  parseFitActivityBuffer,
  selectBestPlannedWorkoutMatch,
  type ParsedFitActivity,
  type PlannedWorkoutMatchCandidate,
} from "@/lib/activities/fit-import";
import {
  getDateStringInTimeZone,
  normalizeTimeZone,
} from "@/lib/plans/planDates";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { bigintId } from "@/lib/supabase/typed";

export type ActivityEditActionResult = {
  ok: boolean;
  message: string;
};

export type FitActivityUploadActionResult = {
  ok: boolean;
  message: string;
  activityId: string | null;
  activityDate: string | null;
  duplicate: boolean;
  planLinked: boolean;
};

export type ActivityPlanLinkActionResult = {
  ok: boolean;
  message: string;
  requiresConfirmation: boolean;
  plannedWorkoutId: string | null;
};

const activityEditInitialFailure: ActivityEditActionResult = {
  ok: false,
  message: "",
};

function failure(message: string): ActivityEditActionResult {
  return { ok: false, message };
}

function success(message: string): ActivityEditActionResult {
  return { ok: true, message };
}

function fitFailure(message: string): FitActivityUploadActionResult {
  return {
    ok: false,
    message,
    activityId: null,
    activityDate: null,
    duplicate: false,
    planLinked: false,
  };
}

function fitSuccess(input: {
  message: string;
  activityId?: number | string | null;
  activityDate?: string | null;
  duplicate?: boolean;
  planLinked?: boolean;
}): FitActivityUploadActionResult {
  return {
    ok: true,
    message: input.message,
    activityId:
      input.activityId == null ? null : `health:${input.activityId}`,
    activityDate: input.activityDate ?? null,
    duplicate: input.duplicate ?? false,
    planLinked: input.planLinked ?? false,
  };
}

function formText(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function nullableText(formData: FormData, key: string, maxLength: number) {
  const value = formText(formData, key);
  if (value.length > maxLength) {
    return { ok: false as const, value: null, message: "Activity text is too long." };
  }
  return { ok: true as const, value: value || null, message: "" };
}

function nullableNumber(input: {
  formData: FormData;
  key: string;
  label: string;
  min: number;
  max: number;
  integer?: boolean;
}) {
  const raw = formText(input.formData, input.key);
  if (!raw) {
    return { ok: true as const, value: null, message: "" };
  }

  const value = Number(raw);
  if (!Number.isFinite(value) || value < input.min || value > input.max) {
    return {
      ok: false as const,
      value: null,
      message: `${input.label} must be between ${input.min} and ${input.max}.`,
    };
  }

  return {
    ok: true as const,
    value: input.integer ? Math.round(value) : value,
    message: "",
  };
}

function normalizeHealthActivityId(value: string) {
  const id = value.startsWith("health:") ? value.slice("health:".length) : "";
  return /^[a-z0-9_-]{1,64}$/i.test(id) ? id : null;
}

function distanceMetersFromForm(formData: FormData) {
  const parsed = nullableNumber({
    formData,
    key: "distance",
    label: "Distance",
    min: 0,
    max: 1000,
  });
  if (!parsed.ok || parsed.value == null) {
    return parsed;
  }

  const unit = formText(formData, "distance_unit");
  const multiplier = unit === "mi" ? 1609.344 : unit === "km" ? 1000 : 1;
  return {
    ok: true as const,
    value: Math.round(parsed.value * multiplier * 10) / 10,
    message: "",
  };
}

function normalizeLoggedWorkoutId(value: string) {
  const id = value.startsWith("logged-workout:")
    ? value.slice("logged-workout:".length)
    : "";
  return /^[a-z0-9_-]{1,64}$/i.test(id) ? id : null;
}

function normalizeLinkableActivity(value: string) {
  const prefixes = [
    ["health:", "health_activity"],
    ["logged-workout:", "logged_workout"],
    ["workout:", "saker_workout"],
  ] as const;

  for (const [prefix, source] of prefixes) {
    if (!value.startsWith(prefix)) continue;
    const id = value.slice(prefix.length);
    if (!/^\d{1,19}$/.test(id)) return null;
    return { id, source };
  }

  return null;
}

function normalizePerformanceActivity(value: string) {
  const linkable = normalizeLinkableActivity(value);
  if (linkable) return linkable;
  const prefixes = [
    ["arena:", "arena_summary"],
    ["arena-result:", "official_arena"],
  ] as const;
  for (const [prefix, source] of prefixes) {
    if (!value.startsWith(prefix)) continue;
    const id = value.slice(prefix.length);
    if (!/^[a-z0-9_-]{1,128}$/i.test(id)) return null;
    return { id, source };
  }
  return null;
}

function revalidateActivitySurfaces() {
  revalidatePath("/activities");
  revalidatePath("/calendar");
  revalidatePath("/dashboard");
  revalidatePath("/builder");
  revalidatePath("/performance");
}

export async function setActivityPerformanceExclusionAction(
  _: ActivityEditActionResult = activityEditInitialFailure,
  formData: FormData,
): Promise<ActivityEditActionResult> {
  const user = await getSessionUser();
  if (!user) {
    return failure("Sign in again to change Performance eligibility.");
  }

  const activity = normalizePerformanceActivity(formText(formData, "activity_id"));
  if (!activity) {
    return failure("This activity cannot be changed.");
  }

  const exclude = formText(formData, "excluded") === "true";
  const supabase = await createSupabaseServerClient();
  const now = new Date().toISOString();
  const response = exclude
    ? await supabase.from("activity_performance_exclusions").upsert(
        {
          user_id: user.id,
          source_type: activity.source,
          source_id: activity.id,
          excluded_at: now,
          restored_at: null,
          reason: "user",
          updated_at: now,
        },
        { onConflict: "user_id,source_type,source_id" },
      )
    : await supabase
        .from("activity_performance_exclusions")
        .update({ restored_at: now, updated_at: now })
        .eq("user_id", user.id)
        .eq("source_type", activity.source)
        .eq("source_id", activity.id);

  if (response.error) {
    reportDiagnostic('activities.performance', 'failed', response.error);
    return failure("Performance eligibility could not be changed. Please try again.");
  }

  revalidateActivitySurfaces();
  return success(
    exclude
      ? "Activity excluded from Performance."
      : "Activity restored to Performance.",
  );
}

export async function updateHealthActivityAction(
  previousState: ActivityEditActionResult = activityEditInitialFailure,
  formData: FormData,
): Promise<ActivityEditActionResult> {
  const user = await getSessionUser();
  if (!user) {
    return failure("Sign in again to edit this activity.");
  }

  const activityId = normalizeHealthActivityId(formText(formData, "activity_id"));
  if (!activityId) {
    return failure("Activity is missing.");
  }

  const name = nullableText(formData, "name", 120);
  const activityType = nullableText(formData, "activity_type", 60);
  if (!name.ok) return failure(name.message);
  if (!activityType.ok) return failure(activityType.message);
  if (!name.value) return failure("Activity name is required.");
  if (!activityType.value) return failure("Activity type is required.");

  const durationMinutes = nullableNumber({
    formData,
    key: "duration_minutes",
    label: "Duration",
    min: 0,
    max: 10080,
  });
  if (!durationMinutes.ok) return failure(durationMinutes.message);

  const distanceM = distanceMetersFromForm(formData);
  if (!distanceM.ok) return failure(distanceM.message);

  const calories = nullableNumber({
    formData,
    key: "calories",
    label: "Calories",
    min: 0,
    max: 50000,
    integer: true,
  });
  if (!calories.ok) return failure(calories.message);

  const avgHr = nullableNumber({
    formData,
    key: "avg_hr",
    label: "Average heart rate",
    min: 30,
    max: 240,
    integer: true,
  });
  if (!avgHr.ok) return failure(avgHr.message);

  const maxHr = nullableNumber({
    formData,
    key: "max_hr",
    label: "Max heart rate",
    min: 30,
    max: 240,
    integer: true,
  });
  if (!maxHr.ok) return failure(maxHr.message);

  if (avgHr.value != null && maxHr.value != null && avgHr.value > maxHr.value) {
    return failure("Average heart rate cannot be higher than max heart rate.");
  }
  const notes = nullableText(formData, "notes", 1000);
  if (!notes.ok) return failure(notes.message);

  const durationSeconds = durationMinutes.value == null
    ? null
    : Math.round(durationMinutes.value * 60);
  const now = new Date().toISOString();
  const payload = {
    ...(name.value ? { name: name.value } : {}),
    ...(activityType.value ? { activity_type: activityType.value } : {}),
    duration_seconds: durationSeconds,
    distance_m: distanceM.value,
    calories: calories.value,
    avg_hr: avgHr.value,
    max_hr: maxHr.value,
    manual_overrides: {
      source: "web_activity_edit",
      edited_at: now,
      duration_seconds: durationSeconds,
      distance_m: distanceM.value,
      calories: calories.value,
      avg_hr: avgHr.value,
      max_hr: maxHr.value,
      notes: notes.value,
    },
    updated_at: now,
  };

  const supabase = await createSupabaseServerClient();
  const response = await supabase
    .from("health_activities")
    .update(payload)
    .eq("id", bigintId(activityId))
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();

  if (response.error) {
    reportDiagnostic('activities.health_update', 'failed', response.error);
    return failure("Activity could not be saved. Please refresh and try again.");
  }

  if (!response.data) {
    return failure("Activity was not found.");
  }

  revalidatePath("/activities");
  revalidatePath("/calendar");
  revalidatePath("/dashboard");

  return success(previousState.ok ? "Activity saved again." : "Activity saved.");
}

export async function updateLoggedWorkoutAction(
  previousState: ActivityEditActionResult = activityEditInitialFailure,
  formData: FormData,
): Promise<ActivityEditActionResult> {
  const user = await getSessionUser();
  if (!user) {
    return failure("Sign in again to edit this activity.");
  }

  const activityId = normalizeLoggedWorkoutId(
    formText(formData, "activity_id"),
  );
  if (!activityId) return failure("Activity is missing.");

  const name = nullableText(formData, "name", 120);
  const notes = nullableText(formData, "notes", 1000);
  if (!name.ok) return failure(name.message);
  if (!notes.ok) return failure(notes.message);
  if (!name.value) return failure("Activity name is required.");

  const durationMinutes = nullableNumber({
    formData,
    key: "duration_minutes",
    label: "Duration",
    min: 0,
    max: 10080,
  });
  if (!durationMinutes.ok) return failure(durationMinutes.message);

  const response = await (await createSupabaseServerClient())
    .from("workouts")
    .update({
      name: name.value,
      notes: notes.value,
      duration_seconds:
        durationMinutes.value == null
          ? null
          : Math.round(durationMinutes.value * 60),
    })
    .eq("id", bigintId(activityId))
    .eq("user_id", user.id)
    .select("id")
    .maybeSingle();

  if (response.error) {
    reportDiagnostic('activities.workout_update', 'failed', response.error);
    return failure("Activity could not be saved. Please refresh and try again.");
  }
  if (!response.data) return failure("Activity was not found.");

  revalidateActivitySurfaces();
  return success(
    previousState.ok ? "Activity saved again." : "Activity saved.",
  );
}

export async function linkActivityToPlanAction(
  _: ActivityPlanLinkActionResult,
  formData: FormData,
): Promise<ActivityPlanLinkActionResult> {
  const user = await getSessionUser();
  if (!user) {
    return {
      ok: false,
      message: "Sign in again to change this plan link.",
      requiresConfirmation: false,
      plannedWorkoutId: null,
    };
  }

  const activity = normalizeLinkableActivity(
    formText(formData, "activity_id"),
  );
  if (!activity) {
    return {
      ok: false,
      message: "This activity cannot be linked.",
      requiresConfirmation: false,
      plannedWorkoutId: null,
    };
  }

  const rawPlanId = formText(formData, "planned_workout_id");
  const unlink = formText(formData, "intent") === "unlink";
  const plannedWorkoutId =
    !unlink && /^\d{1,19}$/.test(rawPlanId) ? rawPlanId : null;
  if (!unlink && !plannedWorkoutId) {
    return {
      ok: false,
      message: "Choose a planned workout.",
      requiresConfirmation: false,
      plannedWorkoutId: null,
    };
  }

  const response = await (await createSupabaseServerClient()).rpc(
    "link_completed_activity_to_plan",
    {
      p_activity_source: activity.source,
      p_activity_id: bigintId(activity.id),
      p_planned_workout_id: bigintId(plannedWorkoutId),
      p_allow_reassign:
        formText(formData, "allow_reassign") === "true",
    },
  );

  if (response.error) {
    reportDiagnostic('activities.plan_link', 'failed', response.error);
    return {
      ok: false,
      message: "The plan link could not be changed. Refresh and try again.",
      requiresConfirmation: false,
      plannedWorkoutId,
    };
  }

  const result =
    response.data && typeof response.data === "object"
      ? (response.data as Record<string, unknown>)
      : {};
  if (result.requires_confirmation === true) {
    return {
      ok: false,
      message: "That planned workout is already linked to another activity.",
      requiresConfirmation: true,
      plannedWorkoutId,
    };
  }

  revalidateActivitySurfaces();
  return {
    ok: true,
    message: unlink
      ? "Plan link removed."
      : "Activity linked to the planned workout.",
    requiresConfirmation: false,
    plannedWorkoutId,
  };
}

function revalidateImportedActivitySurfaces() {
  revalidateActivitySurfaces();
}

async function loadImportTimeZone(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
) {
  const response = await supabase
    .from("user_profiles")
    .select("timezone")
    .eq("id", userId)
    .maybeSingle();
  return normalizeTimeZone(response.data?.timezone) ?? "UTC";
}

async function loadActiveProgramId(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
) {
  const response = await supabase
    .from("training_programs")
    .select("id")
    .eq("user_id", userId)
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return response.data?.id ?? null;
}

async function autoLinkImportedActivity(input: {
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  userId: string;
  healthActivityId: number | string;
  activity: ParsedFitActivity;
  activityDate: string;
}) {
  const activeProgramId = await loadActiveProgramId(
    input.supabase,
    input.userId,
  );
  let query = input.supabase
    .from("planned_workouts")
    .select(
      "id, name, workout_type, duration_minutes, target_distance_m, builder_session_type_key, builder_session_type_label, session_snapshot, is_completed, is_skipped, completed_workout_id, completed_health_activity_id",
    )
    .eq("user_id", input.userId)
    .eq("scheduled_date", input.activityDate)
    .eq("is_current", true);

  if (activeProgramId != null) {
    query = query.eq("program_id", activeProgramId);
  }

  const response = await query
    .order("sort_order", { ascending: true })
    .limit(50);
  if (response.error) {
    reportDiagnostic('activities.fit_lookup', 'failed', response.error);
    return null;
  }

  const match = selectBestPlannedWorkoutMatch(
    input.activity,
    (response.data ?? []) as PlannedWorkoutMatchCandidate[],
  );
  if (match?.id == null) return null;

  const linkResponse = await input.supabase.rpc(
    "link_completed_activity_to_plan",
    {
      p_activity_source: "health_activity",
      p_activity_id: bigintId(input.healthActivityId),
      p_planned_workout_id: bigintId(match.id),
      p_allow_reassign: false,
    },
  );
  if (linkResponse.error) {
    reportDiagnostic('activities.fit_link', 'failed', linkResponse.error);
    return null;
  }
  if (
    linkResponse.data &&
    typeof linkResponse.data === "object" &&
    (linkResponse.data as Record<string, unknown>).requires_confirmation ===
      true
  ) {
    return null;
  }

  return {
    id: match.id,
    name:
      typeof match.name === "string" && match.name.trim()
        ? match.name.trim()
        : "planned workout",
  };
}

export async function uploadFitActivityAction(
  _: FitActivityUploadActionResult,
  formData: FormData,
): Promise<FitActivityUploadActionResult> {
  const user = await getSessionUser();
  if (!user) {
    return fitFailure("Sign in again to upload a FIT activity.");
  }

  const file = formData.get("fit_file");
  if (!(file instanceof File) || file.size === 0) {
    return fitFailure("Choose a FIT activity file to upload.");
  }
  if (!file.name.toLowerCase().endsWith(".fit")) {
    return fitFailure("Choose a file with the .fit extension.");
  }
  if (file.size > FIT_ACTIVITY_MAX_BYTES) {
    return fitFailure("FIT activity files must be 4 MB or smaller.");
  }

  if (!(await checkRateLimit(RATE_LIMITS.fitUpload, user.id)).allowed) {
    return fitFailure("That is a lot of files at once. Wait a minute and try again.");
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const fileHash = createHash("sha256").update(buffer).digest("hex");
  const supabase = await createSupabaseServerClient();
  const existingResponse = await supabase
    .from("health_activities")
    .select("id, name")
    .eq("user_id", user.id)
    .eq("fit_file_hash", fileHash)
    .maybeSingle();

  if (!existingResponse.error && existingResponse.data?.id != null) {
    revalidateImportedActivitySurfaces();
    return fitSuccess({
      activityId: existingResponse.data.id,
      duplicate: true,
      message: `${existingResponse.data.name || "This activity"} is already in your Saker account.`,
    });
  }

  let activity: ParsedFitActivity;
  try {
    activity = parseFitActivityBuffer(buffer, file.name);
  } catch (error) {
    if (error instanceof FitActivityImportError) {
      return fitFailure(error.message);
    }
    reportDiagnostic('activities.fit_decode', 'failed', error);
    return fitFailure("Saker could not read that FIT file. Export it again and retry.");
  }

  const uploadedAt = new Date().toISOString();
  const insertResponse = await supabase
    .from("health_activities")
    .insert({
      user_id: user.id,
      external_id: `fit:${fileHash}`,
      activity_type: activity.activityType,
      name: activity.name,
      start_time: activity.startTime,
      duration_seconds: activity.durationSeconds,
      distance_m: activity.distanceMeters,
      calories: activity.caloriesKcal,
      avg_hr: activity.avgHrBpm,
      max_hr: activity.maxHrBpm,
      source: "fit_upload",
      logged_at: uploadedAt,
      fit_file_hash: fileHash,
      summary: {
        ...activity.summary,
        uploaded_at: uploadedAt,
      },
    })
    .select("id")
    .single();

  if (insertResponse.error || insertResponse.data?.id == null) {
    if (insertResponse.error?.code === "23505") {
      revalidateImportedActivitySurfaces();
      return fitSuccess({
        duplicate: true,
        message: "This FIT activity is already in your Saker account.",
      });
    }
    reportDiagnostic('activities.fit_insert', 'failed', insertResponse.error);
    return fitFailure("The FIT activity could not be saved. Please retry.");
  }

  const timeZone = await loadImportTimeZone(supabase, user.id);
  const activityDate = getDateStringInTimeZone(
    new Date(activity.startTime),
    timeZone,
  );
  const linkedPlan = await autoLinkImportedActivity({
    supabase,
    userId: user.id,
    healthActivityId: insertResponse.data.id,
    activity,
    activityDate,
  });

  revalidateImportedActivitySurfaces();
  return fitSuccess({
    activityId: insertResponse.data.id,
    activityDate,
    planLinked: linkedPlan != null,
    message: linkedPlan
      ? `${activity.name} imported and linked to ${linkedPlan.name}.`
      : `${activity.name} imported to your Saker account.`,
  });
}
