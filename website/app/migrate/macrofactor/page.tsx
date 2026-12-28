import { publicPageMetadata } from "@/lib/seo/page-metadata";
import MigrateMacroFactorPage from "@/site-pages/MigrateMacroFactorPage";

export const metadata = publicPageMetadata({
  path: "/migrate/macrofactor",
  title: "How to Export Your MacroFactor Data",
  description: "Step by step: export your MacroFactor food log to a spreadsheet and import calories and macros into Saker.",
});

export default function MigrateMacroFactorRoute() {
  return <MigrateMacroFactorPage />;
}
