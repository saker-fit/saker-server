"use client";

import { useEffect } from "react";

import { reportClientError } from "@/lib/security/client-error-report";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError("boundary", error);
  }, [error]);
  return <main className="flex min-h-screen items-center justify-center bg-builder-bg px-4 text-builder-text">
    <section className="w-full max-w-md rounded-3xl border border-builder-border bg-builder-surface p-8">
      <h1 className="text-2xl font-semibold">This page is temporarily unavailable</h1>
      <p role="alert" className="mt-4 text-sm text-builder-muted">We couldn't finish loading it. Wait a moment and try again.</p>
      <button onClick={reset} className="mt-6 w-full rounded-xl bg-builder-accent px-4 py-2 text-sm font-semibold text-white">Try again</button>
    </section>
  </main>;
}
