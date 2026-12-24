import Link from "next/link";
import type { ReactNode } from "react";

import JsonLd from "@/components/JsonLd";
import PublicPage from "@/components/public/PublicPage";
import { CALCULATORS, calculator, calculatorPath, type CalculatorSlug } from "@/lib/calculators/catalog";
import { getSiteUrl } from "@/lib/site-url";

type Props = {
  slug: CalculatorSlug;
  tool: ReactNode;
  /** How the number is worked out and what it can't tell you. */
  children: ReactNode;
  next: { text: string; label: string; href: string };
};

export default function CalculatorPage({ slug, tool, children, next }: Props) {
  const item = calculator(slug);
  const path = calculatorPath(slug);
  return (
    <PublicPage title={item.name} intro={item.summary} path={path} crumbs={[{ label: "Calculators", href: "/calculators" }]}>
      {tool}
      <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.6fr)]">
        <div className="space-y-4 text-base leading-7 text-slate-300 [&_h2]:pt-2 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-white">{children}</div>
        <aside className="space-y-6">
          <div className="rounded-2xl border border-border-dark bg-surface-dark/40 p-5">
            <p className="text-sm leading-6 text-slate-300">{next.text}</p>
            <Link
              href={next.href}
              className="mt-4 inline-flex h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-white transition-colors hover:bg-blue-500"
            >
              {next.label}
            </Link>
          </div>
          <nav aria-label="Other calculators">
            <p className="text-sm font-semibold text-white">Other calculators</p>
            <ul className="mt-3 space-y-2 text-sm">
              {CALCULATORS.filter((other) => other.slug !== slug).map((other) => (
                <li key={other.slug}>
                  <Link href={calculatorPath(other.slug)} className="text-slate-300 underline-offset-4 hover:text-white hover:underline">{other.name}</Link>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
      </div>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebApplication",
          name: item.name,
          description: item.description,
          url: `${getSiteUrl()}${path}`,
          applicationCategory: "HealthApplication",
          operatingSystem: "Any",
          offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        }}
      />
    </PublicPage>
  );
}
