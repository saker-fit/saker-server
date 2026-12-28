/** Small display pieces shared by the account and health pages. */

/** A moment as text in UTC, said so: admins and accounts are in different time zones. */
export function formatUtc(value: string | null | undefined): string {
  if (!value) return "–";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "–";
  return date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC";
}

/** A calendar date ("2027-01-17") as "Jan 17, 2027". The date is the race's own, so no time zone moves it. */
export function formatDay(value: string | null | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value ?? "–";
  return new Date(value + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** "3 days ago", "today": a rough age next to an exact time. */
export function ago(value: string | null | undefined, now: Date = new Date()): string | null {
  if (!value) return null;
  const then = Date.parse(value);
  if (Number.isNaN(then)) return null;
  const days = Math.floor((now.getTime() - then) / 86_400_000);
  if (days < 0) return null;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return days < 60 ? `${days} days ago` : `${Math.round(days / 30)} months ago`;
}

const TONES = {
  ok: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  problem: "border-red-400/40 bg-red-400/10 text-red-200",
  unknown: "border-builder-border bg-builder-bg text-builder-muted",
  warn: "border-amber-400/30 bg-amber-400/10 text-amber-200",
} as const;

/** A short state label. The word carries the meaning; colour only supports it. */
export function StatusBadge({ tone, children }: { tone: keyof typeof TONES; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}

export function Panel({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-builder-border bg-builder-surface/40 p-6">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-sm font-bold uppercase tracking-[0.2em] text-slate-300">{title}</h2>
        {aside ? <div className="text-sm text-builder-muted">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** A label and its value, for lists of facts about one thing. */
export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-[0.3em] text-builder-muted">{label}</dt>
      <dd className="mt-1 break-words text-sm text-builder-text">{children}</dd>
    </div>
  );
}
