import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import OpenInAppButton from "@/components/app-download/OpenInAppButton";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";
import { isRecipeLinkPath } from "@/lib/app-links";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Saker recipe",
  description: "A recipe shared from the Saker app.",
  robots: { index: false, follow: false },
};

/**
 * Where a recipe link shared from the Saker app lands when the app did not
 * open it. Recipes are shown to signed-in app users only, so this page shows
 * none. `/recipe/server` is a recipe on someone's own Saker server: the server
 * and the link token are in the address after `#`, which browsers never send.
 */
export default async function RecipeLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!isRecipeLinkPath(token)) notFound();

  const platform = platformFromUserAgent((await headers()).get("user-agent"));
  const links = appDownloadLinks();

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Saker recipe</p>
        <h1 className="mt-3 text-3xl font-semibold">This recipe opens in the Saker app</h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          Someone shared a recipe with you. Open this link on a phone with the Saker app installed
          to see it and copy it to your own recipes.
        </p>
        <p className="mt-3 text-sm leading-6 text-builder-muted">
          If the app does not open, copy this page&apos;s address. In Saker, open Library, tap Add a
          shared recipe and paste it.
        </p>
        {/* An Android intent address cannot carry the part after #. */}
        {token !== "server" && (
          <OpenInAppButton className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white" />
        )}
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
