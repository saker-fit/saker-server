import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateHevyPage from "@/site-pages/MigrateHevyPage";

export const metadata = publicPageMetadata({
  path: "/migrate/hevy",
  title: "How to Export Your Hevy Data",
  description: "Step by step: export your Hevy workouts to a CSV file and import every exercise, set and rep into Saker.",
});

export default function MigrateHevyRoute() {
  return <MigrateHevyPage />;
}
