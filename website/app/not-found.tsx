import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false },
};

/**
 * The site's own 404. Next's built-in page styles itself with an inline
 * <style> element, which the Content-Security-Policy blocks and reports.
 */
export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 py-16 text-builder-text">
      <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface/80 p-8">
        <p className="text-xs uppercase text-builder-muted">404</p>
        <h1 className="mt-3 text-2xl font-semibold">This page could not be found</h1>
        <p className="mt-4 text-sm leading-6 text-builder-muted">
          The link may be old, or the address may have a typo.
        </p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          <Link
            href="/"
            prefetch={false}
            className="inline-flex flex-1 items-center justify-center rounded-xl bg-builder-accent px-4 py-3 text-sm font-semibold text-white"
          >
            Go to Saker
          </Link>
          <Link
            href="/dashboard"
            prefetch={false}
            className="inline-flex flex-1 items-center justify-center rounded-xl border border-builder-border px-4 py-3 text-sm font-semibold"
          >
            Open the web app
          </Link>
        </div>
      </section>
    </main>
  );
}
