import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateFitNotesPage from "@/site-pages/MigrateFitNotesPage";

export const metadata = publicPageMetadata({
  path: "/migrate/fitnotes",
  title: "How to Export Your FitNotes Data",
  description: "Step by step: export your FitNotes workouts to a CSV file and import every exercise, set and rep into Saker.",
});

export default function MigrateFitNotesRoute() {
  return <MigrateFitNotesPage />;
}
