import Link from "next/link";
import { Bike, CalendarPlus, Footprints } from "lucide-react";

import type { CtaAction } from "@/lib/app-hub/types";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";

const arenaActions = [
  { href: "/arena?mode=free_ride", label: "Free Ride", Icon: Bike },
  { href: "/arena?mode=free_run", label: "Free Run", Icon: Footprints },
];

export default function EmptyStatePlannerPrompt({ action }: { action: CtaAction }) {
  const arenaEnabled = isArenaEnabled();
  const secondaryActions = arenaEnabled ? arenaActions : [];

  return (
    <section className="relative overflow-hidden rounded-lg border border-dashed border-white/20 bg-[#09111c] p-6">
      <div
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,rgba(59,130,246,0.16),rgba(34,197,94,0.08)_52%,rgba(255,255,255,0.025))]"
        aria-hidden="true"
      />
      <div className="relative grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <div className="min-w-0">
          <p className="text-xs uppercase text-zinc-500">Up Next</p>
          <h2 className="mt-2 break-words text-2xl font-semibold text-white sm:text-3xl">
            No session planned
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-400">
            {arenaEnabled
              ? "Plan your first workout or jump into Arena. Complete a ride, run, or Builder session to unlock dashboard trends."
              : "Plan your first workout in Builder. Complete a ride, run, or strength session to unlock dashboard trends."}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row lg:justify-end">
          <Link
            href={action.href}
            prefetch={false}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-blue-300/30 bg-blue-500 px-4 text-sm font-semibold text-white shadow-lg shadow-blue-950/30 transition-colors hover:bg-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
          >
            <CalendarPlus className="size-4" aria-hidden="true" />
            {action.label}
          </Link>
          {secondaryActions.map(({ href, label, Icon }) => (
            <Link
              key={href}
              href={href}
              prefetch={false}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]"
            >
              <Icon className="size-4" aria-hidden="true" />
              {label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
