import Plates from "@/components/calculators/Plates";
import CalculatorPage from "@/components/calculators/CalculatorPage";
import { calculator, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const { title, description, slug } = calculator("plates");

export const metadata = publicPageMetadata({ path: calculatorPath(slug), title, description });

export default function Page() {
  return (
    <CalculatorPage
      slug={slug}
      tool={<Plates />}
      next={{ text: "The Saker app has a plate calculator inside the workout screen.", label: "See what Saker does", href: "/" }}
    >
      <h2>How it works</h2>
      <p>
        Take the bar off the total, halve what is left, then load the heaviest plates first. Turn off any plate your gym doesn&apos;t have and the
        page works around it. When the weight can&apos;t be made exactly, it shows the closest load below and above.
      </p>
      <h2>Common loads with a 45 lb bar</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>135 lb: one 45 on each side</li>
        <li>185 lb: one 45 and one 25 on each side</li>
        <li>225 lb: two 45s on each side</li>
        <li>315 lb: three 45s on each side</li>
        <li>405 lb: four 45s on each side</li>
      </ul>
      <p>Bars vary. Specialty bars and home bars can be well off 45 lb, so weigh yours once if the number matters. Collars are not counted.</p>
    </CalculatorPage>
  );
}
