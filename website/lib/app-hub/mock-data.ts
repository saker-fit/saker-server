import type { AppHubDashboardData } from "./types";
import {
  createAppHubQuickLaunchActions,
  createFreeRunCta,
  createOpenBuilderCta,
  createSuggestedWorkoutHref,
} from "@/lib/app-hub/cta";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";

function isoDate(offsetDays = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return date.toISOString();
}

export function getMockAppHubDashboardData(): AppHubDashboardData {
  const plannerObjective: AppHubDashboardData["plannerObjective"] = {
    id: "mock-run-001",
    title: "Aerobic base run",
    modality: "run",
    scheduledDate: isoDate(),
    dateLabel: "Today",
    dateRelation: "today",
    status: "planned",
    durationMinutes: 45,
    intensityLabel: "Zone 2",
    summaryLabel: "45 min steady",
    description:
      "Steady endurance work with room to add strides if legs feel fresh.",
    notes: "Steady endurance work with room to add strides if legs feel fresh.",
    source: "mock",
    cta: isArenaEnabled()
      ? createFreeRunCta("primary", "Enter Arena")
      : createOpenBuilderCta("primary"),
  };

  return {
    timeZone: "UTC",
    plannerObjective,
    plannerObjectives: [plannerObjective],
    plannerPreview: {
      today: {
        label: "Today",
        title: "Aerobic base run",
        count: 1,
        status: "planned",
        href: "/calendar",
      },
      tomorrow: {
        label: "Tomorrow",
        title: "Sweet spot ride",
        count: 1,
        status: "planned",
        href: "/calendar",
      },
      thisWeek: {
        label: "This week",
        title: "4 planned",
        count: 4,
        status: "planned",
        href: "/calendar",
      },
    },
    progressSnapshot: {
      cyclingMilesWeek: 62.4,
      runningMilesWeek: 18.7,
      strengthTonnageWeek: 18420,
      recentPrs: [
        {
          id: "mock-pr-squat",
          label: "Back squat volume",
          value: "5 x 5 @ 235 lb",
          achievedAt: isoDate(-3),
        },
        {
          id: "mock-pr-5k",
          label: "5K split",
          value: "21:48",
          achievedAt: isoDate(-6),
        },
      ],
      weeklyCompliancePercent: 83,
      source: "mock",
    },
    quickLaunchActions: createAppHubQuickLaunchActions(),
    suggestedWorkouts: [
      {
        id: "suggestion-tempo",
        title: "Tempo progression",
        modality: "run",
        durationMinutes: 38,
        href: createSuggestedWorkoutHref("run"),
        source: "mock",
      },
      {
        id: "suggestion-sweet-spot",
        title: "Sweet spot ride",
        modality: "bike",
        durationMinutes: 50,
        href: createSuggestedWorkoutHref("bike"),
        source: "mock",
      },
      {
        id: "suggestion-lift",
        title: "Lower body strength",
        modality: "strength",
        durationMinutes: 55,
        href: createSuggestedWorkoutHref("strength"),
        source: "mock",
      },
    ],
    recentActivities: [
      {
        id: "activity-1",
        title: "Easy run",
        modality: "run",
        completedAt: isoDate(-1),
        durationMinutes: 42,
        distanceMeters: 8047,
        visibility: "private",
      },
      {
        id: "activity-2",
        title: "Upper strength",
        modality: "strength",
        completedAt: isoDate(-2),
        durationMinutes: 58,
        distanceMeters: null,
        visibility: "private",
      },
      {
        id: "activity-3",
        title: "Endurance ride",
        modality: "bike",
        completedAt: isoDate(-4),
        durationMinutes: 74,
        distanceMeters: 38624,
        visibility: "private",
      },
    ],
    friendPresence: [],
    privacy: {
      activityVisibility: "private",
      arenaPresenceVisible: false,
      source: "default",
    },
  };
}
