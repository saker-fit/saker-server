import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import DashboardPage from "@/app/(platform)/_components/dashboard-page";
import { loadAppHubDashboardData } from "@/lib/app-hub/dashboard-data";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";

export const metadata = {
  title: "Dashboard",
};

export const dynamic = "force-dynamic";

export default async function AppDashboardRoute() {
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/dashboard",
  );
  const user = await getSessionUser();
  if (!user) {
    return (
      <AuthWall
        featureName="Dashboard"
        nextPath={nextPath}
        showArenaGuestCta={isArenaEnabled()}
      />
    );
  }

  const data = await loadAppHubDashboardData({ user });

  return <DashboardPage data={data} />;
}
