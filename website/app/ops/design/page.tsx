import type { Metadata } from "next";
import Link from "next/link";

import DesignWorkspace from "@/app/ops/design/DesignWorkspace";
import { requireAdminPage } from "@/lib/auth/admin";

export const metadata: Metadata = {
  title: "Ops Design",
  description: "Internal admin design utility for preparing website-ready screenshot assets.",
  robots: {
    index: false,
    follow: false,
  },
};

export default async function OpsDesignPage() {
  await requireAdminPage("/ops/design");

  return (
    <>
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Ops / Design</p>
        <h1 className="mt-3 text-3xl font-semibold">Internal design workspace</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-builder-muted">
          Turn raw app screenshots into lightweight website assets with fixed presets and local PNG
          export. Files stay in the browser for this v1 utility.
        </p>
        <div className="mt-4">
          <Link
            href="/ops"
            className="rounded-xl border border-builder-border px-4 py-2 text-sm text-builder-text"
          >
            Back to Ops
          </Link>
        </div>
      </section>

      <DesignWorkspace />
    </>
  );
}
