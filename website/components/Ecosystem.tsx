import React from 'react';
import { ArrowRight, Globe, Smartphone } from 'lucide-react';
import { appDownloadLinks, hasAnyDownload } from '@/lib/app-download';

const Ecosystem: React.FC = () => {
  const appAvailable = hasAnyDownload(appDownloadLinks());

  const products = [
    {
      name: 'Saker App',
      status: appAvailable ? 'Available now' : 'Early access',
      description: 'Use it for daily training, quick logging, and following the plan that matters today.',
      role: 'Everyday use, on the go.',
      icon: Smartphone,
      accent: 'text-primary',
      badge: appAvailable
        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
        : 'border-primary/25 bg-primary/10 text-primary',
    },
    {
      name: 'Saker Builder',
      status: 'Available now',
      description: 'Use it on the web for setup, editing, and structured planning before sending plans to the app.',
      role: 'Setup, editing, and management.',
      icon: Globe,
      accent: 'text-cyan-300',
      badge: 'border-cyan-400/25 bg-cyan-400/10 text-cyan-200',
    },
  ];

  return (
    <section
      id="ecosystem"
      className="relative overflow-hidden border-b border-border-dark bg-background-dark py-20 sm:py-24"
    >
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-primary/8 to-transparent" />
      </div>

      <div className="relative z-10 mx-auto max-w-[1280px] px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-3xl text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-border-dark bg-surface-dark/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
            Works Together
          </div>
          <h2 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
            Two places, one account.
          </h2>
          <p className="mt-5 text-base leading-8 text-slate-300">
            Train with the app and reach for the builder when you need more room. Both use the same
            Saker account, so a plan built on the web shows up on your phone.
          </p>
        </div>

        <div className="mx-auto mt-12 grid max-w-4xl gap-5 lg:grid-cols-2">
          {products.map((product, index) => (
            <div
              key={product.name}
              className="relative rounded-[2rem] border border-border-dark bg-surface-dark/35 p-8 shadow-[0_20px_60px_rgba(15,23,42,0.25)]"
            >
              {index < products.length - 1 && (
                <div className="absolute -right-4 top-1/2 hidden -translate-y-1/2 text-slate-600 lg:block">
                  <ArrowRight size={20} />
                </div>
              )}

              <div className="flex items-start justify-between gap-4">
                <div className={`flex h-14 w-14 items-center justify-center rounded-2xl bg-white/[0.04] ${product.accent}`}>
                  <product.icon size={28} />
                </div>
                <span
                  className={`rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] ${product.badge}`}
                >
                  {product.status}
                </span>
              </div>

              <h3 className="mt-6 font-headline text-3xl font-bold uppercase tracking-tight text-white">
                {product.name}
              </h3>
              <p className="mt-4 text-sm leading-7 text-slate-400">{product.description}</p>

              <div className="mt-6 rounded-2xl border border-white/5 bg-white/[0.03] px-4 py-3">
                <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-slate-500">
                  Role
                </p>
                <p className="mt-2 text-sm text-slate-300">{product.role}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

export default Ecosystem;
