import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import OpenInAppButton from "@/components/app-download/OpenInAppButton";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";
import { isEventInstanceId } from "@/lib/app-links";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Saker event",
  description: "An event shared from the Saker app.",
  robots: { index: false, follow: false },
};

/**
 * Where an event link shared from the Saker app lands when the app did not
 * open it (the app is not installed, or the link was opened on a computer).
 * Event details are private to signed-in app users, so this page shows none;
 * it only points the visitor to the app.
 */
export default async function EventLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isEventInstanceId(id)) notFound();

  const platform = platformFromUserAgent((await headers()).get("user-agent"));
  const links = appDownloadLinks();

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Saker event</p>
        <h1 className="mt-3 text-3xl font-semibold">This event opens in the Saker app</h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          Someone shared a Saker event with you. Open this link on a phone with the Saker app
          installed to see the event and join it.
        </p>
        <OpenInAppButton className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white" />
        <div className="mt-6">
          <AppDownloadPanel links={links} platform={platform} showQr={false} />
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
