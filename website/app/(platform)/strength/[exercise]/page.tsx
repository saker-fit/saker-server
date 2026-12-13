import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { LoadProblem } from "@/app/(platform)/_components/analysis-ui";
import AuthWall from "@/app/(platform)/_components/auth-wall";
import ExercisePage from "@/app/(platform)/strength/_components/exercise-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { parseExerciseKey } from "@/lib/strength/model";
import { loadStrengthHistory } from "@/lib/strength/strength-data";
import { buildExercisePage, parseStrengthRange } from "@/lib/strength/views";

export const metadata = {
  title: "Exercise",
  description: "Progress on one exercise: estimated 1RM, volume and every session.",
};

export const dynamic = "force-dynamic";

export default async function ExerciseRoutePage({
  params,
  searchParams,
}: {
  params: Promise<{ exercise: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, route, query] = await Promise.all([headers(), params, searchParams]);
  // Only a well-formed exercise key reaches the data layer.
  const key = parseExerciseKey(route.exercise);
  if (!key) notFound();
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), `/strength/${key}`);
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Strength" nextPath={nextPath} />;
  }
  const loaded = await loadStrengthHistory({ userId: user.id });
  if (loaded.state === "unavailable") return <LoadProblem backHref="/strength" backLabel="Strength" />;
  const data = buildExercisePage(loaded.history, key, parseStrengthRange(query.range));
  // An exercise the person never logged, or one that belongs to someone else, looks the same: not found.
  if (!data) notFound();
  return <ExercisePage data={data} />;
}
