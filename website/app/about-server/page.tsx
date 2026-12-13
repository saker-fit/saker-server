import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { isSelfHosted } from "@/lib/self-hosted.mjs";
import { contactHref, loadServerNotice } from "@/lib/self-hosted/server-notice";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "About this server",
  robots: { index: false, follow: false },
};

/**
 * On a self-hosted Saker server, this page takes the place of Saker Cloud's
 * privacy policy, terms and support pages: the person who runs the server
 * decides who can see the data and how to reach them.
 */
export default async function AboutServerPage() {
  if (!isSelfHosted()) notFound();
  const notice = await loadServerNotice();
  const href = notice ? contactHref(notice.supportContact) : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-lg rounded-3xl border border-builder-border bg-builder-surface/80 p-6 sm:p-8">
        <p className="text-xs uppercase text-builder-muted">Self-hosted Saker server</p>
        <h1 className="mt-3 text-3xl font-semibold">
          {notice ? notice.operatorName : "About this server"}
        </h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          This Saker server is run by {notice ? notice.operatorName : "its operator"}, not by Saker. Your
          account and data are stored here, and Saker Cloud&apos;s privacy policy and terms do not apply to them.
        </p>
        {notice ? (
          <dl className="mt-6 space-y-4 text-sm leading-6">
            <div>
              <dt className="font-semibold">Who can see your data</dt>
              <dd className="mt-1 text-builder-muted">{notice.privacyNotice}</dd>
            </div>
            <div>
              <dt className="font-semibold">Help and questions</dt>
              <dd className="mt-1 text-builder-muted">
                {href ? (
                  <a className="underline" href={href} rel="noreferrer">
                    {notice.supportContact}
                  </a>
                ) : (
                  notice.supportContact
                )}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-6 text-sm leading-6 text-builder-muted">
            The server&apos;s notice could not be loaded just now. Ask the person who runs this server.
          </p>
        )}
        <p className="mt-6 text-sm leading-6 text-builder-muted">
          To delete your account and everything in it, open{" "}
          <Link className="underline" href="/delete-account">
            Delete account
          </Link>
          .
        </p>
        <Link
          href="/"
          prefetch={false}
          className="mt-8 inline-flex w-full items-center justify-center rounded-xl border border-builder-border px-4 py-3 text-sm font-semibold"
        >
          Back to Saker
        </Link>
      </section>
    </main>
  );
}
