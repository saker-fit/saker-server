import { renderPerformanceRoute } from "@/app/(platform)/performance/_components/performance-route";

export const metadata = {
  title: "Performance",
  description:
    "Saker Attributes, running and strength analysis, records, and personal Trials.",
};

export const dynamic = "force-dynamic";

export default async function PerformanceOverviewPage() {
  return renderPerformanceRoute("overview", "/performance");
}
