import React from 'react';
import { proOnSale } from "@/lib/pro/checkout";
import Link from 'next/link';
import { ArrowRight, Dumbbell, Footprints, UtensilsCrossed } from 'lucide-react';
import ResponsiveImage from './ResponsiveImage';
import StoreBadges from './StoreBadges';
import { appDownloadLinks, availabilityLabel, hasAnyDownload } from '@/lib/app-download';
import { getBuilderUrl } from '@/lib/site-url';

// One picture per word in the headline. Each is a crop of a real app screen.
const uses = [
  {
    name: 'Lift',
    detail: 'Log sets fast, with your last numbers, a rest timer and records.',
    icon: Dumbbell,
    image: '/media/app-screens/hero-lift.jpg',
    alt: 'Saker workout: bench press sets with weight, reps and a suggested next target',
  },
  {
    name: 'Run',
    detail: 'Plan runs beside your lifts. Record with GPS, or bring runs in from Apple Health or Health Connect.',
    icon: Footprints,
    image: '/media/app-screens/hero-run.jpg',
    alt: 'Saker planner: an easy run tomorrow, then a strength session and a bike ride',
  },
  {
    name: 'Eat',
    detail: 'Scan a barcode or search. Calorie targets follow your real weight trend.',
    icon: UtensilsCrossed,
    image: '/media/app-screens/hero-eat.jpg',
    alt: 'Saker food diary: calories, protein, fat and carbs for the day above the meals logged',
  },
];

const Hero: React.FC = () => {
  const builderUrl = getBuilderUrl();
  const downloadLinks = appDownloadLinks();
  const appAvailable = hasAnyDownload(downloadLinks);

  return (
    <section
      id="app"
      className="relative overflow-hidden border-b border-border-dark bg-background-dark py-8 sm:py-14"
    >
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.25),transparent_35%),radial-gradient(circle_at_bottom_right,rgba(56,189,248,0.16),transparent_30%)]" />
        <div className="absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-white/5 to-transparent" />
      </div>

      <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <p className="text-sm font-semibold text-primary">
          <span>{availabilityLabel(downloadLinks, proOnSale())}</span>
          {appAvailable ? null : <span className="font-normal text-slate-300"> · iPhone first, then Android</span>}
        </p>

        <h1 className="mt-3 font-headline text-4xl font-bold leading-[1.05] tracking-tight text-white sm:text-6xl">
          Lift, run and eat
          <br />
          in one app, free.
        </h1>

        <p className="mt-4 max-w-2xl text-base leading-7 text-slate-300 sm:text-lg sm:leading-8">
          Saker is a lifting log, a food diary and a training plan in one place. Tracking is free, with no ads and no limits.
        </p>

        <div className="mt-6 flex flex-col gap-x-6 gap-y-3 sm:flex-row sm:items-center">
          {appAvailable ? (
            <StoreBadges />
          ) : (
            <Link
              href="/login?mode=create"
              className="inline-flex h-12 items-center justify-center rounded-lg bg-primary px-6 text-base font-semibold text-white transition-colors hover:bg-blue-500"
            >
              Create a free account
            </Link>
          )}
          <a
            href={builderUrl}
            className="inline-flex min-h-11 items-center justify-center gap-2 text-base font-medium text-slate-200 underline underline-offset-4 hover:text-white"
          >
            Build a plan on the web
            <ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>

        <ul className="mt-6 grid gap-4 sm:mt-10 sm:grid-cols-3 sm:gap-6">
          {uses.map((use) => (
            <li
              key={use.name}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] overflow-hidden rounded-2xl border border-border-dark bg-surface-dark/60 sm:flex sm:flex-col"
            >
              <div className="p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-xl font-semibold text-white">
                  <use.icon size={20} className="shrink-0 text-primary" aria-hidden="true" />
                  {use.name}
                </h2>
                <p className="mt-1.5 text-sm leading-6 text-slate-300">{use.detail}</p>
              </div>
              <ResponsiveImage
                src={use.image}
                alt={use.alt}
                width={940}
                height={1000}
                loading="eager"
                sizes="(max-width: 640px) 50vw, 400px"
                className="h-full min-h-0 w-full bg-black object-cover object-top sm:mt-auto sm:h-auto"
              />
            </li>
          ))}
        </ul>

        <p className="mt-7 text-sm leading-6 text-slate-400">
          Racing? Keep every finish in your Event Passport and earn a medal for it. Coming from Hevy, Strong, MyFitnessPal,
          MacroFactor or Strava?{' '}
          <Link href="/help/import-history" className="font-medium text-slate-200 underline underline-offset-4 hover:text-white">Bring your history</Link>.
        </p>
      </div>
    </section>
  );
};

export default Hero;
