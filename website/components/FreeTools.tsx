import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { CALCULATORS, calculatorPath } from '@/lib/calculators/catalog';

const linkClass =
  'group flex items-center justify-between gap-3 rounded-xl border border-border-dark bg-surface-dark/40 px-5 py-4 font-semibold text-white transition-colors hover:border-primary/60';

/** The tools anyone can use without the app or an account. */
export default function FreeTools() {
  return (
    <section id="tools" className="border-b border-border-dark bg-background-dark py-16 sm:py-20">
      <div className="mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <h2 className="font-headline text-3xl font-bold tracking-tight text-white sm:text-4xl">Free tools, no account needed</h2>
        <p className="mt-4 max-w-2xl text-base leading-7 text-slate-300">Quick answers for your next set, meal or race.</p>
        <ul className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {CALCULATORS.map((tool) => (
            <li key={tool.slug}>
              <Link href={calculatorPath(tool.slug)} className={linkClass}>
                {tool.name}
                <ArrowRight className="size-4 shrink-0 text-primary transition-transform group-hover:translate-x-1" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
