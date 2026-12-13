import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import ProgressionPage from "@/app/(platform)/progression/_components/progression-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { isProgressionEnabled } from "@/lib/progression/feature";
import { loadProgressionPageData } from "@/lib/progression/progression-data";
import { parseLedgerCursor } from "@/lib/progression/rpc";

export const metadata = {
  title: "Progression",
  description:
    "Your Saker Level, discipline levels, weekly XP, itemised XP ledger and badges.",
};

export const dynamic = "force-dynamic";

export default async function ProgressionRoutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isProgressionEnabled()) notFound();
  const [headerStore, params] = await Promise.all([headers(), searchParams]);
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/progression",
  );
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Progression" nextPath={nextPath} />;
  }
  const includeZero = params.zero === "1";
  const cursor = parseLedgerCursor({
    before: params.before,
    beforeId: params.before_id,
  });
  const data = await loadProgressionPageData({
    user,
    view: { includeZero, cursor },
  });
  return <ProgressionPage data={data} />;
}
