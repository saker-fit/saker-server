import React from 'react';
import { proOnSale } from "@/lib/pro/checkout";
import Link from 'next/link';
import { ArrowRight, CheckCircle2, Globe, Smartphone } from 'lucide-react';
import PhoneScreenshot from './PhoneScreenshot';
import StoreBadges from './StoreBadges';
import { appDownloadLinks, availabilityLabel, hasAnyDownload } from '@/lib/app-download';
import { getBuilderUrl } from '@/lib/site-url';

const Hero: React.FC = () => {
  const builderUrl = getBuilderUrl();
  const downloadLinks = appDownloadLinks();

  return (
    <section
      id="app"
      className="relative overflow-hidden border-b border-border-dark bg-background-dark py-20 sm:py-28"
    >
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_left,rgba(59,130,246,0.25),transparent_35%),radial-gradient(circle_at_bottom_right,rgba(56,189,248,0.16),transparent_30%)]" />
        <div className="absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-white/5 to-transparent" />
        <div className="saker-hero-grid absolute inset-0 opacity-[0.06]" />
        <div className="absolute left-[6%] top-[10%] h-40 w-40 rounded-full bg-cyan-400/10 blur-3xl" />
        <div className="absolute right-[10%] top-[18%] h-56 w-56 rounded-full bg-primary/15 blur-3xl" />
        <div className="absolute bottom-[12%] left-[40%] h-40 w-72 -translate-x-1/2 rounded-full bg-blue-500/10 blur-3xl" />
      </div>

      <div className="relative z-10 mx-auto grid max-w-[1280px] gap-14 px-4 sm:px-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:px-8">
        <div className="max-w-2xl">
          <div className="inline-flex items-center gap-2 rounded-full border border-primary/20 bg-primary/10 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.28em] text-primary">
            <Smartphone size={14} />
            App First
          </div>

          <h1 className="mt-6 font-headline text-5xl font-bold uppercase leading-none tracking-tight text-white sm:text-6xl lg:text-7xl">
            Saker starts
            <br />
            on your phone.
          </h1>

          <p className="mt-6 max-w-xl text-base leading-8 text-slate-300 sm:text-lg">
            Follow your plan, log sessions fast, and keep your training synced wherever you are.
            When you want more room to set things up, open Saker Builder on the web.
          </p>

          <div className="mt-8 flex flex-wrap gap-3 text-xs font-semibold uppercase tracking-[0.24em] text-slate-400">
            <span className="rounded-full border border-border-dark bg-surface-dark/60 px-4 py-2">
              {availabilityLabel(downloadLinks, proOnSale())}
            </span>
            <span className="rounded-full border border-border-dark bg-surface-dark/60 px-4 py-2">
              Web builder companion
            </span>
            <span className="rounded-full border border-border-dark bg-surface-dark/60 px-4 py-2">
              Sync when you are ready
            </span>
          </div>

          <div className="mt-10">
            <p className="mb-4 text-xs font-bold uppercase tracking-[0.28em] text-slate-400">
              {hasAnyDownload(downloadLinks) ? 'Download the app' : 'The app is coming soon'}
            </p>
            <StoreBadges />
          </div>

          <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-center">
            <a
              href={builderUrl}
              className="inline-flex h-12 items-center justify-center gap-2 rounded border border-border-dark bg-surface-dark/70 px-6 text-sm font-bold tracking-wide text-white transition-all hover:border-primary/50 hover:bg-surface-dark hover:shadow-[0_0_24px_rgba(59,130,246,0.15)]"
            >
              Open Saker Builder
              <ArrowRight size={16} />
            </a>
            <p className="text-sm text-slate-400">
              Prefer a bigger screen for setup and editing? Build on the web, then send plans to the app.
            </p>
          </div>
        </div>

        <div className="relative flex items-center justify-center lg:justify-end">
          <div className="w-full max-w-[680px]">
            <div className="grid items-end gap-5 sm:grid-cols-2">
              <PhoneScreenshot
                src="/media/app-screens/home-tophalf.jpg"
                alt="Saker home dashboard screen top half"
                className="mx-auto w-full max-w-[320px]"
              />
              <PhoneScreenshot
                src="/media/app-screens/home-bottomhalf.jpg"
                alt="Saker home dashboard screen bottom half"
                className="mx-auto w-full max-w-[320px]"
              />
            </div>

            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-2xl border border-primary/20 bg-surface-dark/90 p-4 shadow-[0_24px_60px_rgba(15,23,42,0.32)]">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.22em] text-primary">
                  <CheckCircle2 size={14} />
                  Today first
                </div>
                <p className="mt-3 text-sm text-slate-300">
                  Open the app and see today&apos;s session without digging through menus.
                </p>
              </div>

              <div className="rounded-2xl border border-cyan-400/20 bg-slate-950/90 p-4 shadow-[0_24px_60px_rgba(8,47,73,0.28)]">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.22em] text-cyan-300">
                  <Globe size={14} />
                  Builder sync
                </div>
                <p className="mt-3 text-sm text-slate-300">
                  Set up the week on the web, then keep moving on your phone.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default Hero;
