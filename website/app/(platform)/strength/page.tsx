import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import StrengthPage from "@/app/(platform)/strength/_components/strength-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadStrengthHistory } from "@/lib/strength/strength-data";
import { buildStrengthOverview, parseStrengthRange } from "@/lib/strength/views";

export const metadata = {
  title: "Strength",
  description: "Your logged lifting: weekly sets, muscles trained and progress on every exercise.",
};

export const dynamic = "force-dynamic";

export default async function StrengthRoutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, params] = await Promise.all([headers(), searchParams]);
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/strength");
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Strength" nextPath={nextPath} />;
  }
  const loaded = await loadStrengthHistory({ userId: user.id });
  return <StrengthPage state={loaded.state} data={buildStrengthOverview(loaded.history, parseStrengthRange(params.range))} />;
}
