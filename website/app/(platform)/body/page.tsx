import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import BodyPage from "@/app/(platform)/body/_components/body-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadBodyPageData } from "@/lib/body/body-data";
import { parseBodyRange } from "@/lib/body/model";

export const metadata = {
  title: "Body",
  description: "Your weight, energy intake and expenditure, sleep and heart-rate trends.",
};

export const dynamic = "force-dynamic";

export default async function BodyRoutePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [headerStore, params] = await Promise.all([headers(), searchParams]);
  const nextPath = getCurrentRequestPath(headerStore.get(CURRENT_PATH_HEADER), "/body");
  const user = await getSessionUser();
  if (!user) {
    return <AuthWall featureName="Body" nextPath={nextPath} />;
  }
  const data = await loadBodyPageData({ userId: user.id, range: parseBodyRange(params.range) });
  return <BodyPage data={data} />;
}
