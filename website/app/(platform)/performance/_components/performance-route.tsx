import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import PerformancePage from "@/app/(platform)/performance/_components/performance-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { isPerformanceEnabled } from "@/lib/performance/feature";
import { loadPerformancePageData } from "@/lib/performance/performance-data";
import { isProgressionEnabled } from "@/lib/progression/feature";
import { fetchMyBadges, fetchMyProgression } from "@/lib/progression/rpc";
import { loadPassport } from "@/lib/passport/passport-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { PerformanceSection } from "@/lib/performance/types";

export async function renderPerformanceRoute(
  section: PerformanceSection,
  fallbackPath: string,
) {
  if (!isPerformanceEnabled()) notFound();
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    fallbackPath,
  );
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Performance" nextPath={nextPath} />;
  }
  const client = await createSupabaseServerClient();
  const progressionOn = isProgressionEnabled();
  // Badges and the full Passport load only for the tabs that show them; the
  // Overview needs the progression summary and pinned medals.
  const wantsPassport = section === "overview" || section === "passport";
  const [data, summary, badges, passport] = await Promise.all([
    loadPerformancePageData({ user, client }),
    progressionOn ? fetchMyProgression(client, 0).catch(() => null) : Promise.resolve(null),
    progressionOn && section === "badges" ? fetchMyBadges(client).catch(() => null) : Promise.resolve(null),
    wantsPassport ? loadPassport(client, user.id) : Promise.resolve(null),
  ]);
  const ready = summary?.kind === "ok" && summary.data.status === "ready" ? summary.data : null;
  const progression = ready ? { level: ready.overall.level, title: ready.title } : null;
  return (
    <PerformancePage
      data={data}
      section={section}
      progression={progression}
      collectibles={{
        badges: badges?.kind === "ok" ? badges.data : null,
        nextBadges: ready?.nextBadges ?? [],
        passport,
      }}
    />
  );
}
