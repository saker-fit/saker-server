import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigratePage from "@/site-pages/MigratePage";

export const metadata = publicPageMetadata({
  path: "/migrate",
  title: "Import from Hevy, MyFitnessPal and other apps",
  description: "Bring your workout and food history into Saker from a Hevy, Strong, FitNotes, MacroFactor, Cronometer or MyFitnessPal export file. Free, and importing twice adds nothing twice.",
});

export default function MigrateRoute() {
  return <MigratePage />;
}
