import { headers } from "next/headers";

import AuthWall from "@/app/(platform)/_components/auth-wall";
import AssistantChat from "@/app/(platform)/assistant/_components/assistant-chat";
import { CURRENT_PATH_HEADER, getCurrentRequestPath } from "@/lib/auth/redirect";
import { getSessionUser } from "@/lib/auth/session";

export const metadata = {
  title: "Assistant",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function AssistantPage() {
  const headerStore = await headers();
  const nextPath = getCurrentRequestPath(
    headerStore.get(CURRENT_PATH_HEADER),
    "/assistant",
  );
  const user = await getSessionUser();
  if (!user) {
    return (
      <AuthWall
        featureName="the assistant"
        description="The assistant reads your private training, nutrition and body data, so it needs your Saker account."
        nextPath={nextPath}
      />
    );
  }

  return <AssistantChat owner={user.id} />;
}
