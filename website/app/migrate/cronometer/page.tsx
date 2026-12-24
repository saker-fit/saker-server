import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateCronometerPage from "@/site-pages/MigrateCronometerPage";

export const metadata = publicPageMetadata({
  path: "/migrate/cronometer",
  title: "How to Export Your Cronometer Data",
  description: "Step by step: export your Cronometer food diary and weigh-ins and import them into Saker.",
});

export default function MigrateCronometerRoute() {
  return <MigrateCronometerPage />;
}
