import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadAppUserSummary } from "@/lib/app-hub/user-summary";
import { isAppHost } from "@/lib/security/policy.mjs";
import {
  parsePlatformSidebarCollapsed,
  platformSidebarCollapsedPreferenceName,
} from "@/lib/platform/sidebar-preferences";
import SakerAppShell from "@/app/(platform)/_components/saker-app-shell";
import { isPerformanceEnabled } from "@/lib/performance/feature";
import { onboardingUrl } from "@/lib/onboarding/rules";
import { isProgressionEnabled } from "@/lib/progression/feature";

export default async function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const headerStore = await headers();
  const cookieStore = await cookies();
  const defaultSidebarCollapsed =
    parsePlatformSidebarCollapsed(cookieStore.get(platformSidebarCollapsedPreferenceName)?.value) ?? false;
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/dashboard",
  );
  const user = await getSessionUser();
  const userSummary = user ? await loadAppUserSummary({ user }) : null;
  // As in the app: an account that hasn't finished first-run setup (in the
  // app or here) does it before the app pages. A profile that can't be read
  // never blocks the page.
  if (userSummary?.needsOnboarding) redirect(onboardingUrl(null, nextPath));
  const dashboardHref = isAppHost(headerStore.get("host")) ? "/" : "/dashboard";

  return (
    <SakerAppShell
      dashboardHref={dashboardHref}
      defaultSidebarCollapsed={defaultSidebarCollapsed}
      guestActionNextPath={nextPath}
      performanceEnabled={isPerformanceEnabled()}
      progressionEnabled={isProgressionEnabled()}
      sessionState={userSummary ? "authenticated" : "guest"}
      user={userSummary}
    >
      {children}
    </SakerAppShell>
  );
}
