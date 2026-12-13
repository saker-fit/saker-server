import React from 'react';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import StoreBadges from './StoreBadges';
import { appDownloadLinks, hasAnyDownload } from '@/lib/app-download';
import { getBuilderUrl } from '@/lib/site-url';

const FinalCTA: React.FC = () => {
  const builderUrl = getBuilderUrl();
  const appAvailable = hasAnyDownload(appDownloadLinks());

  return (
    <section id="get-started" className="relative overflow-hidden bg-background-dark py-20 sm:py-24">
      <div className="absolute inset-0 pointer-events-none select-none">
        <div className="absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-primary/10 to-transparent" />
        <div className="absolute left-1/2 top-1/2 h-64 w-[80%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/10 blur-[110px]" />
      </div>

      <div className="relative z-10 mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
        <div className="rounded-[2.5rem] border border-primary/20 bg-[linear-gradient(180deg,rgba(15,23,42,0.95),rgba(30,41,59,0.78))] px-6 py-10 text-center shadow-[0_30px_80px_rgba(15,23,42,0.45)] sm:px-10 sm:py-12">
          <p className="text-xs font-bold uppercase tracking-[0.3em] text-primary">Start with Saker</p>
          <h2 className="mt-5 font-headline text-4xl font-bold uppercase tracking-tight text-white sm:text-5xl">
            {appAvailable
              ? 'Use the app today. Build deeper on the web.'
              : 'Plan on the web today. Train with the app soon.'}
          </h2>
          <p className="mx-auto mt-5 max-w-2xl text-base leading-8 text-slate-300">
            {appAvailable
              ? 'Saker works in two places: the app for everyday training and the builder for larger-screen planning.'
              : 'Saker Builder is open on the web now. The app for everyday training is in early access.'}
          </p>

          <div className="mt-10">
            <StoreBadges centered />
          </div>

          <div className="mt-6">
            <a
              href={builderUrl}
              className="inline-flex h-12 items-center justify-center gap-2 rounded border border-border-dark bg-surface-dark/70 px-6 text-sm font-bold tracking-wide text-white transition-all hover:border-primary/50 hover:bg-surface-dark hover:shadow-[0_0_24px_rgba(59,130,246,0.16)]"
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

export default FinalCTA;
