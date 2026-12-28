import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DashboardLoadingSkeleton from "@/app/(platform)/_components/dashboard-loading-skeleton";
import DashboardPage from "@/app/(platform)/_components/dashboard-page";
import SakerAppShell from "@/app/(platform)/_components/saker-app-shell";
import { getMockAppHubDashboardData } from "@/lib/app-hub/mock-data";
import type { AppHubDashboardData } from "@/lib/app-hub/types";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

vi.mock("@/app/(platform)/actions", () => ({
  signOutAction: vi.fn(),
  updatePrivacySettingsAction: vi.fn(async () => ({ ok: true })),
}));

describe("app hub dashboard", () => {
  beforeEach(() => {
    // These cases cover Arena entry points, which are hidden by default.
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the mock Hub-1 dashboard with launch paths", () => {
    render(<DashboardPage data={getMockAppHubDashboardData()} />);

    expect(screen.getByRole("heading", { name: /aerobic base run/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /enter arena/i })).toHaveAttribute(
      "href",
      "/arena?mode=free_run",
    );
    expect(screen.getByRole("link", { name: /enter arena/i })).toHaveClass(
      "bg-blue-500",
      "text-white",
    );
    expect(screen.getByRole("link", { name: /free ride/i })).toHaveAttribute(
      "href",
      "/arena?mode=free_ride",
    );
    expect(screen.getByRole("link", { name: /open builder/i })).toHaveAttribute(
      "href",
      "/builder",
    );
    expect(screen.queryByRole("link", { name: /strength session/i })).not.toBeInTheDocument();
    expect(screen.getByText(/private by default/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /manage/i })).toHaveAttribute(
      "href",
      "/settings#privacy",
    );
    expect(screen.queryByRole("button", { name: /private/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("suggestion-run-profile")).toBeInTheDocument();
    expect(screen.getByTestId("suggestion-bike-blocks")).toBeInTheDocument();
    expect(screen.queryByTestId("suggestion-strength-bars")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /lower body strength/i })).not.toBeInTheDocument();
  });

  it("shows recent work at the time on the person's own clock", () => {
    const data = getMockAppHubDashboardData();
    data.timeZone = "America/New_York";
    data.recentActivities = [{ ...data.recentActivities[0]!, completedAt: "2026-12-07T00:05:00.000Z" }];
    render(<DashboardPage data={data} />);
    expect(screen.getByText(/^Dec 6, 7:05/)).toBeInTheDocument();
  });

  it("renders a planner empty state when no objective is available", () => {
    const plannerObjective: AppHubDashboardData["plannerObjective"] = {
      id: null,
      title: "No plan",
      modality: "unknown",
      scheduledDate: null,
      durationMinutes: null,
      intensityLabel: null,
      summaryLabel: null,
      description: null,
      notes: null,
      source: "empty",
      cta: {
        label: "Plan Today",
        href: "/builder",
        kind: "primary",
      },
    };
    const data: AppHubDashboardData = {
      ...getMockAppHubDashboardData(),
      recentActivities: [],
      suggestedWorkouts: [],
      plannerObjective,
      plannerObjectives: [plannerObjective],
    };

    render(<DashboardPage data={data} />);

    expect(screen.getByRole("heading", { name: /no session planned/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /plan today/i })).toHaveAttribute("href", "/builder");
    expect(
      screen
        .getAllByRole("link", { name: /free ride/i })
        .some((link) => link.getAttribute("href") === "/arena?mode=free_ride"),
    ).toBe(true);
    expect(screen.getByText(/suggested sessions will appear/i)).toBeInTheDocument();
    expect(screen.getByText(/no recent work/i)).toBeInTheDocument();
  });

  it("cycles through today's dashboard activities for Arena entry", () => {
    const morningRide: AppHubDashboardData["plannerObjective"] = {
      id: 501,
      title: "Morning ride",
      modality: "bike",
      scheduledDate: "2026-05-13",
      durationMinutes: 45,
      intensityLabel: null,
      summaryLabel: "45 min steady",
      description: "45 min steady",
      notes: null,
      source: "planned_workouts",
      cta: {
        label: "Enter Arena",
        href: "/arena?workoutId=501&date=2026-05-13",
        kind: "primary",
      },
    };
    const eveningRun: AppHubDashboardData["plannerObjective"] = {
      id: 502,
      title: "Evening run",
      modality: "run",
      scheduledDate: "2026-05-13",
      durationMinutes: 30,
      intensityLabel: null,
      summaryLabel: "30 min steady",
      description: "30 min steady",
      notes: null,
      source: "planned_workouts",
      cta: {
        label: "Enter Arena",
        href: "/arena?workoutId=502&date=2026-05-13",
        kind: "primary",
      },
    };
    const data: AppHubDashboardData = {
      ...getMockAppHubDashboardData(),
      plannerObjective: morningRide,
      plannerObjectives: [morningRide, eveningRun],
    };

    render(<DashboardPage data={data} />);

    expect(screen.getByRole("heading", { name: /morning ride/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /enter arena/i })).toHaveAttribute(
      "href",
      "/arena?workoutId=501&date=2026-05-13",
    );
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /next today's activity/i }));

    expect(screen.getByRole("heading", { name: /evening run/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /enter arena/i })).toHaveAttribute(
      "href",
      "/arena?workoutId=502&date=2026-05-13",
    );
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });

  it("labels tomorrow workouts accurately and confirms start early", () => {
    const tomorrowRide: AppHubDashboardData["plannerObjective"] = {
      id: 601,
      title: "Sweet spot ride",
      modality: "bike",
      scheduledDate: "2026-05-14",
      dateLabel: "Tomorrow",
      dateRelation: "tomorrow",
      status: "planned",
      durationMinutes: 60,
      intensityLabel: "Sweet spot",
      summaryLabel: "60 min steady",
      description: "60 min steady",
      notes: null,
      source: "planned_workouts",
      cta: {
        label: "Enter Arena",
        href: "/arena?workoutId=601&date=2026-05-14",
        kind: "primary",
      },
      previewCta: {
        label: "Preview",
        href: "/arena?workoutId=601&date=2026-05-14",
        kind: "secondary",
      },
      startEarlyCta: {
        label: "Start Early",
        href: "/arena?workoutId=601&date=2026-05-13",
        kind: "primary",
      },
    };
    const data: AppHubDashboardData = {
      ...getMockAppHubDashboardData(),
      plannerObjective: tomorrowRide,
      plannerObjectives: [tomorrowRide],
      plannerPreview: {
        today: {
          label: "Today",
          title: "No session",
          count: 0,
          status: "empty",
          href: "/calendar?date=2026-05-13&selected=2026-05-13",
        },
        tomorrow: {
          label: "Tomorrow",
          title: "Sweet spot ride",
          count: 1,
          status: "planned",
          href: "/calendar?date=2026-05-14&selected=2026-05-14",
        },
        thisWeek: {
          label: "This week",
          title: "1 planned",
          count: 1,
          status: "planned",
          href: "/calendar?date=2026-05-13",
        },
      },
    };

    render(<DashboardPage data={data} />);

    expect(screen.getByText("Next Up Tomorrow")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^preview$/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /start early/i }));

    expect(screen.getByRole("dialog", { name: /start early/i })).toBeInTheDocument();
    expect(screen.getByText(/scheduled for tomorrow/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /start now/i })).toHaveAttribute(
      "href",
      "/arena?workoutId=601&date=2026-05-13",
    );
    expect(screen.getByRole("link", { name: /keep scheduled date/i })).toHaveAttribute(
      "href",
      "/arena?workoutId=601&date=2026-05-14",
    );

    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    expect(screen.queryByRole("dialog", { name: /start early/i })).not.toBeInTheDocument();
  });

  it("renders active Arena friends with join links when presence is visible", () => {
    const data: AppHubDashboardData = {
      ...getMockAppHubDashboardData(),
      privacy: {
        activityVisibility: "private",
        arenaPresenceVisible: true,
        source: "settings",
      },
      friendPresence: [
        {
          userId: "friend-1",
          displayName: "Riley Runner",
          avatarUrl: null,
          arenaMode: "free_run",
          joinHref: "/arena?room=RUN42",
          roomName: "Tempo world",
          visibleSince: "2026-05-13T15:55:00.000Z",
        },
      ],
    };

    render(<DashboardPage data={data} />);

    expect(screen.getByText("Riley Runner")).toBeInTheDocument();
    expect(screen.getByText(/free run in tempo world/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /join/i })).toHaveAttribute(
      "href",
      "/arena?room=RUN42",
    );
  });

  it("moves keyboard focus into the phone menu and back to its button on Escape", () => {
    render(
      <SakerAppShell dashboardHref="/dashboard" user={{ name: "Test Athlete", email: "athlete@saker.fit" }}>
        <button type="button">Behind the menu</button>
      </SakerAppShell>,
    );
    const opener = screen.getByRole("button", { name: "Open navigation" });
    opener.focus();
    fireEvent.click(opener);
    const menu = screen.getByRole("dialog", { name: "Platform navigation" });
    expect(menu.contains(document.activeElement)).toBe(true);
    screen.getByRole("button", { name: "Behind the menu" }).focus();
    expect(menu.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Platform navigation" })).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("renders the platform shell skip link and mobile navigation state", () => {
    const { container } = render(
      <SakerAppShell
        dashboardHref="/dashboard"
        user={{ name: "Test Athlete", email: "athlete@saker.fit" }}
      >
        <div>Hub content</div>
      </SakerAppShell>,
    );

    expect(screen.getByRole("link", { name: /skip to main content/i })).toHaveAttribute(
      "href",
      "#platform-main",
    );
    expect(screen.getByRole("button", { name: /open navigation/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByText("SAKER")).toBeInTheDocument();
    expect(screen.queryByText("App Platform")).not.toBeInTheDocument();
    expect(container.querySelector('img[src*="web_icon_nobg.png"]')).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("id", "platform-main");
  });

  it("adds Performance navigation only when the server feature flag is enabled", () => {
    const { rerender } = render(
      <SakerAppShell
        dashboardHref="/dashboard"
        performanceEnabled={false}
        user={{ name: "Test Athlete", email: "athlete@saker.fit" }}
      >
        <div>Hub content</div>
      </SakerAppShell>,
    );
    expect(
      screen.queryByRole("link", { name: /^performance$/i }),
    ).not.toBeInTheDocument();

    rerender(
      <SakerAppShell
        dashboardHref="/dashboard"
        performanceEnabled
        user={{ name: "Test Athlete", email: "athlete@saker.fit" }}
      >
        <div>Hub content</div>
      </SakerAppShell>,
    );
    expect(screen.getAllByRole("link", { name: /^performance$/i })[0]).toHaveAttribute(
      "href",
      "/performance",
    );
    expect(screen.getAllByRole("link", { name: /^arena$/i })[0]).toHaveAttribute(
      "href",
      "/arena",
    );
  });

  it("renders the dashboard loading skeleton", () => {
    render(<DashboardLoadingSkeleton />);

    expect(screen.getByRole("status", { name: /loading dashboard/i })).toBeInTheDocument();
    expect(screen.getByText(/loading dashboard data/i)).toBeInTheDocument();
  });
});

describe("app hub dashboard with Arena hidden (default)", () => {
  it("renders no Arena nav, launch buttons, presence card or Arena links", () => {
    const base = getMockAppHubDashboardData();
    const emptyObjective: AppHubDashboardData["plannerObjective"] = {
      id: null,
      title: "No plan",
      modality: "unknown",
      scheduledDate: null,
      durationMinutes: null,
      intensityLabel: null,
      summaryLabel: null,
      description: null,
      notes: null,
      source: "empty",
      cta: { label: "Plan Today", href: "/builder", kind: "primary" },
    };
    const data: AppHubDashboardData = {
      ...base,
      recentActivities: [],
      plannerObjective: emptyObjective,
      plannerObjectives: [emptyObjective],
      privacy: { activityVisibility: "private", arenaPresenceVisible: true, source: "settings" },
      friendPresence: [
        {
          userId: "friend-1",
          displayName: "Riley Runner",
          avatarUrl: null,
          arenaMode: "free_run",
          joinHref: "/arena?room=RUN42",
          roomName: "Tempo world",
          visibleSince: "2026-05-13T15:55:00.000Z",
        },
      ],
    };

    const { container } = render(
      <SakerAppShell
        dashboardHref="/dashboard"
        performanceEnabled
        user={{ name: "Test Athlete", email: "athlete@saker.fit" }}
      >
        <DashboardPage data={data} />
      </SakerAppShell>,
    );

    expect(container.querySelector('a[href^="/arena"]')).toBeNull();
    expect(screen.queryByRole("link", { name: /^arena$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /free ride|free run|enter arena/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/quick launch/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Riley Runner")).not.toBeInTheDocument();
    expect(screen.queryByText(/arena presence/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/jump into arena/i)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /plan today/i })).toHaveAttribute("href", "/builder");
  });
});
