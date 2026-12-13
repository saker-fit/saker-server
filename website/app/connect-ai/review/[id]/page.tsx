import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { SakerClient } from "@saker/api-client";
import { firstParty } from "@/lib/connect-ai/first-party";
import { getRuntime, apiOptions } from "@/lib/connect-ai/runtime";
import { signDelegation } from "@/lib/connect-ai/identity";
import { connectionOrigin } from "@/lib/connect-ai/config";
import { isChangesetPreview } from "@/lib/connect-ai/store";
import { changesetScopes } from "@/lib/mcp/contract-api";
import { headers } from "next/headers";
import Review from "./review";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Review proposed changes",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};
async function loadReview(
  r: NonNullable<ReturnType<typeof getRuntime>>,
  owner: string,
  connectionId: string,
  previewId: string,
) {
  const connection = await r.store.connection(connectionId);
  if (!connection || connection.owner !== owner || connection.revoked) return null;
  const me = await new SakerClient({
    ...apiOptions(r.config),
    accessToken: () => signDelegation(r.config, connection.id),
  }).me();
  if (me.id !== owner) return null;
  const preview = await r.store.preview(connection.id, previewId);
  // Only someone whose saved consent and live grant both cover the writes may review them.
  const needed: string[] = preview && isChangesetPreview(preview) ? changesetScopes(preview.changes) : ["planner:write"];
  if (needed.some((scope) => !(connection.permissions as string[] | undefined ?? []).includes(scope) || !(me.permissions as string[]).includes(scope)))
    return null;
  return { connection, preview };
}
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ connection?: string }>;
}) {
  const { id } = await params;
  const { connection: connectionId } = await searchParams;
  if (
    !z.uuid().safeParse(id).success ||
    !z.uuid().safeParse(connectionId).success
  )
    notFound();
  const r = getRuntime();
  if (!r)
    return (
      <main className="min-h-screen bg-slate-950 p-12 text-white">
        Connect AI is unavailable.
      </main>
    );
  const next = "/connect-ai/review/" + id + "?connection=" + connectionId;
  if (connectionOrigin(r.config) !== r.config.origin && (await headers()).get("host") !== new URL(connectionOrigin(r.config)).host) redirect(connectionOrigin(r.config) + next);
  let user: Awaited<ReturnType<typeof firstParty>>;
  try {
    user = await firstParty();
  } catch {
    redirect("/login?next=" + encodeURIComponent(next));
  }
  let review: Awaited<ReturnType<typeof loadReview>>;
  try {
    review = await loadReview(r, user.owner, connectionId!, id);
  } catch {
    // Do not let upstream exceptions/private payloads reach Next.js error logging.
    return (
      <main className="min-h-screen bg-slate-950 p-12 text-white">
        <h1 className="text-2xl">This preview is temporarily unavailable</h1>
        <p className="mt-4 text-slate-300">Please try again shortly.</p>
        <Link className="mt-5 inline-block text-blue-300" href="/connect-ai">
          Back to Connect AI
        </Link>
      </main>
    );
  }
  if (!review) notFound();
  const { connection, preview } = review;
  if (
    !preview ||
    preview.preview_id !== id ||
    Date.parse(preview.expires_at) <= Date.now()
  )
    return (
      <main className="min-h-screen bg-slate-950 p-12 text-white">
        <h1 className="text-2xl">This preview has expired</h1>
        <p className="mt-4 text-slate-300">
          Ask your assistant to read your current data and propose the change again.
        </p>
        <Link className="mt-5 inline-block text-blue-300" href="/connect-ai">
          Back to Connect AI
        </Link>
      </main>
    );
  return (
    <Review
      preview={preview}
      connectionId={connection.id}
      assistant={
        r.config.clients.find((x) => x.id === connection.clientId)?.name ??
        (connection.clientName && connection.clientHost
          ? connection.clientName + " (" + connection.clientHost + ")"
          : "AI assistant")
      }
    />
  );
}
