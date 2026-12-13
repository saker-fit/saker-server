import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { LoadProblem } from "@/app/(platform)/_components/analysis-ui";
import AuthWall from "@/app/(platform)/_components/auth-wall";
import StrengthSessionPage from "@/app/(platform)/activities/_components/strength-session-page";
import { activityHref, activityIdFromRoute, parseActivityId } from "@/lib/activities/activity-model";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadStrengthHistory } from "@/lib/strength/strength-data";
import { buildSessionPage } from "@/lib/strength/views";

export const metadata = {
  title: "Workout",
  description: "One workout in full: every exercise and set, compared with last time.",
};

export const dynamic = "force-dynamic";

/**
 * The page for one activity. The address has the same two parts as the
 * activity's ID (`/activities/logged-workout/12` is `logged-workout:12`).
 *
 * A workout logged set by set has a full page. Other activities have no more
 * than their summary yet, so they open in the Activities list.
 */
export default async function ActivityRoutePage({ params }: { params: Promise<{ source: string; id: string }> }) {
  const [headerStore, route] = await Promise.all([headers(), params]);
  const id = activityIdFromRoute(route.source, route.id);
  if (!id) notFound();
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), activityHref(id) ?? "/activities");
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Activities" nextPath={nextPath} />;
  }
  if (parseActivityId(id)?.source !== "logged_workout") {
    redirect(`/activities?range=all&activity=${encodeURIComponent(id)}`);
  }
  const loaded = await loadStrengthHistory({ userId: user.id });
  if (loaded.state === "unavailable") return <LoadProblem backHref="/activities" backLabel="Activities" />;
  const data = buildSessionPage(loaded.history, id);
  // A workout that does not exist and one that belongs to someone else look the same: not found.
  if (!data) notFound();
  return <StrengthSessionPage data={data} timeZone={loaded.timeZone} />;
}
