import Link from "next/link";

/** Building blocks shared by the analysis pages (Body, Strength, a session). Server components. */

export const formatNumber = (value: number | null, decimals = 0) =>
  value === null ? "–" : value.toLocaleString("en-US", { maximumFractionDigits: decimals });

export const formatSigned = (value: number | null, decimals = 0) =>
  value === null ? null : (value > 0 ? "+" : value < 0 ? "−" : "") + Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: decimals });

/** "Nov 3" from a YYYY-MM-DD key; with `year`, "Nov 3, 2026". */
export const formatDayKey = (key: string, year = false) => {
  const date = new Date(key + "T00:00:00Z");
  return Number.isNaN(date.getTime())
    ? key
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: year ? "numeric" : undefined, timeZone: "UTC" });
};

export function Card({ id, eyebrow, title, aside, children }: { id: string; eyebrow: string; title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="rounded-lg border border-white/10 bg-white/[0.03] p-4 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-zinc-500">{eyebrow}</p>
          <h2 id={id} className="mt-1 text-xl font-semibold text-white">{title}</h2>
        </div>
        {aside ? <div className="text-xs text-zinc-500">{aside}</div> : null}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-white/10 px-4 py-6 text-sm leading-6 text-zinc-400">{children}</p>
  );
}

export function Tile({ label, value, unit, detail }: { label: string; value: string; unit?: string; detail?: string | null }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.035] p-4">
      <p className="text-xs text-zinc-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold text-white">
        {value}
        {unit && value !== "–" ? <span className="ml-1 text-sm font-normal text-zinc-400">{unit}</span> : null}
      </p>
      {detail ? <p className="mt-1 text-xs leading-5 text-zinc-500">{detail}</p> : null}
    </div>
  );
}

/** Shown in place of a page whose data could not be read, so a failed read is not mistaken for "not found". */
export function LoadProblem({ backHref, backLabel }: { backHref: string; backLabel: string }) {
  return (
    <main className="mx-auto w-full max-w-[1100px] px-4 py-5 sm:px-6 lg:px-8">
      <p className="text-sm">
        <Link href={backHref} prefetch={false} className="text-zinc-400 underline-offset-4 hover:text-white hover:underline">
          ← {backLabel}
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-white">This could not be loaded just now</h1>
      <div className="mt-4">
        <Empty>Nothing is lost. Try again in a few minutes.</Empty>
      </div>
    </main>
  );
}

/** Links that switch the date range; the current one is marked for assistive technology. */
export function RangeNav<Range extends string | number>({
  ranges,
  current,
  labels,
  hrefFor,
}: {
  ranges: readonly Range[];
  current: Range;
  labels: Record<Range, string>;
  hrefFor: (range: Range) => string;
}) {
  return (
    <nav aria-label="Date range" className="mt-5 flex flex-wrap gap-2">
      {ranges.map((range) => (
        <Link
          key={String(range)}
          href={hrefFor(range)}
          prefetch={false}
          aria-current={range === current ? "page" : undefined}
          className={
            "inline-flex min-h-10 items-center rounded-lg border px-4 text-sm font-semibold transition-colors " +
            (range === current
              ? "border-blue-400/40 bg-blue-500/15 text-white"
              : "border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10")
          }
        >
          {labels[range]}
        </Link>
      ))}
    </nav>
  );
}

/**
 * One row of a bar list: a label, a bar and the value in text. The bar is SVG
 * because the site's CSP drops inline style attributes.
 */
export function BarRow({ label, share, value, description }: { label: string; share: number; value: string; description: string }) {
  const width = Math.min(100, Math.max(0, share * 100));
  return (
    <div className="grid grid-cols-[7.5rem_1fr] items-center gap-x-3 gap-y-1 sm:grid-cols-[9rem_1fr_9rem]">
      <p className="truncate text-sm text-zinc-300">{label}</p>
      <svg viewBox="0 0 100 8" preserveAspectRatio="none" role="img" aria-label={description} className="h-2 w-full overflow-hidden rounded-full text-viz-1">
        <rect width="100" height="8" fill="currentColor" opacity="0.16" />
        <rect width={width} height="8" fill="currentColor" />
      </svg>
      <p className="col-span-2 text-xs text-zinc-400 sm:col-span-1 sm:text-right">{value}</p>
    </div>
  );
}
