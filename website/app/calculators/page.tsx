import { ArrowRight } from "lucide-react";
import Link from "next/link";

import PublicPage from "@/components/public/PublicPage";
import { CALCULATORS, calculatorPath } from "@/lib/calculators/catalog";
import { publicPageMetadata } from "@/lib/seo/page-metadata";

export const metadata = publicPageMetadata({
  path: "/calculators",
  title: "Free Fitness Calculators",
  description: "Free calculators for lifting, food and running: one-rep max, barbell plates, calories and macros, pace, and race times. No account needed.",
});

export default function CalculatorsPage() {
  return (
    <PublicPage
      title="Free fitness calculators"
      intro="For lifting, food and running. They work in your browser, need no account, and nothing you type is sent to us."
      path="/calculators"
    >
      <ul className="grid gap-4 sm:grid-cols-2">
        {CALCULATORS.map((item) => (
          <li key={item.slug}>
            <Link
              href={calculatorPath(item.slug)}
              className="group flex h-full flex-col rounded-2xl border border-border-dark bg-surface-dark/40 p-5 transition-colors hover:border-primary/60 sm:p-6"
            >
              <h2 className="flex items-center justify-between gap-3 text-lg font-semibold text-white">
                {item.name}
                <ArrowRight className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-1" aria-hidden="true" />
              </h2>
              <p className="mt-2 text-sm leading-6 text-slate-300">{item.summary}</p>
            </Link>
          </li>
        ))}
      </ul>
    </PublicPage>
  );
}
