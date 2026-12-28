import Link from "next/link";
import { publicPageMetadata } from "@/lib/seo/page-metadata";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import { appDownloadLinks, directStoreUrl, platformFromUserAgent } from "@/lib/app-download";

export const dynamic = "force-dynamic";
export const metadata = publicPageMetadata({
  path: "/get-app",
  title: "Get the Saker App",
  description: "Where to get Saker, the free workout log, food diary and training planner for iPhone and Android.",
});

/**
 * The stable address behind every "get the app" QR code and badge. A phone
 * goes straight to its store when that listing is configured; everyone else
 * sees the options (or "coming soon").
 */
export default async function GetAppPage() {
  const platform = platformFromUserAgent((await headers()).get("user-agent"));
  const links = appDownloadLinks();
  const store = directStoreUrl(platform, links);
  if (store) redirect(store);

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Saker</p>
        <h1 className="mt-3 text-3xl font-semibold">Get the Saker app</h1>
        <div className="mt-6">
          <AppDownloadPanel links={links} platform={platform} apkDetails />
        </div>
        <Link
          href="/dashboard"
          prefetch={false}
          className="mt-8 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white"
        >
          Use Saker on the web
        </Link>
      </section>
    </main>
  );
}
