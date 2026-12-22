import Link from "next/link";
import { ExternalLink } from "lucide-react";

import OpsNav from "@/app/ops/_components/ops-nav";
import ResponsiveImage from "@/components/ResponsiveImage";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { getAttentionCounts } from "@/lib/admin/overview";
import { getAppUrl } from "@/lib/site-url";

/** The admin frame: the public site's header and colours, with the admin menu beside every page. */
export default async function AdminShell({ children }: { children: React.ReactNode }) {
  const counts = await getAttentionCounts().catch(() => ({}));

  return (
    <div className="ops-theme min-h-screen bg-background-dark text-white antialiased selection:bg-primary selection:text-white">
      <header className="sticky top-0 z-40 w-full border-b border-border-dark bg-background-dark/95 backdrop-blur supports-[backdrop-filter]:bg-background-dark/80">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link href="/ops" className="flex items-center gap-3 select-none">
            <ResponsiveImage width={40} height={40} loading="eager" src="/media/web_icon_nobg.png" alt="" className="size-10 object-contain" />
            <span className="text-lg font-bold tracking-wider text-white font-headline">SAKER</span>
            <span className="rounded-full border border-primary/40 bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.2em] text-primary">
              Admin
            </span>
          </Link>
          <nav aria-label="Saker sites" className="flex items-center gap-5 text-sm font-medium">
            <Link href="/" className="hidden items-center gap-1.5 text-slate-400 transition-colors hover:text-white sm:inline-flex">
              saker.fit <ExternalLink className="size-3.5" aria-hidden="true" />
            </Link>
            <a href={getAppUrl()} className="inline-flex items-center gap-1.5 text-slate-400 transition-colors hover:text-white">
              Web app <ExternalLink className="size-3.5" aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <div className="mx-auto grid w-full max-w-[1440px] grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10 lg:px-8 lg:py-10">
        <aside className="lg:sticky lg:top-26 lg:self-start">
          <OpsNav counts={counts} arenaEnabled={isArenaEnabled()} />
        </aside>
        <main className="min-w-0 space-y-6">{children}</main>
      </div>
    </div>
  );
}
