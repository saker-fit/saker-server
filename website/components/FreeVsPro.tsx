import React from 'react';
import { Check, Sparkles } from 'lucide-react';

// What is free and what Saker Pro adds. Mirrors the store listing
// (sakerpro-android docs/launch-kit/LISTING_COPY.md, "WHAT IS FREE"): tracking
// is free with no ads, and Pro pays only for the built-in AI. No prices here:
// the store sets and shows them in the app.

const FREE_ITEMS = [
  'Lifting log with history, records and a demo for each exercise',
  'GPS recording for runs, walks, hikes and rides',
  'Food diary with barcode scanning, custom foods, water and fasting',
  'Planner and the web Builder, with starter plans to send to your phone',
  'Apple Health and Health Connect sync, weight trend and weekly check-ins',
  'Event Passport, friends, clubs and challenges',
  'Imports from other apps and a full data download on the web',
  'Basic AI on phones with their own AI model: describe a meal, summaries of your day and week',
  'AI with your own API key, or by connecting your own ChatGPT or Claude',
  'Share cards and Year in Review',
];

const PRO_ITEMS = [
  'Built-in AI with nothing to set up',
  'Ask about your training and food, using your own data',
  'Log a meal by describing it, by voice or with a photo',
  'Plan changes it proposes, which you approve before anything is saved',
  'Color themes, home screen icons, medal frames and rest-timer sounds',
];

const FreeVsPro: React.FC = () => (
  <section
    id="pricing"
    className="relative overflow-hidden border-b border-border-dark bg-background-dark py-20 sm:py-24"
  >
    <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl text-center">
        <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
          Free and Pro
        </div>
        <h2 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
          Tracking is free. AI is optional.
        </h2>
        <p className="mt-5 text-base leading-8 text-slate-300">
          Everything you log, plan and track in Saker is free, with no ads and no limits on tracking. Saker Pro pays for one
          thing: built-in AI, which costs money every time it runs, with a few extras on top.
        </p>
      </div>

      <div className="mx-auto mt-12 grid max-w-4xl gap-5 lg:grid-cols-2">
        <div className="rounded-[2rem] border border-border-dark bg-surface-dark/35 p-8">
          <p className="text-xs font-bold uppercase tracking-[0.24em] text-emerald-300">Free</p>
          <h3 className="mt-2 text-2xl font-bold text-white">Saker</h3>
          <p className="mt-2 text-sm leading-6 text-slate-400">Every feature you train with.</p>
          <ul className="mt-6 space-y-3">
            {FREE_ITEMS.map((item) => (
              <li key={item} className="flex gap-3 text-sm leading-6 text-slate-200">
                <Check className="mt-0.5 size-4 shrink-0 text-emerald-300" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-[2rem] border border-primary/30 bg-primary/[0.06] p-8">
          <p className="text-xs font-bold uppercase tracking-[0.24em] text-primary">Optional</p>
          <h3 className="mt-2 flex items-center gap-2 text-2xl font-bold text-white">
            Saker Pro
            <Sparkles className="size-5 text-primary" aria-hidden="true" />
          </h3>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Monthly or yearly, bought in the app. The price is shown there before you subscribe.
          </p>
          <ul className="mt-6 space-y-3">
            {PRO_ITEMS.map((item) => (
              <li key={item} className="flex gap-3 text-sm leading-6 text-slate-200">
                <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
          <p className="mt-6 text-xs leading-5 text-slate-500">
            Cancel any time in your App Store account settings (or Google Play, once Saker is there).
          </p>
        </div>
      </div>
    </div>
  </section>
);

export default FreeVsPro;
