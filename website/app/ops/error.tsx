"use client";

import Link from "next/link";

export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <section className="rounded-2xl border border-red-500/30 bg-builder-surface/40 p-10">
      <p className="text-xs uppercase tracking-[0.3em] text-red-400">Server error</p>
      <h1 className="mt-3 font-headline text-3xl font-bold tracking-tight text-builder-text">
        Something went wrong
      </h1>
      <p className="mt-4 max-w-2xl text-sm leading-7 text-builder-muted">
        The admin dashboard encountered an error while loading. Check the server
        logs for the full error message. Admin actions need a session that passed
        two-step verification; if yours expired, verify again at /ops/mfa.
      </p>

      {error.digest ? (
        <p className="mt-3 text-xs text-builder-muted">
          Digest: <code className="rounded bg-builder-bg px-1.5 py-0.5">{error.digest}</code>
        </p>
      ) : null}

      {error.message &&
      error.message !==
        "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error." ? (
        <p className="mt-3 text-sm text-red-400">{error.message}</p>
      ) : null}

      <div className="mt-8 flex gap-3">
        <button
          onClick={reset}
          className="rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white"
        >
          Retry
        </button>
        <Link
          href="/ops/mfa"
          className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          Two-step verification
        </Link>
        <Link
          href="/"
          className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
        >
          Back to site
        </Link>
      </div>
    </section>
  );
}
