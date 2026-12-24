import type { ReactNode } from "react";

/**
 * The top of every admin page, in the public site's voice: a small blue
 * label, a bold uppercase title and one plain sentence on what the page is for.
 */
export default function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border-dark pb-6">
      <div className="min-w-0 max-w-3xl">
        <p className="inline-flex items-center rounded-full border border-border-dark bg-surface-dark/60 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.24em] text-primary">
          {eyebrow}
        </p>
        <h1 className="mt-4 break-words font-headline text-3xl font-bold uppercase tracking-tight text-white sm:text-4xl">{title}</h1>
        {description ? <p className="mt-3 text-sm leading-7 text-slate-300">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
    </header>
  );
}

/** A primary action in the site's button style. */
export const buttonPrimary =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-primary/30 bg-primary px-4 text-sm font-bold tracking-wide text-white transition-all hover:bg-blue-500 hover:shadow-[0_0_20px_rgba(59,130,246,0.25)] disabled:cursor-not-allowed disabled:opacity-50";
/** A quieter action beside a primary one. */
export const buttonSecondary =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-border-dark bg-surface-dark/60 px-4 text-sm font-semibold text-slate-200 transition-colors hover:bg-surface-dark hover:text-white disabled:cursor-not-allowed disabled:opacity-50";
/** An action that removes or refuses something. */
export const buttonDanger =
  "inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-red-400/40 bg-red-500/10 px-4 text-sm font-semibold text-red-200 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50";
/** Text inputs and selects. */
export const inputClass =
  "w-full rounded-lg border border-border-dark bg-background-dark px-3 py-2 text-sm text-white placeholder:text-slate-500 [color-scheme:dark] focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary";
