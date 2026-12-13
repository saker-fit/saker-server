import { DERIVED_SNAPSHOT_MAX_AGE_MS, isDerivedPerformanceSnapshotEnabled } from "./feature";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { readAllRowsResponse } from "../data/pagination.ts";
import type { User } from "@supabase/supabase-js";

import {
  loadActivityHistoryData,
  normalizeActivityHistoryFilters,
  type ActivityHistoryPlanStats,
} from "@/lib/activities/activity-history-data";
import {
  addDaysToDateString,
  getDateStringInTimeZone,
  getCurrentDateString,
  getPlanWeekday,
} from "@/lib/plans/planDates";
import { buildPerformanceScoring } from "@/lib/performance/scoring";
import type { PerformancePageData } from "@/lib/performance/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type SupabaseLikeClient = {
  from: (table: string) => any;
  rpc?: (functionName: string, args?: Record<string, unknown>) => any;
};

type WeightLogRow = {
  weight_kg?: number | null;
};

type PerformanceProfileRow = {
  manual_goals?: string | null;
};

type ExclusionRow = {
  source_type?: string | null;
  source_id?: string | number | null;
  restored_at?: string | null;
};

type RecoveryRow = {
  scheduled_date?: string | null;
  is_completed?: boolean | null;
};

type PlannedWorkoutRow = {
  id?: string | number | null;
  scheduled_date?: string | null;
  is_completed?: boolean | null;
  is_skipped?: boolean | null;
  completed_workout_id?: string | number | null;
  completed_health_activity_id?: string | number | null;
};

type ArenaSummaryRow = {
  id?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
  duration_seconds?: number | null;
  distance_meters?: number | null;
  avg_hr_bpm?: number | null;
  avg_speed_mps?: number | null;
  activity_type?: string | null;
  title?: string | null;
  notes?: string | null;
  deleted_at?: string | null;
  hidden_at?: string | null;
  is_test_activity?: boolean | null;
  edited_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

type ArenaResultRow = {
  id?: string | null;
  recorded_at?: string | null;
  finish_time_ms?: number | null;
  distance_meters?: number | null;
  status?: string | null;
  session_summary_id?: string | null;
  metadata?: Record<string, unknown> | null;
};

type DerivedSnapshotPayload = {
  attributes?: Array<{
    attribute_key?: string;
    score?: number | null;
    delta_90d?: number | null;
    confidence?: string;
    strongest_area?: string | null;
    limiter?: string | null;
    evidence_count?: number | null;
    as_of_date?: string | null;
    scoring_version?: string | null;
    calculated_at?: string | null;
  }>;
  records?: Array<{
    scope?: string;
    discipline?: string;
    record_key?: string;
    label?: string;
    raw_value?: number | null;
    display_value?: string;
    unit?: string;
    achieved_at?: string;
    evidence_class?: string;
    near_record?: boolean | null;
  }>;
  trial?: {
    week_start?: string;
    template_key?: string;
    title?: string;
    description?: string;
    metric_label?: string;
    unit?: string;
    baseline_value?: number | null;
    target_value?: number | null;
    current_value?: number | null;
    progress?: number | null;
    status?: string;
    contribution_capped?: boolean | null;
    calculated_at?: string | null;
  } | null;
};

const derivedAttributeMetadata = {
  speed: {
    label: "Speed",
    description: "Mile, 5K, short-effort, and pace-duration performance.",
  },
  stamina: {
    label: "Stamina",
    description: "Long-run capacity, aerobic volume, and heart-rate durability.",
  },
  strength: {
    label: "Strength",
    description: "Estimated strength across squat, hinge, push, and pull.",
  },
  power: {
    label: "Power",
    description: "Short-duration running output and explicitly tagged explosive lifting.",
  },
  work_capacity: {
    label: "Work Capacity",
    description: "Training density, repeated efforts, and hybrid-session output.",
  },
  discipline: {
    label: "Discipline",
    description: "Plan adherence and planned recovery without rewarding excess volume.",
  },
} as const;

function exclusionActivityId(row: ExclusionRow) {
  if (row.source_id == null) return null;
  const sourceId = String(row.source_id);
  if (row.source_type === "health_activity") return `health:${sourceId}`;
  if (row.source_type === "logged_workout") return `logged-workout:${sourceId}`;
  if (row.source_type === "saker_workout") return `workout:${sourceId}`;
  if (row.source_type === "arena_summary") return `arena:${sourceId}`;
  if (row.source_type === "official_arena") {
    return `arena-result:${sourceId}`;
  }
  return null;
}

async function loadLatestBodyweight(input: {
  client: SupabaseLikeClient;
  userId: string;
}) {
  const response = await input.client
    .from("weight_logs")
    .select("weight_kg")
    .eq("user_id", input.userId)
    .order("logged_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (response.error) return null;
  const row = response.data as WeightLogRow | null;
  return typeof row?.weight_kg === "number" && row.weight_kg > 0
    ? row.weight_kg
    : null;
}

async function loadPerformanceGoal(input: {
  client: SupabaseLikeClient;
  userId: string;
}) {
  const response = await input.client
    .from("user_profiles")
    .select("manual_goals")
    .eq("id", input.userId)
    .limit(1)
    .maybeSingle();
  if (response.error) return null;
  const row = response.data as PerformanceProfileRow | null;
  return typeof row?.manual_goals === "string" && row.manual_goals.trim()
    ? row.manual_goals.trim()
    : null;
}

async function loadPerformanceExclusions(input: {
  client: SupabaseLikeClient;
  userId: string;
}) {
  const response = await readAllRowsResponse(() => input.client
    .from("activity_performance_exclusions")
    .select("source_type, source_id, restored_at")
    .eq("user_id", input.userId)
    .order("id", { ascending: true }));
  if (response.error) throw new Error('Performance eligibility could not be loaded. Please try again.');
  return ((response.data ?? []) as ExclusionRow[])
    .filter((row) => row.restored_at == null)
    .map(exclusionActivityId)
    .filter((value): value is string => value != null);
}

async function loadRecoveryRows(input: {
  client: SupabaseLikeClient;
  userId: string;
}) {
  const response = await readAllRowsResponse(() => input.client
    .from("planned_recovery_sessions")
    .select("scheduled_date, is_completed")
    .eq("user_id", input.userId)
    .order("scheduled_date", { ascending: false })
    .order("id", { ascending: true }));
  if (response.error) return [];
  return (response.data ?? []) as RecoveryRow[];
}

async function loadPlannedWorkoutRows(input: {
  client: SupabaseLikeClient;
  userId: string;
  startDate: string;
  endDate: string;
}) {
  const response = await readAllRowsResponse(() => input.client
    .from("planned_workouts")
    .select(
      "id, scheduled_date, is_completed, is_skipped, completed_workout_id, completed_health_activity_id",
    )
    .eq("user_id", input.userId)
    .eq("is_current", true)
    .gte("scheduled_date", input.startDate)
    .lte("scheduled_date", input.endDate)
    .order("scheduled_date", { ascending: true })
    .order("id", { ascending: true }));
  if (response.error) return [];
  return (response.data ?? []) as PlannedWorkoutRow[];
}

function planStatsForWindow(input: {
  rows: PlannedWorkoutRow[];
  startDate: string;
  endDate: string;
}): ActivityHistoryPlanStats {
  const rows = input.rows.filter(
    (row) =>
      row.scheduled_date != null &&
      row.scheduled_date >= input.startDate &&
      row.scheduled_date <= input.endDate,
  );
  const completedCount = rows.filter(
    (row) =>
      row.is_completed === true ||
      row.completed_workout_id != null ||
      row.completed_health_activity_id != null,
  ).length;
  return {
    plannedCount: rows.length,
    completedCount,
    missedCount: Math.max(0, rows.length - completedCount),
    linkedActivityCount: rows.filter(
      (row) =>
        row.completed_workout_id != null ||
        row.completed_health_activity_id != null,
    ).length,
    adherencePercent:
      rows.length > 0 ? Math.round((completedCount / rows.length) * 100) : null,
    throughDate: input.endDate,
    source: rows.length > 0 ? "loaded" : "empty",
  };
}

async function loadDerivedSnapshot(client: SupabaseLikeClient) {
  if (!isDerivedPerformanceSnapshotEnabled()) return null;
  if (typeof client.rpc !== "function") return null;
  const response = await client.rpc("get_my_performance_snapshot", {
    p_range: "90d",
  });
  if (response.error || !response.data || typeof response.data !== "object") {
    return null;
  }
  return response.data as DerivedSnapshotPayload;
}

function arenaModality(value: string | null | undefined) {
  const text = value?.toLowerCase() ?? "";
  if (text.includes("run") || text.includes("treadmill")) return "run" as const;
  if (text.includes("walk")) return "walk" as const;
  if (text.includes("bike") || text.includes("cycling")) return "bike" as const;
  return "other" as const;
}

async function loadArenaPerformanceActivities(input: {
  client: SupabaseLikeClient;
  userId: string;
  timezone: string;
}) {
  const [summariesResponse, resultsResponse] = await Promise.all([
    readAllRowsResponse(() => input.client
      .from("arena_session_summaries")
      .select("id, started_at, ended_at, duration_seconds, distance_meters, avg_hr_bpm, avg_speed_mps, activity_type, title, notes, deleted_at, hidden_at, is_test_activity, edited_at, metadata")
      .eq("user_id", input.userId)
      .order("id", { ascending: true })),
    readAllRowsResponse(() => input.client
      .from("arena_event_results")
      .select("id, recorded_at, finish_time_ms, distance_meters, status, session_summary_id, metadata")
      .eq("user_id", input.userId)
      .order("id", { ascending: true })),
  ]);
  const summaries = summariesResponse.error
    ? []
    : (summariesResponse.data ?? []) as ArenaSummaryRow[];
  const results = resultsResponse.error
    ? []
    : (resultsResponse.data ?? []) as ArenaResultRow[];
  const summariesById = new Map(
    summaries
      .filter((row) => row.id)
      .map((row) => [String(row.id), row]),
  );
  const officialSummaryIds = new Set(
    results
      .map((row) => row.session_summary_id)
      .filter((value): value is string => Boolean(value)),
  );
  const activities: PerformancePageData["activities"] = [];

  for (const result of results) {
    if (
      !result.id ||
      result.status !== "finished" ||
      !result.recorded_at
    ) {
      continue;
    }
    const summary = result.session_summary_id
      ? summariesById.get(result.session_summary_id)
      : null;
    if (
      summary?.deleted_at ||
      summary?.hidden_at ||
      summary?.is_test_activity
    ) {
      continue;
    }
    const durationSeconds =
      typeof result.finish_time_ms === "number" && result.finish_time_ms > 0
        ? result.finish_time_ms / 1000
        : summary?.duration_seconds ?? null;
    const distanceMeters =
      result.distance_meters ?? summary?.distance_meters ?? null;
    const modality = arenaModality(
      summary?.activity_type ??
      String(result.metadata?.device_role ?? ""),
    );
    activities.push({
      id: `arena-result:${result.id}`,
      source: "health_activity",
      date: getDateStringInTimeZone(
        new Date(result.recorded_at),
        input.timezone,
      ),
      completedAt: new Date(result.recorded_at).toISOString(),
      title: summary?.title ?? "Official Arena result",
      activityType: summary?.activity_type ?? modality,
      durationMinutes:
        durationSeconds != null ? durationSeconds / 60 : null,
      distanceMeters,
      caloriesKcal: null,
      avgHrBpm: summary?.avg_hr_bpm ?? null,
      maxHrBpm: null,
      elevationGainMeters: null,
      plannedWorkoutId: null,
      planSessionId: null,
      modality,
      linkedToPlan: false,
      performanceExcluded: false,
      calendarHref: `/activities?activity=arena-result:${result.id}`,
      strengthVolumeKg: null,
      completedSetCount: 0,
      linkedPlanTitle: null,
      planCandidates: [],
      details: {
        sourceLabel: "Official Arena result",
        startedAt: summary?.started_at ?? null,
        notes: summary?.notes ?? null,
        summary: {
          ...(summary?.metadata ?? {}),
          ...(result.metadata ?? {}),
          avg_speed_mps: summary?.avg_speed_mps ?? null,
        },
        executionData: { source: "official_arena" },
        exercises: [],
      },
    });
  }

  for (const summary of summaries) {
    if (
      !summary.id ||
      officialSummaryIds.has(summary.id) ||
      summary.deleted_at ||
      summary.hidden_at ||
      summary.is_test_activity
    ) {
      continue;
    }
    const completedAt = summary.ended_at ?? summary.started_at;
    if (!completedAt) continue;
    const modality = arenaModality(summary.activity_type);
    activities.push({
      id: `arena:${summary.id}`,
      source: "saker_workout",
      date: getDateStringInTimeZone(new Date(completedAt), input.timezone),
      completedAt: new Date(completedAt).toISOString(),
      title: summary.title ?? (isArenaEnabled() ? "Arena session" : "Saker session"),
      activityType: summary.activity_type ?? modality,
      durationMinutes:
        summary.duration_seconds != null
          ? summary.duration_seconds / 60
          : null,
      distanceMeters: summary.distance_meters ?? null,
      caloriesKcal: null,
      avgHrBpm: summary.avg_hr_bpm ?? null,
      maxHrBpm: null,
      elevationGainMeters: null,
      plannedWorkoutId: null,
      planSessionId: null,
      modality,
      linkedToPlan: false,
      performanceExcluded: false,
      calendarHref: `/activities?activity=arena:${summary.id}`,
      strengthVolumeKg: null,
      completedSetCount: 0,
      linkedPlanTitle: null,
      planCandidates: [],
      details: {
        sourceLabel: isArenaEnabled() ? "Saker Arena" : "Saker",
        startedAt: summary.started_at ?? null,
        notes: summary.notes ?? null,
        summary: {
          ...(summary.metadata ?? {}),
          avg_speed_mps: summary.avg_speed_mps ?? null,
        },
        executionData: summary.edited_at
          ? { source: "edited", edited_at: summary.edited_at }
          : { source: "saker_recorded" },
        exercises: [],
      },
    });
  }

  return activities;
}

export async function loadPerformancePageData(input: {
  user: User;
  client?: SupabaseLikeClient;
  now?: Date;
}): Promise<PerformancePageData> {
  const client = input.client ?? (await createSupabaseServerClient());
  const now = input.now ?? new Date();
  const utcToday = now.toISOString().slice(0, 10);
  const [
    history,
    bodyweightKg,
    selectedGoal,
    excludedActivityIds,
    recoveryRows,
    plannedWorkoutRows,
    derivedSnapshot,
  ] = await Promise.all([
    loadActivityHistoryData({
      user: input.user,
      client,
      now,
      filters: normalizeActivityHistoryFilters({
        range: "all",
        type: "all",
        source: "all",
        plan: "all",
      }),
    }),
    loadLatestBodyweight({
      client,
      userId: input.user.id,
    }),
    loadPerformanceGoal({
      client,
      userId: input.user.id,
    }),
    loadPerformanceExclusions({
      client,
      userId: input.user.id,
    }),
    loadRecoveryRows({
      client,
      userId: input.user.id,
    }),
    loadPlannedWorkoutRows({
      client,
      userId: input.user.id,
      startDate: addDaysToDateString(utcToday, -180),
      endDate: addDaysToDateString(utcToday, 1),
    }),
    loadDerivedSnapshot(client),
  ]);
  const today = getCurrentDateString({
    now,
    timeZone: history.profile.timezone,
  });
  const arenaActivities = await loadArenaPerformanceActivities({
    client,
    userId: input.user.id,
    timezone: history.profile.timezone,
  });
  const currentWindowStart = addDaysToDateString(today, -89);
  const adherenceThroughDate = addDaysToDateString(today, -1);
  const previousWindowStart = addDaysToDateString(today, -179);
  const previousWindowEnd = addDaysToDateString(today, -90);
  const currentPlanStats = planStatsForWindow({
    rows: plannedWorkoutRows,
    startDate: currentWindowStart,
    endDate: adherenceThroughDate,
  });
  const previousPlanStats = planStatsForWindow({
    rows: plannedWorkoutRows,
    startDate: previousWindowStart,
    endDate: previousWindowEnd,
  });
  const currentRecoveryRows = recoveryRows.filter(
    (row) =>
      row.scheduled_date != null &&
      row.scheduled_date >= currentWindowStart &&
      row.scheduled_date <= adherenceThroughDate,
  );
  const previousRecoveryRows = recoveryRows.filter(
    (row) =>
      row.scheduled_date != null &&
      row.scheduled_date >= previousWindowStart &&
      row.scheduled_date <= previousWindowEnd,
  );
  const trialWeekStart = addDaysToDateString(
    today,
    -getPlanWeekday(today),
  );
  const trialBaselineStart = addDaysToDateString(trialWeekStart, -28);
  const trialBaselineEnd = addDaysToDateString(trialWeekStart, -1);
  const trialCurrentPlanStats = planStatsForWindow({
    rows: plannedWorkoutRows,
    startDate: trialWeekStart,
    endDate: adherenceThroughDate,
  });
  const trialBaselinePlanStats = planStatsForWindow({
    rows: plannedWorkoutRows,
    startDate: trialBaselineStart,
    endDate: trialBaselineEnd,
  });
  const scoring = buildPerformanceScoring({
    activities: [...history.activities, ...arenaActivities],
    today,
    nowIso: now.toISOString(),
    distanceUnit: history.profile.distanceUnit,
    weightUnit: history.profile.weightUnit,
    bodyweightKg,
    selectedGoal,
    activeBlockName: history.activePlan.title,
    activeBlockStartedAt: history.activePlan.startDate,
    planStats: currentPlanStats,
    previousPlanStats,
    plannedRecoveryCount: currentRecoveryRows.length,
    completedRecoveryCount: currentRecoveryRows.filter(
      (row) => row.is_completed === true,
    ).length,
    previousPlannedRecoveryCount: previousRecoveryRows.length,
    previousCompletedRecoveryCount: previousRecoveryRows.filter(
      (row) => row.is_completed === true,
    ).length,
    trialPlanAdherence: {
      currentPercent: trialCurrentPlanStats.adherencePercent,
      baselinePercent: trialBaselinePlanStats.adherencePercent,
      baselinePlannedCount: trialBaselinePlanStats.plannedCount,
    },
    excludedActivityIds,
  });
  const metadata = input.user.user_metadata ?? {};
  const displayName =
    typeof metadata.display_name === "string" && metadata.display_name.trim()
      ? metadata.display_name.trim()
      : typeof metadata.name === "string" && metadata.name.trim()
        ? metadata.name.trim()
        : input.user.email?.split("@")[0] ?? "Saker athlete";

  const derivedAttributes = (derivedSnapshot?.attributes ?? [])
    .map((attribute) => {
      const key = attribute.attribute_key as keyof typeof derivedAttributeMetadata;
      const metadata = derivedAttributeMetadata[key];
      if (
        !metadata ||
        !["insufficient", "low", "medium", "high"].includes(
          attribute.confidence ?? "",
        )
      ) {
        return null;
      }
      return {
        key,
        label: metadata.label,
        description: metadata.description,
        score:
          typeof attribute.score === "number" ? attribute.score : null,
        delta90d:
          typeof attribute.delta_90d === "number"
            ? attribute.delta_90d
            : null,
        confidence: attribute.confidence as "insufficient" | "low" | "medium" | "high",
        strongestArea: attribute.strongest_area ?? null,
        limiter: attribute.limiter ?? null,
        evidenceCount: attribute.evidence_count ?? 0,
        updatedAt:
          attribute.calculated_at ??
          attribute.as_of_date ??
          now.toISOString(),
      };
    })
    .filter(
      (
        attribute,
      ): attribute is NonNullable<typeof attribute> => attribute != null,
    );
  // Only a complete, recent snapshot may replace the TypeScript scores.
  const derivedIsFresh = derivedAttributes.every((attribute) => {
    const calculated = Date.parse(attribute.updatedAt);
    return Number.isFinite(calculated) && now.getTime() - calculated <= DERIVED_SNAPSHOT_MAX_AGE_MS;
  });
  const useDerived = derivedAttributes.length === 6 && derivedIsFresh;
  const attributes = useDerived ? derivedAttributes : scoring.attributes;
  const derivedRecords = (derivedSnapshot?.records ?? [])
    .map((record, index) => {
      if (
        !["all_time", "current_block", "recent"].includes(record.scope ?? "") ||
        !["running", "strength", "hybrid"].includes(record.discipline ?? "") ||
        !["verified", "device", "saker_recorded", "manual", "edited"].includes(
          record.evidence_class ?? "",
        ) ||
        !record.label ||
        !record.display_value ||
        !record.achieved_at
      ) {
        return null;
      }
      return {
        id: `derived:${record.record_key ?? index}:${record.scope}`,
        scope: record.scope as "all_time" | "current_block" | "recent",
        discipline: record.discipline as "running" | "strength" | "hybrid",
        label: record.label,
        value: `${record.display_value}${record.unit ? ` ${record.unit}` : ""}`,
        rawValue: record.raw_value ?? 0,
        unit: record.unit ?? "",
        achievedAt: record.achieved_at,
        evidence: record.evidence_class as "verified" | "device" | "saker_recorded" | "manual" | "edited",
        sourceActivityId: null,
        nearRecord: record.near_record === true,
      };
    })
    .filter(
      (
        record,
      ): record is NonNullable<typeof record> => record != null,
    );
  const derivedTrial = derivedSnapshot?.trial;
  const derivedRecordKeys = new Set(
    derivedRecords.map(
      (record) =>
        `${record.scope}:${record.discipline}:${record.label.toLowerCase()}`,
    ),
  );
  const records = useDerived
    ? [
        ...derivedRecords,
        ...scoring.records.filter(
          (record) =>
            !derivedRecordKeys.has(
              `${record.scope}:${record.discipline}:${record.label.toLowerCase()}`,
            ),
        ),
      ].sort((left, right) =>
        right.achievedAt.localeCompare(left.achievedAt),
      )
    : scoring.records;
  const trial =
    useDerived &&
    derivedTrial?.week_start &&
    ["plan_adherence", "aerobic_consistency", "weak_pattern_exposure"].includes(
      derivedTrial.template_key ?? "",
    )
      ? {
          weekStart: derivedTrial.week_start,
          weekEnd: addDaysToDateString(derivedTrial.week_start, 6),
          templateKey:
            derivedTrial.template_key === "weak_pattern_exposure"
              ? "movement_exposure" as const
              : derivedTrial.template_key as "plan_adherence" | "aerobic_consistency",
          title: derivedTrial.title ?? "Saker Trial",
          description: derivedTrial.description ?? "Personal-progress Trial.",
          metricLabel: derivedTrial.metric_label ?? "Progress",
          currentValue: derivedTrial.current_value ?? 0,
          baselineValue: derivedTrial.baseline_value ?? null,
          targetValue: derivedTrial.target_value ?? null,
          progressPercent:
            typeof derivedTrial.progress === "number"
              ? Math.round(derivedTrial.progress * 100)
              : null,
          status:
            derivedTrial.status === "complete"
              ? "complete" as const
              : derivedTrial.status === "active"
                ? "active" as const
                : "establishing_baseline" as const,
          capped:
            derivedTrial.contribution_capped === true &&
            derivedTrial.target_value != null &&
            (derivedTrial.current_value ?? 0) > derivedTrial.target_value,
        }
      : scoring.trial;
  const sortedAttributes = attributes
    .filter((attribute) => attribute.score != null)
    .sort((left, right) => (left.score ?? 0) - (right.score ?? 0));
  const overview = useDerived
    ? {
        ...scoring.overview,
        recentImprovements: attributes
          .filter((attribute) => (attribute.delta90d ?? 0) > 0)
          .sort((left, right) => (right.delta90d ?? 0) - (left.delta90d ?? 0))
          .slice(0, 3),
        currentLimiter:
          sortedAttributes[0]?.limiter ??
          attributes.find((attribute) => attribute.confidence === "insufficient")
            ?.label ??
          null,
      }
    : scoring.overview;
  const hybrid = useDerived
    ? {
        ...scoring.hybrid,
        weakestAttribute: sortedAttributes[0]?.key ?? null,
      }
    : scoring.hybrid;
  const derivedVersion = derivedSnapshot?.attributes?.find(
    (attribute) => attribute.scoring_version,
  )?.scoring_version;

  return {
    generatedAt: now.toISOString(),
    scoringVersion:
      useDerived && derivedVersion ? derivedVersion : scoring.scoringVersion,
    source: useDerived
      ? "derived"
      : scoring.activities.length > 0
        ? "live"
        : "empty",
    profile: {
      displayName,
      timezone: history.profile.timezone,
      distanceUnit: history.profile.distanceUnit,
      weightUnit: history.profile.weightUnit,
    },
    overview,
    attributes,
    running: scoring.running,
    strength: scoring.strength,
    hybrid,
    records,
    trial,
    activities: scoring.activities,
    excludedActivityIds,
  };
}
