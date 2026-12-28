import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";

import AppDownloadPanel from "@/components/app-download/AppDownloadPanel";
import OpenInAppButton from "@/components/app-download/OpenInAppButton";
import { appDownloadLinks, platformFromUserAgent } from "@/lib/app-download";
import { parseServerJoinLink } from "@/lib/app-links";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Join a Saker server",
  description: "An invitation to a Saker Community Server.",
  robots: { index: false, follow: false },
};

/**
 * Where a self-hosted server's join link lands when the Saker app did not
 * open it. Saker Cloud knows nothing about that server: this page only
 * repeats what the link says and how to connect the app to it.
 */
export default async function ServerJoinPage({ params }: { params: Promise<{ parts: string[] }> }) {
  const { parts } = await params;
  const join = parseServerJoinLink(parts);
  if (!join) notFound();

  const platform = platformFromUserAgent((await headers()).get("user-agent"));
  const links = appDownloadLinks();

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Saker Community Server</p>
        <h1 className="mt-3 text-3xl font-semibold">You&apos;re invited to a Saker server</h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          Someone runs their own Saker server and invited you to keep your account there. It is not
          run by Saker, and your account on it is separate from Saker Cloud.
        </p>
        <dl className="mt-6 space-y-3 rounded-2xl border border-builder-border p-4 text-sm">
          <div>
            <dt className="text-builder-muted">Server address</dt>
            <dd className="mt-1 break-all font-mono text-base">{join.host}</dd>
          </div>
          {join.code ? (
            <div>
              <dt className="text-builder-muted">Invite code</dt>
              <dd className="mt-1 font-mono text-base tracking-widest">{join.code}</dd>
            </div>
          ) : null}
        </dl>
        <OpenInAppButton className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white" />
        <ol className="mt-6 list-decimal space-y-2 pl-5 text-sm leading-6 text-builder-muted">
          <li>Install Saker on your phone and open it.</li>
          <li>
            On the sign-in screen tap <strong>Use my own server</strong>, enter{" "}
            <span className="font-mono">{join.host}</span> and tap <strong>Check server</strong>.
          </li>
          <li>Check who runs it, tap <strong>Use this server</strong>, then close Saker and open it again.</li>
          <li>
            Tap <strong>Sign Up</strong>
            {join.code ? (
              <>
                {" "}and enter the invite code <span className="font-mono">{join.code}</span>.
              </>
            ) : (
              "."
            )}
          </li>
        </ol>
        <p className="mt-4 text-xs leading-5 text-builder-muted">
          Only continue if you know and trust the person who sent you this link: whoever runs a
          server can see the data you keep on it.
        </p>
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
