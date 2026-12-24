import RaceTime from "@/components/calculators/RaceTime";
import CalculatorPage from "@/components/calculators/CalculatorPage";
import { calculator, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const { title, description, slug } = calculator("race-time");

export const metadata = publicPageMetadata({ path: calculatorPath(slug), title, description });

export default function Page() {
  return (
    <CalculatorPage
      slug={slug}
      tool={<RaceTime />}
      next={{ text: "Got a goal time? The free web builder has starter plans for a first 5K, a 10K and a half marathon.", label: "Open the plan builder", href: "/builder" }}
    >
      <h2>How it works</h2>
      <p>
        It uses Riegel&apos;s formula, which says that pace slows in a steady way as distance grows: double the distance and your time goes up by about
        2.08 times. The Saker app uses the same formula when it predicts a 5K or 10K from one of your runs.
      </p>
      <h2>What it can&apos;t tell you</h2>
      <p>
        It assumes you are trained for the distance. A 5K says a lot about a 10K and much less about a marathon, where most people without long
        runs behind them finish slower than predicted. Hills, heat and trails slow you down too. Use a race from the last couple of months, run
        flat out.
      </p>
    </CalculatorPage>
  );
}
