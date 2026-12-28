import Calories from "@/components/calculators/Calories";
import CalculatorPage from "@/components/calculators/CalculatorPage";
import { calculator, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

const { title, description, slug } = calculator("calories");

export const metadata = publicPageMetadata({ path: calculatorPath(slug), title, description });

export default function Page() {
  return (
    <CalculatorPage
      slug={slug}
      tool={<Calories />}
      next={{ text: "Saker starts from this estimate, then adjusts it to your own weight trend and food log each week. It is free.", label: "How Saker adjusts it", href: "/help/calorie-target" }}
    >
      <h2>How it works</h2>
      <p>
        Your resting burn comes from the Mifflin-St Jeor equation, which uses weight, height, age and sex. That is multiplied by a factor for how
        active you are. A pound of body weight is counted as about 3,500 calories, spread over the week.
      </p>
      <p>
        Protein is set at 1.8 g per kilogram of body weight (about 0.8 g per pound) and capped at 35% of calories. Fat is 28% of calories, and
        carbs fill the rest. Move carbs and fat around to suit how you like to eat.
      </p>
      <h2>What it can&apos;t tell you</h2>
      <p>
        Two people with the same numbers can differ by several hundred calories a day. Treat this as a first guess, eat to it for two or three
        weeks, then change it by what the scale does.
      </p>
      <p>
        It is general information, not medical advice. It isn&apos;t meant for anyone under 18, pregnant or breastfeeding, or who has or has had an
        eating disorder. In those cases, ask a doctor or dietitian.
      </p>
    </CalculatorPage>
  );
}
