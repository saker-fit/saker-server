import RunningPace from "@/components/calculators/RunningPace";
import CalculatorPage from "@/components/calculators/CalculatorPage";
import { calculator, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const { title, description, slug } = calculator("running-pace");

export const metadata = publicPageMetadata({ path: calculatorPath(slug), title, description });

export default function Page() {
  return (
    <CalculatorPage
      slug={slug}
      tool={<RunningPace />}
      next={{ text: "Want a plan to hit that pace? The free web builder has starter plans for a first 5K, a 10K and a half marathon.", label: "Open the plan builder", href: "/builder" }}
    >
      <h2>How to use it</h2>
      <p>
        Pick what you want to know, then fill in the other two. The split table shows what the clock should read at every mile or kilometer if you
        hold an even pace.
      </p>
      <h2>On race day</h2>
      <p>
        Courses are measured along the shortest line, so most runners cover a little more than the race distance. Your watch will often show the
        finish early. Aim a few seconds per mile faster than the pace here to be safe, and start slower than you feel like: the first mile is
        where most races are lost.
      </p>
    </CalculatorPage>
  );
}
