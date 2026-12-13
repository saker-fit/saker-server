import React from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requestState = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  headers: new Map<string, string>(),
  pathname: "/",
}));

const authMocks = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  loadAppUserSummary: vi.fn(),
  loadActivityHistoryData: vi.fn(),
  loadAppHubDashboardData: vi.fn(),
  loadSettingsData: vi.fn(),
  loadSakerCalendarData: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = requestState.cookies.get(name);
      return value ? { name, value } : undefined;
    },
  }),
  headers: async () => ({
    get: (name: string) => requestState.headers.get(name.toLowerCase()) ?? null,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) =>
    React.createElement("a", { href, ...props }, children),
}));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  usePathname: () => requestState.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock("@/app/(platform)/_components/search-actions", () => ({
  searchMyDataAction: vi.fn(async () => ({ results: [], failed: [], message: null })),
}));

vi.mock("@/app/(platform)/actions", () => ({
  signOutAction: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: authMocks.getSessionUser,
}));

vi.mock("@/lib/app-hub/user-summary", () => ({
  loadAppUserSummary: authMocks.loadAppUserSummary,
}));

vi.mock("@/lib/app-hub/dashboard-data", () => ({
  loadAppHubDashboardData: authMocks.loadAppHubDashboardData,
}));

vi.mock("@/lib/app-calendar/calendar-data", async () => {
  const actual = await vi.importActual<any>("@/lib/app-calendar/calendar-data");
  return {
    ...actual,
    loadSakerCalendarData: authMocks.loadSakerCalendarData,
  };
});

vi.mock("@/lib/activities/activity-history-data", async () => {
  const actual = await vi.importActual<any>("@/lib/activities/activity-history-data");
  return {
    ...actual,
    loadActivityHistoryData: authMocks.loadActivityHistoryData,
  };
});

vi.mock("@/lib/settings/settings-data", () => ({
  loadSettingsData: authMocks.loadSettingsData,
}));

vi.mock("@/app/(platform)/_components/dashboard-page", () => ({
  default: () => <div>Dashboard signed-in content</div>,
}));

vi.mock("@/app/(platform)/calendar/_components/SakerCalendarPage", () => ({
  default: () => <div>Calendar signed-in content</div>,
}));

vi.mock("@/app/(platform)/activities/_components/SakerActivitiesPage", () => ({
  default: () => <div>Activities signed-in content</div>,
}));

vi.mock("@/app/(platform)/settings/_components/settings-page", () => ({
  default: () => <div>Settings signed-in content</div>,
}));

vi.mock("@/builder/BuilderPage", () => ({
  default: ({ presentation, durationCapabilities }: { presentation?: string; durationCapabilities?: { runSampleCount: number } | null }) => (
    <div>
      Builder guest mode {presentation}
      {durationCapabilities ? ` · Run samples ${durationCapabilities.runSampleCount}` : ""}
    </div>
  ),
}));

vi.mock("@/components/AppBenefits", () => ({ default: () => <section>Marketing benefits</section> }));
vi.mock("@/components/BuilderSpotlight", () => ({ default: () => null }));
vi.mock("@/components/Ecosystem", () => ({ default: () => null }));
vi.mock("@/components/FinalCTA", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/components/Header", () => ({ default: () => <header>Marketing header</header> }));
vi.mock("@/components/Hero", () => ({ default: () => null }));
vi.mock("@/components/ProTeaser", () => ({ default: () => null }));
vi.mock("@/components/Showcase", () => ({ default: () => null }));

function setRequest(path: string, host = "app.saker.fit") {
  const pathname = path.split("?")[0] || "/";
  requestState.pathname = pathname;
  requestState.headers = new Map([
    ["host", host],
    ["x-saker-current-path", path],
  ]);
  requestState.cookies = new Map();
}

async function renderWithPlatformLayout(children: React.ReactNode) {
  const { default: PlatformLayout } = await import("@/app/(platform)/layout");
  render(await PlatformLayout({ children }));
}

function expectLink(name: string | RegExp, href: string) {
  expect(
    screen
      .getAllByRole("link", { name })
      .some((link) => link.getAttribute("href") === href),
  ).toBe(true);
}

describe("guest platform shell", () => {
  beforeEach(() => {
    authMocks.getSessionUser.mockReset();
    authMocks.loadAppUserSummary.mockReset();
    authMocks.loadActivityHistoryData.mockReset();
    authMocks.loadAppHubDashboardData.mockReset();
    authMocks.loadSettingsData.mockReset();
    authMocks.loadSakerCalendarData.mockReset();
    authMocks.getSessionUser.mockResolvedValue(null);
  });

  it("renders signed-out app root as shell plus dashboard auth wall", async () => {
    setRequest("/");
    const { default: DashboardRoute } = await import("@/app/(platform)/dashboard/page");

    await renderWithPlatformLayout(await DashboardRoute());

    expect(screen.getByText("SAKER")).toBeInTheDocument();
    expect(screen.getByText("Guest")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /sign in to use dashboard/i })).toBeInTheDocument();
    expectLink(/^Sign in$/i, "/login?next=%2F");
    expectLink(/^Create account$/i, "/login?next=%2F&mode=create");
    expect(screen.queryByRole("link", { name: /try arena as guest/i })).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="/arena"]')).toBeNull();
    expect(authMocks.loadAppHubDashboardData).not.toHaveBeenCalled();
  });

  it("offers the Arena guest link and nav item only when Arena is enabled", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_ARENA_ENABLED", "true");
    try {
      setRequest("/");
      const { default: DashboardRoute } = await import("@/app/(platform)/dashboard/page");

      await renderWithPlatformLayout(await DashboardRoute());

      expectLink(/try arena as guest/i, "/arena");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("renders signed-out calendar auth wall and preserves next query params", async () => {
    setRequest("/calendar?view=week");
    const { default: CalendarRoute } = await import("@/app/(platform)/calendar/page");

    await renderWithPlatformLayout(
      await CalendarRoute({ searchParams: Promise.resolve({ view: "week" }) }),
    );

    expect(screen.getByText("Guest")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /sign in to use calendar/i })).toBeInTheDocument();
    expectLink(/^Sign in$/i, "/login?next=%2Fcalendar%3Fview%3Dweek");
    expectLink(/^Create account$/i, "/login?next=%2Fcalendar%3Fview%3Dweek&mode=create");
    expect(authMocks.loadSakerCalendarData).not.toHaveBeenCalled();
  });

  it("renders signed-out activities auth wall without loading private activity data", async () => {
    setRequest("/activities");
    const { default: ActivitiesRoute } = await import("@/app/(platform)/activities/page");

    await renderWithPlatformLayout(
      await ActivitiesRoute({ searchParams: Promise.resolve({}) }),
    );

    expect(screen.getByRole("heading", { name: /sign in to use activities/i })).toBeInTheDocument();
    expectLink(/^Sign in$/i, "/login?next=%2Factivities");
    expect(authMocks.loadActivityHistoryData).not.toHaveBeenCalled();
  });

  it("renders signed-out settings auth wall without loading private settings data", async () => {
    setRequest("/settings");
    const { default: SettingsRoute } = await import("@/app/(platform)/settings/page");

    await renderWithPlatformLayout(await SettingsRoute());

    expect(screen.getByRole("heading", { name: /sign in to manage settings/i })).toBeInTheDocument();
    expectLink(/^Sign in$/i, "/login?next=%2Fsettings");
    expect(authMocks.loadSettingsData).not.toHaveBeenCalled();
  });

  it("lets signed-out app-host Builder render in guest shell", async () => {
    setRequest("/builder");
    const { default: BuilderRoute } = await import("@/app/builder/page");

    render(await BuilderRoute());

    expect(screen.getByText("Guest")).toBeInTheDocument();
    expect(screen.getByText("Builder guest mode embedded")).toBeInTheDocument();
    expect(screen.queryByText(/sign in to use/i)).not.toBeInTheDocument();
    expectLink(/^Create account$/i, "/login?next=%2Fbuilder&mode=create");
  });

  it("passes authenticated activity capabilities into Builder auto duration", async () => {
    setRequest("/builder");
    const user = { id: "user-1", email: "athlete@saker.fit" };
    authMocks.getSessionUser.mockResolvedValue(user);
    authMocks.loadAppUserSummary.mockResolvedValue({
      name: "Test Athlete",
      email: "athlete@saker.fit",
    });
    authMocks.loadActivityHistoryData.mockResolvedValue({
      activities: [{
        date: "2026-07-27",
        modality: "run",
        durationMinutes: 30,
        distanceMeters: 6000,
        performanceExcluded: false,
      }],
    });
    const { default: BuilderRoute } = await import("@/app/builder/page");

    render(await BuilderRoute());

    expect(screen.getByText(/Run samples 1/)).toBeInTheDocument();
    expect(authMocks.loadActivityHistoryData).toHaveBeenCalledWith({
      user,
      filters: { range: "365d" },
    });
  });

  it("renders authenticated users with the normal account footer", async () => {
    setRequest("/dashboard");
    const user = { id: "user-1", email: "athlete@saker.fit" };
    authMocks.getSessionUser.mockResolvedValue(user);
    authMocks.loadAppUserSummary.mockResolvedValue({
      name: "Test Athlete",
      email: "athlete@saker.fit",
    });
    authMocks.loadAppHubDashboardData.mockResolvedValue({});
    const { default: DashboardRoute } = await import("@/app/(platform)/dashboard/page");

    await renderWithPlatformLayout(await DashboardRoute());

    expect(screen.getByText("Dashboard signed-in content")).toBeInTheDocument();
    expect(screen.getByText("Test Athlete")).toBeInTheDocument();
    expect(screen.queryByText("Guest")).not.toBeInTheDocument();
    expect(authMocks.loadAppHubDashboardData).toHaveBeenCalledWith({ user });
  });

  it("does not render the app sidebar on the marketing root", async () => {
    setRequest("/", "saker.fit");
    const { default: HomePage } = await import("@/app/page");

    render(<HomePage />);

    expect(screen.getByText("Marketing header")).toBeInTheDocument();
    expect(screen.queryByLabelText(/platform navigation/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Guest")).not.toBeInTheDocument();
  });

  it("sends a signed-in account that hasn't finished setup to onboarding, keeping where it was going", async () => {
    setRequest("/calendar?view=week");
    authMocks.getSessionUser.mockResolvedValue({ id: "user-1", email: "athlete@saker.fit" });
    authMocks.loadAppUserSummary.mockResolvedValue({ name: "athlete", email: "athlete@saker.fit", needsOnboarding: true });
    await expect(renderWithPlatformLayout(React.createElement("div", null, "page"))).rejects.toThrow(
      "redirect:/onboarding?next=%2Fcalendar%3Fview%3Dweek",
    );
  });

  it("does not gate guests or accounts whose setup state is unknown", async () => {
    setRequest("/calendar");
    authMocks.getSessionUser.mockResolvedValue({ id: "user-1", email: "athlete@saker.fit" });
    authMocks.loadAppUserSummary.mockResolvedValue({ name: "Test Athlete", email: "athlete@saker.fit" });
    await renderWithPlatformLayout(React.createElement("div", null, "calendar page"));
    expect(screen.getByText("calendar page")).toBeInTheDocument();
  });
});
