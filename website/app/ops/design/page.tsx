import type { Metadata } from "next";
import PageHeader from "@/app/ops/_components/page-header";

import DesignWorkspace from "@/app/ops/design/DesignWorkspace";
import { requireAdminPage } from "@/lib/auth/admin";

export const metadata: Metadata = {
  title: "Screenshot studio",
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
      <PageHeader
        eyebrow="Tools"
        title="Screenshot studio"
        description="Turn raw app screenshots into light website and store images with fixed presets. Files stay in your browser; nothing is uploaded."
      />

      <DesignWorkspace />
    </>
  );
}
