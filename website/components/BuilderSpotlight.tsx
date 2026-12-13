import React from 'react';
import Link from 'next/link';
import { ArrowRight, Globe, Send, Sparkles, SquarePen } from 'lucide-react';
import { getBuilderUrl } from '@/lib/site-url';

const builderFeatures = [
  {
    title: 'Set up faster',
    description: 'Map out a week block or training plan with more space and structure.',
    icon: Globe,
  },
  {
    title: 'Edit more clearly',
    description: 'Use a larger screen when the work is detailed, repetitive, or easier to compare side by side.',
    icon: SquarePen,
  },
  {
    title: 'Bring in AI or templates',
    description: 'Start from a generated plan or manual structure, then refine it before it hits the app.',
    icon: Sparkles,
  },
  {
    title: 'Send to device',
    description: 'Once the plan looks right, push it into the mobile app and use it there.',
    icon: Send,
  },
];

const BuilderSpotlight: React.FC = () => {
  const builderUrl = getBuilderUrl();

  return (
    <section className="relative overflow-hidden border-b border-border-dark bg-slate-950 py-20 sm:py-24">
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.16),transparent_32%),radial-gradient(circle_at_bottom_left,rgba(15,118,110,0.14),transparent_30%)]" />
      </div>

      <div className="relative z-10 mx-auto grid max-w-[1380px] gap-12 px-4 sm:px-6 lg:grid-cols-[minmax(0,1.18fr)_minmax(0,0.82fr)] lg:px-8">
        <div className="order-2 lg:order-1">
          <div className="space-y-6">
            <div className="overflow-hidden rounded-[2rem] border border-builder-border bg-builder-surface/90 shadow-[0_40px_100px_rgba(0,0,0,0.45)]">
              <div className="flex items-center gap-2 border-b border-builder-border px-5 py-4">
                <div className="flex gap-2">
                  <span className="h-3 w-3 rounded-full bg-rose-400/70" />
                  <span className="h-3 w-3 rounded-full bg-amber-300/70" />
                  <span className="h-3 w-3 rounded-full bg-emerald-400/70" />
                </div>
                <div className="rounded-full border border-builder-border bg-builder-bg px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-builder-text-secondary">
                  Saker Builder / Week view
                </div>
              </div>

              <img
                src="/media/builder-screens/web-builder.png"
                alt="Saker Builder week planning interface"
                className="block w-full"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-[minmax(0,0.62fr)_minmax(0,0.38fr)]">
              <div className="rounded-2xl border border-builder-border bg-builder-bg px-5 py-4">
                <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-builder-text-secondary">
                  Structured week building
                </p>
                <p className="mt-2 text-sm leading-7 text-builder-text">
                  Lay out sessions across the full week, compare workload at a glance, and make edits without compressing the plan into a phone-sized surface.
                </p>
              </div>

              <div className="overflow-hidden rounded-[1.6rem] border border-builder-border bg-builder-surface/90 shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
                <div className="border-b border-builder-border px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.22em] text-builder-text-secondary">
                  Nutrition controls
                </div>
                <img
                  src="/media/builder-screens/web-builder-nutrition.png"
                  alt="Saker Builder nutrition day editor"
                  className="block w-full"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="order-1 lg:order-2">
          <div className="inline-flex items-center gap-2 rounded-full border border-builder-border bg-builder-surface/70 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-builder-accent">
            Web Builder
          </div>
          <h2 className="mt-5 max-w-xl font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
            Prefer a larger screen? Build on the web.
          </h2>
          <p className="mt-5 max-w-xl text-base leading-8 text-slate-300">
            Saker Builder is the companion workspace for setup, editing, and structured planning.
            Build with more room on the web, then move back to the app for the day-to-day work.
          </p>

          <div className="mt-8 grid gap-4">
            {builderFeatures.map((feature) => (
              <div
                key={feature.title}
                className="rounded-3xl border border-border-dark bg-surface-dark/30 p-5"
              >
                <div className="flex items-start gap-4">
                  <div className="mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-builder-accent/15 text-builder-accent">
                    <feature.icon size={20} />
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-white">{feature.title}</h3>
                    <p className="mt-2 text-sm leading-7 text-slate-400">{feature.description}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-8">
            <a
              href={builderUrl}
              className="inline-flex h-12 items-center justify-center gap-2 rounded border border-builder-accent/30 bg-builder-accent px-6 text-sm font-bold tracking-wide text-white transition-all hover:bg-builder-accent-hover hover:shadow-[0_0_30px_rgba(59,130,246,0.25)]"
            >
              Open Saker Builder
              <ArrowRight size={16} />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
};

export default BuilderSpotlight;
