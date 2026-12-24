import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateStrongPage from "@/site-pages/MigrateStrongPage";

export const metadata = publicPageMetadata({
  path: "/migrate/strong",
  title: "How to Export Your Strong Data",
  description: "Step by step: export your Strong workouts to a CSV file and import every exercise, set and rep into Saker.",
});

export default function MigrateStrongRoute() {
  return <MigrateStrongPage />;
}
