import OneRepMax from "@/components/calculators/OneRepMax";
import CalculatorPage from "@/components/calculators/CalculatorPage";
import { calculator, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const { title, description, slug } = calculator("one-rep-max");

export const metadata = publicPageMetadata({ path: calculatorPath(slug), title, description });

export default function Page() {
  return (
    <CalculatorPage
      slug={slug}
      tool={<OneRepMax />}
      next={{ text: "Saker works this out for every exercise you log and keeps your best on a graph. It is free.", label: "See what Saker does", href: "/" }}
    >
      <h2>How it works</h2>
      <p>
        The main number uses the Epley formula: weight times one plus reps divided by 30. It is the same formula the Saker app shows on each
        exercise, so your numbers match.
      </p>
      <p>
        To warm up for a heavy day, use the table: most strength work sits between 75% and 90% of your max, and sets for size usually sit
        between 60% and 80%.
      </p>
      <h2>What it can&apos;t tell you</h2>
      <p>
        It is an estimate. It works best on barbell lifts with a hard set of 3 to 6 reps, stopped when another good rep was not there. It tends
        to be off for small isolation lifts, for long sets, and on a tired day. Test a true max with a spotter or safety bars.
      </p>
    </CalculatorPage>
  );
}
