import { notFound } from "next/navigation";

import { renderPerformanceRoute } from "@/app/(platform)/performance/_components/performance-route";
import type { PerformanceSection } from "@/lib/performance/types";

const routedSections = new Set<PerformanceSection>([
  "overview",
  "running",
  "strength",
  "hybrid",
  "records",
  "challenges",
  "badges",
  "passport",
]);

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const label = section.charAt(0).toUpperCase() + section.slice(1);
  return {
    title: routedSections.has(section as PerformanceSection)
      ? `${label} Performance`
      : "Performance",
  };
}

export default async function PerformanceSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!routedSections.has(section as PerformanceSection)) notFound();
  return renderPerformanceRoute(
    section as PerformanceSection,
    `/performance/${section}`,
  );
}
