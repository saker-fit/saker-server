import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import OpenInAppButton from "@/components/app-download/OpenInAppButton";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";
import { isEventInstanceId, isFinishCode } from "@/lib/app-links";
import {
  listingSourceCredit,
  racePageLabel,
  loadSharedEvent,
  sharedEventDate,
} from "@/lib/share/shared-event";

export const dynamic = "force-dynamic";

type EventLinkProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ finish?: string | string[] }>;
};

/** The preview messaging apps show. The page stays out of search results. */
export async function generateMetadata({ params, searchParams }: EventLinkProps): Promise<Metadata> {
  if (isFinishCode((await searchParams).finish)) {
    return { title: "Claim your medal", robots: { index: false, follow: false }, referrer: "no-referrer" };
  }
  const event = await loadSharedEvent((await params).id);
  const title = event?.name ?? "Saker event";
  const description = event
    ? [sharedEventDate(event), event.place].filter(Boolean).join(" · ")
    : "An event shared from the Saker app.";
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { type: "website", siteName: "Saker", title, description },
    twitter: { card: "summary_large_image", title, description },
  };
}

/**
 * Where an event link shared from the Saker app lands when the app did not
 * open it (the app is not installed, or the link was opened on a computer).
 * It names the race only when the race is in Saker's published listings, and
 * never shows who shared it or their result. A race someone typed in stays
 * private and a RunSignup race may be named only in the app, so their links
 * get the general text.
 */
export default async function EventLinkPage({ params, searchParams }: EventLinkProps) {
  const { id } = await params;
  if (!isEventInstanceId(id)) notFound();

  // A finish-line QR code. The page never checks the code or names the race.
  const finish = isFinishCode((await searchParams).finish);
  const event = finish ? null : await loadSharedEvent(id);
  const platform = platformFromUserAgent((await headers()).get("user-agent"));
  const links = appDownloadLinks();

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">{finish ? "Finish line" : "Saker event"}</p>
        {finish ? (
          <>
            <h1 className="mt-3 text-3xl font-semibold">You made it. Claim your medal</h1>
            <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm leading-6 text-builder-text-secondary">
              <li>Get the free Saker app and sign up.</li>
              <li>Scan the code at the finish line again. It opens in the app.</li>
              <li>Pick your distance. The medal goes into your Event Passport.</li>
            </ol>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              The code works on race day and the day after, once per person.
            </p>
          </>
        ) : event ? (
          <>
            <h1 className="mt-3 break-words text-3xl font-semibold">{event.name}</h1>
            <p className="mt-4 text-base font-medium">
              <time dateTime={event.date}>{sharedEventDate(event)}</time>
            </p>
            {event.place ? <p className="mt-1 text-base text-builder-text-secondary">{event.place}</p> : null}
            {event.url ? (
              <a
                href={event.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="mt-4 inline-flex text-sm font-semibold text-builder-accent underline-offset-4 hover:underline"
              >
                {racePageLabel(event.source)}
              </a>
            ) : null}
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              Someone shared this race from Saker. Open this link on a phone with the Saker app
              installed to add the race to your own Event Passport.
            </p>
            <p className="mt-2 text-xs leading-5 text-builder-muted">
              {listingSourceCredit(event.source) ?? "Saker is not affiliated with the race. Check the race page for changes."}
            </p>
          </>
        ) : (
          <>
            <h1 className="mt-3 text-3xl font-semibold">This event opens in the Saker app</h1>
            <p className="mt-4 text-sm leading-6 text-builder-muted">
              Someone shared a Saker event with you. Open this link on a phone with the Saker app
              installed to see the event and join it.
            </p>
          </>
        )}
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
