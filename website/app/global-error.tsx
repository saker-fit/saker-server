"use client";

import { useEffect } from "react";

import "@/app/globals.css";
import { reportClientError } from "@/lib/security/client-error-report";

// Shown only when the root layout itself fails, so it brings its own <html>
// and <body> (and stylesheet). Reported like app/error.tsx: the error's class,
// Next's digest and the path, nothing else.
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    reportClientError("boundary", error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 text-builder-text">
          <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
            <h1 className="text-2xl font-semibold">Saker is temporarily unavailable</h1>
            <p role="alert" className="mt-4 text-sm text-builder-muted">We couldn't finish loading this page. Wait a moment and try again.</p>
            <button type="button" onClick={() => retry()} className="mt-6 w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">Try again</button>
          </section>
        </main>
      </body>
    </html>
  );
}
