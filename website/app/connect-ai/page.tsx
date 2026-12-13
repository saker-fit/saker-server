import { redirect } from "next/navigation";
import type { Metadata } from "next";

import { getRuntime } from "@/lib/connect-ai/runtime";
import { connectionOrigin } from "@/lib/connect-ai/config";
import { connectAiSettingsUrl } from "@/lib/connect-ai/settings-panel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Connect AI",
  robots: { index: false, follow: false },
};

/**
 * Connect AI now lives in Settings → AI & connections. This stable URL stays
 * because the OAuth callback, sign-in `next` links and older bookmarks point
 * here: it forwards to Settings on the connection origin (whose host-only
 * cookies the linking flow needs), keeping the callback status.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const runtime = getRuntime();
  const params = await searchParams;
  // A repeated key arrives as an array; only a single value is forwarded.
  const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);
  redirect(
    connectAiSettingsUrl(runtime ? connectionOrigin(runtime.config) : null, {
      status: single(params.status),
      client: single(params.client),
      reason: single(params.reason),
    }),
  );
}
