import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SakerActivitiesPage from "@/app/(platform)/activities/_components/SakerActivitiesPage";
import type { ActivityHistoryData, ActivityHistoryItem } from "@/lib/activities/activity-history-data";

const mocks = vi.hoisted(() => ({
  replace: vi.fn(),
  refresh: vi.fn(),
}));
let searchParams = new URLSearchParams();

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/activities",
  useRouter: () => ({
    replace: mocks.replace,
    refresh: mocks.refresh,
  }),
  useSearchParams: () => searchParams,
}));

vi.mock("@/app/(platform)/activities/actions", () => ({
  uploadFitActivityAction: vi.fn(async () => ({
    ok: true,
    message: "Run imported to your Saker account.",
    activityId: "health:run-2",
    activityDate: "2026-05-20",
    duplicate: false,
    planLinked: false,
  })),
  linkActivityToPlanAction: vi.fn(async () => ({
    ok: true,
    message: "Activity linked to the planned workout.",
    requiresConfirmation: false,
    plannedWorkoutId: "42",
  })),
  setActivityPerformanceExclusionAction: vi.fn(async () => ({
    ok: true,
    message: "Activity excluded from Performance.",
  })),
  updateHealthActivityAction: vi.fn(async () => ({ ok: true, message: "Activity saved." })),
  updateLoggedWorkoutAction: vi.fn(async () => ({ ok: true, message: "Activity saved." })),
}));

function makeActivity(overrides: Partial<ActivityHistoryItem> = {}): ActivityHistoryItem {
  return {
    id: "workout:1",
    source: "saker_workout",
    date: "2026-05-20",
    completedAt: "2026-05-20T15:00:00.000Z",
    title: "Tempo ride",
    activityType: "Cardio: Bike",
    durationMinutes: 60,
    distanceMeters: 10000,
    caloriesKcal: 320,
    avgHrBpm: 142,
    maxHrBpm: 168,
    elevationGainMeters: 120,
    plannedWorkoutId: null,
    planSessionId: null,
    modality: "bike",
    linkedToPlan: false,
    calendarHref: "/calendar?selected=2026-05-20&date=2026-05-20",
    strengthVolumeKg: null,
    completedSetCount: 0,
    linkedPlanTitle: null,
    planCandidates: [],
    details: {
      sourceLabel: "Saker workout",
      startedAt: "2026-05-20T14:00:00.000Z",
      notes: "Held steady.",
      summary: { calories: 320 },
      executionData: null,
      exercises: [],
    },
    ...overrides,
  };
}

function makeData(overrides: Partial<ActivityHistoryData> = {}): ActivityHistoryData {
  const activity = makeActivity();

  return {
    filters: {
      range: "90d",
      type: "all",
      source: "all",
      plan: "all",
      q: "",
      activity: null,
    },
    profile: {
      timezone: "America/Phoenix",
      distanceUnit: "mi",
      weightUnit: "lbs",
    },
    window: {
      today: "2026-05-20",
      startDate: "2026-02-20",
      endDate: "2026-05-20",
      lookbackDate: "2026-02-20",
      rangeDays: 90,
      label: "Last 90 days",
    },
    activePlan: {
      id: 10,
      title: "Race build",
      startDate: "2026-05-01",
      source: "active_plan",
    },
    planStats: {
      plannedCount: 3,
      completedCount: 2,
      missedCount: 1,
      linkedActivityCount: 0,
      adherencePercent: 67,
      throughDate: "2026-05-19",
      source: "loaded",
    },
    activities: [activity],
    selectedActivity: activity,
    metrics: {
      totalActivities: 1,
      activeDays: 1,
      durationMinutes: 60,
      distanceMeters: 10000,
      runDistanceMeters: 0,
      bikeDistanceMeters: 10000,
      elevationGainMeters: 120,
      strengthVolumeKg: null,
      linkedActivities: 0,
      unlinkedActivities: 1,
      activeDaysPerWeek: 0.1,
    },
    averages: {
      weekly: {
        activities: 0.1,
        durationMinutes: 4.7,
        distanceMeters: 778,
        elevationGainMeters: 9.3,
        strengthVolumeKg: 0,
      },
      monthly: {
        activities: 0.3,
        durationMinutes: 20,
        distanceMeters: 3333,
        elevationGainMeters: 40,
        strengthVolumeKg: 0,
      },
      averageHeartRateBpm: 142,
      runPaceSecondsPerUnit: null,
      bikeSpeedPerHour: 6.2,
    },
    sourceStatus: {
      sakerWorkouts: "loaded",
      loggedWorkouts: "empty",
      healthActivities: "empty",
      activePlan: "loaded",
      plannedWorkouts: "loaded",
    },
    ...overrides,
  };
}

describe("activities page", () => {
  beforeEach(() => {
    searchParams = new URLSearchParams();
    mocks.replace.mockReset();
    mocks.refresh.mockReset();
    document.querySelectorAll("#platform-top-nav-actions").forEach((element) => element.remove());
    const topNavActions = document.createElement("div");
    topNavActions.id = "platform-top-nav-actions";
    document.body.appendChild(topNavActions);
  });

  it("renders summary, filters, timeline, and selected activity detail", () => {
    render(<SakerActivitiesPage data={makeData()} />);

    expect(screen.getByRole("heading", { name: /^activities$/i })).toBeInTheDocument();
    expect(screen.getByText(/review completed training/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Tempo ride/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Held steady/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /calendar context/i })).toHaveAttribute(
      "href",
      "/calendar?selected=2026-05-20&date=2026-05-20",
    );
    // Arena is hidden by default, so Saker cardio sessions are labelled "Saker".
    expect(screen.getAllByText("Saker").length).toBeGreaterThan(0);
    expect(screen.queryByText("Arena")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /training averages/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /export json/i })).not.toBeInTheDocument();
    expect(screen.getByText(/67% adherence/i)).toBeInTheDocument();
    expect(screen.queryByText(/Saker Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Logged Empty/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Health Empty/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Plan Loaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Activity data is partially unavailable/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /import a fit activity/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^import$/i }));
    expect(screen.getByRole("dialog", { name: /import a fit activity/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/fit activity file/i)).toHaveAttribute(
      "accept",
      expect.stringContaining(".fit"),
    );
    expect(screen.getByRole("button", { name: /import activity/i })).toBeInTheDocument();
  });

  it("updates URL-backed filters", () => {
    render(<SakerActivitiesPage data={makeData()} />);

    fireEvent.click(screen.getByRole("button", { name: "30D" }));
    expect(mocks.replace).toHaveBeenCalledWith("/activities?range=30d", { scroll: false });

    fireEvent.change(screen.getByLabelText("Plan"), { target: { value: "linked" } });
    expect(mocks.replace).toHaveBeenCalledWith("/activities?plan=linked", { scroll: false });

    const searchInput = screen.getByPlaceholderText(/title, type, notes, exercise/i);
    fireEvent.change(searchInput, { target: { value: "bench" } });
    fireEvent.submit(searchInput.closest("form") as HTMLFormElement);
    expect(mocks.replace).toHaveBeenCalledWith("/activities?q=bench", { scroll: false });
  });

  it("renders the off-plan empty state", () => {
    render(
      <SakerActivitiesPage
        data={makeData({
          activePlan: {
            id: null,
            title: "No active plan",
            startDate: null,
            source: "empty",
          },
          planStats: {
            plannedCount: 0,
            completedCount: 0,
            missedCount: 0,
            linkedActivityCount: 0,
            adherencePercent: null,
            throughDate: "2026-05-19",
            source: "empty",
          },
          activities: [],
          selectedActivity: null,
          metrics: {
            totalActivities: 0,
            activeDays: 0,
            durationMinutes: 0,
            distanceMeters: 0,
            runDistanceMeters: 0,
            bikeDistanceMeters: 0,
            elevationGainMeters: 0,
            strengthVolumeKg: null,
            linkedActivities: 0,
            unlinkedActivities: 0,
            activeDaysPerWeek: null,
          },
        })}
      />,
    );

    expect(screen.getByRole("heading", { name: /no activities found/i })).toBeInTheDocument();
    const builderLink = screen.getByRole("link", { name: /builder/i });
    expect(builderLink).toHaveAttribute("href", "/builder");
    expect(builderLink).toHaveClass("bg-blue-500", "text-white");
    expect(builderLink).not.toHaveClass("bg-white");
    expect(screen.getByRole("link", { name: /calendar/i })).toHaveAttribute("href", "/calendar");
    expect(screen.queryByRole("link", { name: /arena/i })).not.toBeInTheDocument();
  });

  it("offers Arena from the off-plan empty state only when Arena is enabled", () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
    try {
      render(
        <SakerActivitiesPage
          data={makeData({
            activePlan: { id: null, title: "No active plan", startDate: null, source: "empty" },
            activities: [],
            selectedActivity: null,
          })}
        />,
      );

      expect(screen.getByRole("link", { name: /arena/i })).toHaveAttribute("href", "/arena");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("renders a compact warning when activity sources fail", () => {
    render(
      <SakerActivitiesPage
        data={makeData({
          sourceStatus: {
            sakerWorkouts: "loaded",
            loggedWorkouts: "error",
            healthActivities: "empty",
            activePlan: "loaded",
            plannedWorkouts: "loaded",
          },
        })}
      />,
    );

    expect(screen.getByText(/Activity data is partially unavailable/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Logged workouts/i).length).toBeGreaterThan(0);
  });

  it("renders selected activity from URL state with mobile close affordance", () => {
    const strengthActivity = makeActivity({
      id: "logged-workout:lift-1",
      source: "logged_workout",
      date: "2026-05-19",
      completedAt: "2026-05-19T14:00:00.000Z",
      title: "Push lift",
      activityType: "strength",
      modality: "strength",
      linkedToPlan: true,
      plannedWorkoutId: 42,
      planSessionId: 501,
      strengthVolumeKg: 500,
      completedSetCount: 1,
      details: {
        sourceLabel: "Logged workout",
        startedAt: "2026-05-19T14:00:00.000Z",
        notes: null,
        summary: null,
        executionData: null,
        exercises: [
          {
            id: "bench",
            name: "Bench Press",
            notes: null,
            sets: [
              {
                setNumber: 1,
                reps: 5,
                weightKg: 100,
                rpe: 8,
                setType: "working",
                isCompleted: true,
                loggedAt: null,
                notes: null,
              },
            ],
          },
        ],
      },
    });

    render(
      <SakerActivitiesPage
        data={makeData({
          filters: {
            range: "90d",
            type: "all",
            source: "all",
            plan: "all",
            q: "",
            activity: "logged-workout:lift-1",
          },
          activities: [strengthActivity],
          selectedActivity: strengthActivity,
        })}
      />,
    );

    expect(screen.getAllByText(/Push lift/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Manual").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Bench Press/i).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /close activity detail/i })).toBeInTheDocument();
  });

  it("opens health activity editing only after Edit is selected", () => {
    const healthActivity = makeActivity({
      id: "health:run-1",
      source: "health_activity",
      title: "Easy run",
      activityType: "run",
      modality: "run",
      distanceMeters: 5000,
      avgHrBpm: null,
      maxHrBpm: 172,
      details: {
        sourceLabel: "Health activity",
        startedAt: "2026-05-20T14:00:00.000Z",
        notes: null,
        summary: null,
        executionData: null,
        exercises: [],
      },
    });

    render(
      <SakerActivitiesPage
        data={makeData({
          activities: [healthActivity],
          selectedActivity: healthActivity,
        })}
      />,
    );

    expect(screen.queryByRole("heading", { name: /edit activity/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^edit$/i }));
    expect(screen.getByRole("heading", { name: /edit activity/i })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Easy run")).toBeInTheDocument();
    expect(screen.getByLabelText(/Distance \(mi\)/i)).toHaveValue(3.11);
    expect(screen.getByRole("button", { name: /^save$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
  });

  it("warns before replacing a same-day plan link", () => {
    const activity = makeActivity({
      id: "health:900",
      source: "health_activity",
      title: "Morning run",
      activityType: "run",
      modality: "run",
      planCandidates: [
        {
          plannedWorkoutId: 42,
          date: "2026-05-20",
          title: "Easy endurance run",
          modality: "run",
          durationMinutes: 60,
          distanceMeters: 10000,
          linkedActivityId: "health:899",
          linkedActivityTitle: "Evening run",
          isLinkedToCurrentActivity: false,
          matchScore: 145,
        },
      ],
    });

    render(
      <SakerActivitiesPage
        data={makeData({
          activities: [activity],
          selectedActivity: activity,
        })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /link to plan/i }));

    expect(screen.getByRole("dialog", { name: /link activity to plan/i })).toBeInTheDocument();
    expect(screen.getAllByText(/already linked to evening run/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/are you sure/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /replace existing link/i })).toBeInTheDocument();
  });

  it("formats large strength values with thousands separators", () => {
    const activity = makeActivity({
      id: "logged-workout:55",
      source: "logged_workout",
      title: "Heavy strength",
      activityType: "strength",
      modality: "strength",
      strengthVolumeKg: 12345,
    });

    render(
      <SakerActivitiesPage
        data={makeData({
          activities: [activity],
          selectedActivity: activity,
        })}
      />,
    );

    expect(screen.getAllByText("27,216 lbs").length).toBeGreaterThan(0);
  });

  it("does not expose the removed raw-data export control", () => {
    render(<SakerActivitiesPage data={makeData()} />);
    expect(screen.queryByRole("button", { name: /export json/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/raw synced data/i)).not.toBeInTheDocument();
  });
});
