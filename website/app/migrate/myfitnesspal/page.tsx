import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateMyFitnessPalPage from "@/site-pages/MigrateMyFitnessPalPage";

export const metadata = publicPageMetadata({
  path: "/migrate/myfitnesspal",
  title: "How to Export Your MyFitnessPal Data",
  description: "Step by step: export your MyFitnessPal meals and weigh-ins and import them into Saker.",
});

export default function MigrateMyFitnessPalRoute() {
  return <MigrateMyFitnessPalPage />;
}
