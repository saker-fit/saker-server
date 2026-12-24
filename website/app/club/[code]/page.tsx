import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import CopyCodeButton from "@/components/app-download/CopyCodeButton";
import OpenInAppButton from "@/components/app-download/OpenInAppButton";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";
import { parseClubInvite } from "@/lib/app-links";

export const dynamic = "force-dynamic";

const title = "You’re invited to a club on Saker";
const description = "Open the invite in the Saker app to see the club and join it.";

export const metadata: Metadata = {
  title: "Club invite",
  description,
  robots: { index: false, follow: false },
  openGraph: { type: "website", siteName: "Saker", title, description },
  twitter: { card: "summary", title, description },
};

/**
 * Where a club invite shared from the app lands when the app did not open it.
 * It never names the club: a club's name and members are shown only to people
 * signed in on its server, in the app.
 */
export default async function ClubInvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ server?: string | string[] }>;
}) {
  const invite = parseClubInvite((await params).code, (await searchParams).server);
  if (!invite) notFound();

  const platform = platformFromUserAgent((await headers()).get("user-agent"));

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Club invite</p>
        <h1 className="mt-3 text-3xl font-semibold">{title}</h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          Open this link on a phone with the Saker app installed to see the club. You choose whether to join.
        </p>
        {invite.server ? (
          <p className="mt-4 rounded-2xl border border-builder-border bg-builder-bg/60 p-4 text-sm leading-6">
            This club is on another Saker server, <strong className="break-all">{invite.server}</strong>. Someone else
            runs it, under their own rules. Open the invite only if you trust the person who sent it.
          </p>
        ) : null}
        <OpenInAppButton className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white" />
        <div className="mt-6 rounded-2xl border border-builder-border bg-builder-bg/60 p-4">
          <p className="text-sm text-builder-muted">
            Or, in the app, open Social, then Clubs, then “
            {invite.server ? "Find clubs on another server" : "Have an invite code?"}” and enter:
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <code className="select-all text-xl font-semibold tracking-widest">{invite.code}</code>
            <CopyCodeButton
              text={invite.code}
              className="rounded-xl border border-builder-border px-4 py-2 text-sm font-semibold"
            />
          </div>
        </div>
        <div className="mt-6">
          <AppDownloadPanel links={appDownloadLinks()} platform={platform} showQr={false} />
        </div>
        <Link
          href="/"
          prefetch={false}
          className="mt-8 inline-flex w-full items-center justify-center rounded-xl border border-builder-border px-4 py-3 text-sm font-semibold"
        >
          About Saker
        </Link>
      </section>
    </main>
  );
}
