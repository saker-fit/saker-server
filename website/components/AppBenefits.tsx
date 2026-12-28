import React from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import PhoneScreenshot from './PhoneScreenshot';

const AppBenefits: React.FC = () => {
  return (
    <section className="relative overflow-hidden border-b border-border-dark bg-background-dark py-20 sm:py-24">
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-y-0 right-0 w-1/2 bg-gradient-to-l from-primary/8 to-transparent" />
        <div
          className="saker-product-dots absolute inset-0 opacity-[0.04]"
        />
      </div>

      <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
            Daily Execution
          </div>
          <h2 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
            Built for the part of training you actually repeat.
          </h2>
          <p className="mt-5 text-base leading-8 text-slate-300">
            Open the app, see the plan, log the work, and move on. The mobile experience should
            feel fast when you are in the gym or between sessions, not like a miniature spreadsheet.
          </p>
        </div>

        <div className="mt-16 grid gap-12 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:items-center">
          <div className="grid gap-5 sm:grid-cols-2">
            <PhoneScreenshot
              src="/media/app-screens/activity-plan.jpg"
              alt="Saker planner with this week's calendar and the next rides, lifts and runs"
              className="mx-auto w-full max-w-[300px]"
            />
            <PhoneScreenshot
              src="/media/app-screens/workouts.jpg"
              alt="Saker workout history with runs, a sauna and lifting sessions"
              className="mx-auto w-full max-w-[300px]"
            />
          </div>

          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
              Planner + History
            </div>
            <h3 className="mt-5 font-headline text-3xl font-bold uppercase tracking-tight text-white sm:text-4xl">
              See what is next and what you already did.
            </h3>
            <p className="mt-5 max-w-2xl text-base leading-8 text-slate-300">
              The planner keeps the next session obvious. History keeps the last sessions easy to
              review. You should not need extra taps or another app just to stay oriented.
            </p>

            <div className="mt-8 space-y-4">
              {[
                'See upcoming sessions immediately instead of navigating through setup screens.',
                'Keep workout history readable so previous work informs the next session.',
                'Use the phone for execution while larger planning stays on the web.',
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-start gap-3 rounded-2xl border border-white/5 bg-white/[0.03] px-4 py-4"
                >
                  <ArrowRight size={16} className="mt-1 shrink-0 text-primary" />
                  <p className="text-sm leading-7 text-slate-300">{item}</p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-16 grid gap-12 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)] lg:items-center">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
              Live Logging
            </div>
            <h3 className="mt-5 font-headline text-3xl font-bold uppercase tracking-tight text-white sm:text-4xl">
              Track the session while you are still in it.
            </h3>
            <p className="mt-5 max-w-2xl text-base leading-8 text-slate-300">
              Logging needs to stay out of the way. Sets, reps, timers, and rest should all be
              visible without compressing the workout into a cluttered interface.
            </p>

            <div className="mt-8 space-y-4">
              {[
                'Keep the active exercise, previous work, and next input on one screen.',
                'Use clear rest timing and quick confirmations between sets.',
                'Stay in motion instead of treating logging like admin work.',
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-start gap-3 rounded-2xl border border-white/5 bg-white/[0.03] px-4 py-4"
                >
                  <CheckCircle2 size={16} className="mt-1 shrink-0 text-primary" />
                  <p className="text-sm leading-7 text-slate-300">{item}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-center">
            <PhoneScreenshot
              src="/media/app-screens/lift-log.jpg"
              alt="Saker workout screen with bench press sets, the next target and the rest timer"
              className="w-full max-w-[360px]"
            />
          </div>
        </div>
      </div>
    </section>
  );
};

export default AppBenefits;
