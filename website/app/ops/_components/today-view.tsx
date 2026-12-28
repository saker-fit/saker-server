import Link from "next/link";
import { ArrowRight, CircleCheck, ExternalLink, TriangleAlert } from "lucide-react";

import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import type { OpsActionState } from "@/app/ops/_components/action-state";
import PageHeader from "@/app/ops/_components/page-header";
import { StatusBadge, formatUtc } from "@/app/ops/_components/status";
import type { HealthCheck } from "@/lib/admin/health-model";
import type { MaybeCount, Pulse } from "@/lib/admin/overview";
import { formatUsd, itemsNeedingAttention, type AdminOverview, type AttentionItem } from "@/lib/admin/overview-model";

export interface TodayData {
  now: string;
  attention: AttentionItem[];
  checks: HealthCheck[];
  pulse: Pulse;
  overview: AdminOverview | "missing" | null;
  consoles: Array<{ label: string; href: string; what: string }>;
}

const n = (value: MaybeCount | undefined) => (value === null || value === undefined ? "–" : value.toLocaleString("en-US"));

function Tile({ label, value, hint, href }: { label: string; value: string; hint?: string; href?: string }) {
  const body = (
    <>
      <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">{label}</p>
      <p className="mt-2 text-3xl font-bold tabular-nums text-white">{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-400">{hint}</p> : null}
    </>
  );
  const style = "block rounded-2xl border border-border-dark bg-surface-dark/35 p-5";
  return href ? (
    <Link href={href} className={style + " transition-colors hover:border-primary/50 hover:bg-surface-dark/60"}>
      {body}
    </Link>
  ) : (
    <div className={style}>{body}</div>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-bold uppercase tracking-[0.2em] text-slate-300">{title}</h2>
        {aside ? <div className="text-xs text-slate-400">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

export default function TodayView({ data, setAiPaused }: { data: TodayData; setAiPaused: (state: OpsActionState, formData: FormData) => Promise<OpsActionState> }) {
  const overview = data.overview && data.overview !== "missing" ? data.overview : null;
  const healthProblems = data.checks.filter((check) => check.state === "problem" || check.state === "unknown");
  const down = overview?.uptime.filter((line) => !line.isUp) ?? [];
  const items = itemsNeedingAttention(data.attention);
  const total = items.length + healthProblems.length + down.length;
  const date = new Date(data.now).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });

  return (
    <>
      <PageHeader
        eyebrow={`Today · ${date}`}
        title={total === 0 ? "All caught up" : total === 1 ? "1 thing needs you" : `${total} things need you`}
        description="What is waiting on you comes first. Everything else on this page is for a glance: how Saker is being used, and the switches you may need in a hurry."
      />

      <Section title="Needs you">
        {total === 0 ? (
          <div className="flex items-center gap-4 rounded-2xl border border-emerald-400/30 bg-emerald-400/[0.06] p-5">
            <CircleCheck className="size-6 shrink-0 text-emerald-300" aria-hidden="true" />
            <div>
              <p className="font-semibold text-white">Nothing is waiting.</p>
              <p className="mt-0.5 text-sm text-slate-300">No open reports, races to approve, food flags, stuck medals or failing checks.</p>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border-dark overflow-hidden rounded-2xl border border-border-dark bg-surface-dark/35">
            {items.map((item) => (
              <li key={item.key} className="flex flex-wrap items-center gap-4 p-4 sm:px-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-base font-bold tabular-nums text-primary">
                  {item.count === null ? "?" : item.count > 99 ? "99+" : item.count}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-white">
                    {item.count === null ? `${item.many}: could not be counted` : item.count === 1 ? `1 ${item.one}` : `${item.count} ${item.many}`}
                  </p>
                  <p className="text-sm text-slate-400">{item.action}</p>
                </div>
                <Link href={item.href} className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-blue-400">
                  Open <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              </li>
            ))}
            {healthProblems.map((check) => (
              <li key={check.key} className="flex flex-wrap items-center gap-4 p-4 sm:px-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-red-300">
                  <TriangleAlert className="size-5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-white">{check.state === "unknown" ? `${check.label}: could not be checked` : check.label}</p>
                  <p className="text-sm text-slate-400">{check.detail}</p>
                </div>
                <Link href={check.key === "audit" ? "/ops/audit?journal_status=failed" : "/ops/health"} className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-blue-400">
                  Open <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              </li>
            ))}
            {down.map((line) => (
              <li key={line.target} className="flex flex-wrap items-center gap-4 p-4 sm:px-5">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-red-500/15 text-red-300">
                  <TriangleAlert className="size-5" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-white">{line.target} is down</p>
                  <p className="text-sm text-slate-400">Since {formatUtc(line.since)}{line.lastHttpStatus ? `, last answer HTTP ${line.lastHttpStatus}` : ""}.</p>
                </div>
                <Link href="/ops/health" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-blue-400">
                  Open <ArrowRight className="size-4" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="People" aside={overview ? `Counted ${formatUtc(overview.checkedAt)}` : undefined}>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Tile label="Accounts" value={n(data.pulse.accounts)} hint={`${n(data.pulse.newAccounts7d)} new this week · ${n(data.pulse.newAccounts30d)} in 30 days`} href="/ops/accounts" />
          <Tile
            label="Active this week"
            value={overview ? n(overview.people.active7d) : "–"}
            hint={overview ? `${n(overview.people.active30d)} in 30 days · ${n(overview.people.signedIn7d)} signed in this week` : "Logged a workout, food, activity or post"}
          />
          <Tile
            label="Saker Pro"
            value={overview ? n(overview.pro.active) : "–"}
            hint={overview ? Object.entries(overview.pro.byStore).map(([store, count]) => `${count} ${store.replaceAll("_", " ")}`).join(" · ") || "No subscribers yet" : "Active subscriptions"}
          />
          <Tile
            label="Built-in AI this month"
            value={overview ? formatUsd(overview.ai.monthCostUsd) : "–"}
            hint={overview ? `${n(overview.ai.monthRequests)} requests · ${formatUsd(overview.ai.todayCostUsd)} today` : "What the AI provider charges"}
          />
        </div>
      </Section>

      <Section title="Logged in the last 7 days">
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          <Tile label="Workouts" value={n(data.pulse.workouts7d)} />
          <Tile label="Food entries" value={n(data.pulse.foods7d)} />
          <Tile label="Activities" value={n(data.pulse.activities7d)} />
          <Tile label="Posts" value={n(data.pulse.posts7d)} />
        </div>
      </Section>

      {data.overview === "missing" ? (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-400/[0.06] p-4 text-sm leading-6 text-amber-100">
          Active people, Saker Pro, AI cost, uptime and the AI switch appear here once the admin database update
          (app migration <code className="text-amber-200">20261221110000_admin_console</code>) is applied to production.
        </p>
      ) : data.overview === null ? (
        <p className="rounded-2xl border border-border-dark bg-surface-dark/35 p-4 text-sm text-slate-300">
          Active people, Saker Pro, AI cost and uptime could not be read just now. Reload to try again.
        </p>
      ) : null}

      {overview ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Section title="Switches">
            <div className="space-y-3">
              <div className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-white">Built-in AI</p>
                    <p className="mt-0.5 text-sm text-slate-400">
                      {overview.ai.paused
                        ? "Paused: every built-in AI request is refused. People's own API keys and connected assistants still work."
                        : "On. Pause it if costs jump or the AI provider has a problem; it takes effect at once."}
                    </p>
                  </div>
                  <StatusBadge tone={overview.ai.paused ? "warn" : "ok"}>{overview.ai.paused ? "Paused" : "On"}</StatusBadge>
                </div>
                <ActionForm action={setAiPaused} hidden={{ paused: overview.ai.paused ? "false" : "true" }} className="mt-4">
                  <ActionButton
                    tone={overview.ai.paused ? "primary" : "danger"}
                    label={overview.ai.paused ? "Turn built-in AI back on" : "Pause built-in AI"}
                    pendingLabel={overview.ai.paused ? "Turning on…" : "Pausing…"}
                  />
                </ActionForm>
              </div>
              <Link href="/ops/servers" className="flex items-start justify-between gap-3 rounded-2xl border border-border-dark bg-surface-dark/35 p-5 transition-colors hover:border-primary/50">
                <div>
                  <p className="font-semibold text-white">Following across servers</p>
                  <p className="mt-0.5 text-sm text-slate-400">
                    {overview.federation.enabled ? "On" : "Off"} · {n(overview.federation.remotePeople)} people from other servers · {n(overview.federation.blockedServers)} blocked
                  </p>
                </div>
                <StatusBadge tone={overview.federation.enabled ? "ok" : "warn"}>{overview.federation.enabled ? "On" : "Off"}</StatusBadge>
              </Link>
            </div>
          </Section>

          <Section title="Uptime" aside="Checked every few minutes by the database">
            {overview.uptime.length ? (
              <ul className="divide-y divide-border-dark overflow-hidden rounded-2xl border border-border-dark bg-surface-dark/35">
                {overview.uptime.map((line) => (
                  <li key={line.target} className="flex items-center justify-between gap-3 px-5 py-3">
                    <span className="text-sm font-medium text-white">{line.target}</span>
                    <StatusBadge tone={line.isUp ? "ok" : "problem"}>{line.isUp ? "Up" : "Down"}</StatusBadge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5 text-sm text-slate-400">No uptime targets are set up.</p>
            )}
          </Section>
        </div>
      ) : null}

      <Section title="Other consoles">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {data.consoles.map((item) => (
            <a
              key={item.label}
              href={item.href}
              target="_blank"
              rel="noreferrer noopener"
              className="group rounded-2xl border border-border-dark bg-surface-dark/35 p-4 transition-colors hover:border-primary/50 hover:bg-surface-dark/60"
            >
              <p className="flex items-center justify-between text-sm font-semibold text-white">
                {item.label}
                <ExternalLink className="size-3.5 text-slate-500 group-hover:text-primary" aria-hidden="true" />
              </p>
              <p className="mt-1 text-xs leading-5 text-slate-400">{item.what}</p>
            </a>
          ))}
        </div>
      </Section>
    </>
  );
}
