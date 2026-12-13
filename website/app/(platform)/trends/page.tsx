import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import TrendsPage from "@/app/(platform)/trends/_components/trends-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { parseTrendRange } from "@/lib/trends/model";
import { loadTrendsData } from "@/lib/trends/trends-data";

export const metadata = {
  title: "Trends",
  description: "Your training, plan and body measures for a period, compared with the period before.",
};

export const dynamic = "force-dynamic";

export default async function TrendsRoutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, params] = await Promise.all([headers(), searchParams]);
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/trends");
  const user = await getSessionUser();
  if (!user) return <AuthWall featureName="Trends" nextPath={nextPath} />;
  const data = await loadTrendsData({ userId: user.id, range: parseTrendRange(params.range) });
  return <TrendsPage data={data} />;
}
