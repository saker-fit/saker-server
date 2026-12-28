import React from 'react';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import PhoneScreenshot from './PhoneScreenshot';

const mobileFeatures = [
  {
    eyebrow: 'Nutrition',
    title: 'Track intake without losing the training context.',
    description:
      'Nutrition should feel like part of the same system, not a separate app. Keep calories, macros, meals, and daily progress in the same mobile flow.',
    bullets: [
      'See macro progress and meals in one screen.',
      'Keep daily nutrition attached to the actual training day.',
      'Make food logging fast enough to use consistently.',
    ],
    image: '/media/app-screens/food-log.jpg',
    alt: 'Saker nutrition page with calories, macros and the meals of the day',
    imageOnRight: true,
  },
  {
    eyebrow: 'Fasting',
    title: 'Use fasting as part of the plan, not as a disconnected timer.',
    description:
      'When fasting matters to the overall approach, it should live next to nutrition and recovery instead of being handled in another tool.',
    bullets: [
      'Start and track fasting windows inside the app.',
      'Keep fasting history tied to the same daily workflow.',
      'Avoid splitting nutrition behavior across multiple products.',
    ],
    image: '/media/app-screens/fasting-log.jpg',
    alt: 'Saker fasting page with a running 16-hour fast',
    imageOnRight: false,
  },
  {
    eyebrow: 'Strategy',
    title: 'Keep the calorie target anchored to actual data.',
    description:
      'Daily nutrition targets should not be static guesses. The Targets page makes the TDEE logic visible so adjustments feel deliberate rather than arbitrary.',
    bullets: [
      'Show estimated TDEE and intake context together.',
      'Keep the weekly plan visible at the same time as the target.',
      'Make the nutrition strategy understandable at a glance.',
    ],
    image: '/media/app-screens/tdee-strategy.jpg',
    alt: 'Saker Targets page with estimated TDEE, average intake and the calorie plan for the week',
    imageOnRight: true,
  },
];

const Showcase: React.FC = () => {
  return (
    <section
      id="features"
      className="relative overflow-hidden border-b border-border-dark bg-background-dark py-20 sm:py-24"
    >
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(59,130,246,0.12),transparent_32%),radial-gradient(circle_at_bottom_left,rgba(14,165,233,0.1),transparent_26%)]" />
      </div>

      <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
            Product Walkthrough
          </div>
          <h2 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
            One app for the parts that happen every day.
          </h2>
          <p className="mt-5 text-base leading-8 text-slate-300">
            Training, nutrition, fasting, and strategy should feel connected. The mobile product
            works best when each part is visible at real size and explained in context.
          </p>
        </div>

        <div className="mt-16 space-y-16">
          {mobileFeatures.map((feature) => (
            <div
              key={feature.title}
              className={`grid gap-12 rounded-[2.25rem] border border-border-dark bg-surface-dark/30 p-6 shadow-[0_28px_70px_rgba(15,23,42,0.3)] lg:p-8 ${
                feature.imageOnRight
                  ? 'lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)]'
                  : 'lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]'
              }`}
            >
              {feature.imageOnRight ? (
                <>
                  <div>
                    <p className="text-sm font-bold uppercase tracking-[0.26em] text-primary">
                      {feature.eyebrow}
                    </p>
                    <h3 className="mt-4 font-headline text-3xl font-bold uppercase tracking-tight text-white sm:text-4xl">
                      {feature.title}
                    </h3>
                    <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-400 sm:text-base">
                      {feature.description}
                    </p>

                    <div className="mt-8 space-y-4">
                      {feature.bullets.map((item) => (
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

                  <div className="flex items-center justify-center">
                    <PhoneScreenshot
                      src={feature.image}
                      alt={feature.alt}
                      className="w-full max-w-[340px]"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-center">
                    <PhoneScreenshot
                      src={feature.image}
                      alt={feature.alt}
                      className="w-full max-w-[340px]"
                    />
                  </div>

                  <div>
                    <p className="text-sm font-bold uppercase tracking-[0.26em] text-primary">
                      {feature.eyebrow}
                    </p>
                    <h3 className="mt-4 font-headline text-3xl font-bold uppercase tracking-tight text-white sm:text-4xl">
                      {feature.title}
                    </h3>
                    <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-400 sm:text-base">
                      {feature.description}
                    </p>

                    <div className="mt-8 space-y-4">
                      {feature.bullets.map((item) => (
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
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Showcase;
