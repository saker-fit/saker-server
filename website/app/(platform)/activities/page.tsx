import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import SakerActivitiesPage from "@/app/(platform)/activities/_components/SakerActivitiesPage";
import {
  loadActivityHistoryData,
  normalizeActivityHistorySearchParams,
} from "@/lib/activities/activity-history-data";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { isPerformanceEnabled } from "@/lib/performance/feature";

export const metadata = {
  title: "Activities",
};

export const dynamic = "force-dynamic";

export default async function ActivitiesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, resolvedSearchParams] = await Promise.all([
    headers(),
    searchParams,
  ]);
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/activities",
  );
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Activities" nextPath={nextPath} />;
  }

  const data = await loadActivityHistoryData({
    user,
    filters: normalizeActivityHistorySearchParams(resolvedSearchParams),
  });

  return (
    <SakerActivitiesPage
      data={data}
      performanceEnabled={isPerformanceEnabled()}
    />
  );
}
