import { cookies, headers } from "next/headers";

import SakerAppShell from "@/app/(platform)/_components/saker-app-shell";
import BuilderPage from "@/builder/BuilderPage";
import { deriveSessionDurationCapabilities } from "@/builder/sessionDurationCapabilities";
import { loadActivityHistoryData } from "@/lib/activities/activity-history-data";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadAppUserSummary } from "@/lib/app-hub/user-summary";
import { isAppHost } from "@/lib/security/policy.mjs";
import {
  parsePlatformSidebarCollapsed,
  platformSidebarCollapsedPreferenceName,
} from "@/lib/platform/sidebar-preferences";
import { isPerformanceEnabled } from "@/lib/performance/feature";
import { publicPageMetadata } from "@/lib/seo/page-metadata";
import { isProgressionEnabled } from "@/lib/progression/feature";

export const metadata = publicPageMetadata({
  path: "/builder",
  title: "Free Workout and Running Plan Builder",
  description: "Build a training plan for lifting, running or both. Start from a free template, edit it week by week, and send it to your phone.",
});

export default async function BuilderRoute() {
  const headerStore = await headers();
  const appHost = isAppHost(headerStore.get("host"));

  if (!appHost) {
    return <BuilderPage />;
  }

  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/builder",
  );
  const cookieStore = await cookies();
  const defaultSidebarCollapsed =
    parsePlatformSidebarCollapsed(cookieStore.get(platformSidebarCollapsedPreferenceName)?.value) ?? true;
  const user = await getSessionUser();
  const [userSummary, durationCapabilities] = user
    ? await Promise.all([
        loadAppUserSummary({ user }),
        loadActivityHistoryData({
          user,
          filters: { range: "365d" },
        })
          .then((history) => deriveSessionDurationCapabilities(history.activities))
          .catch(() => null),
      ])
    : [null, null];

  return (
    <SakerAppShell
      dashboardHref="/"
      defaultSidebarCollapsed={defaultSidebarCollapsed}
      guestActionNextPath={nextPath}
      performanceEnabled={isPerformanceEnabled()}
      progressionEnabled={isProgressionEnabled()}
      sessionState={userSummary ? "authenticated" : "guest"}
      user={userSummary}
      workspace="dense"
    >
      <BuilderPage
        durationCapabilities={durationCapabilities}
        presentation="embedded"
      />
    </SakerAppShell>
  );
}
