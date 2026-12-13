import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import SakerSettingsPage from "@/app/(platform)/settings/_components/settings-page";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";
import { loadConnectAiPanelProps } from "@/lib/connect-ai/settings-panel";
import { loadSettingsData } from "@/lib/settings/settings-data";

export const metadata = {
  title: "Settings",
};

export const dynamic = "force-dynamic";

export default async function SettingsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/settings",
  );
  const user = await getSessionUser();
  if (!user) {
    return (
      <AuthWall
        featureName="Settings"
        intent="manage"
        nextPath={nextPath}
      />
    );
  }

  const data = await loadSettingsData({ user });
  const params = (await searchParams) ?? {};
  // A repeated key arrives as an array; only a single value is meaningful.
  const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  const connectAi = loadConnectAiPanelProps(headerStore.get("host"), {
    status: single(params.status),
    client: single(params.client),
    reason: single(params.reason),
  });

  return <SakerSettingsPage data={data} connectAi={connectAi} />;
}
