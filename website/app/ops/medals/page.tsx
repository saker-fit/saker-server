import { CircleCheck, ExternalLink } from "lucide-react";

import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader from "@/app/ops/_components/page-header";
import { Panel, StatusBadge, ago, formatDay, formatUtc } from "@/app/ops/_components/status";
import { medalAction } from "@/app/ops/medals/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { loadMedalQueue, medalImageUrl, type MedalRow } from "@/lib/admin/medals";

export const metadata = { title: "Medals" };
export const dynamic = "force-dynamic";

const WORKER_COMMAND = String.raw`& "$env:USERPROFILE\.saker\collectibles\run_medal_worker_now.ps1" --max-jobs 5`;
const PRIORITY: Record<number, string> = { 0: "Upcoming race", 1: "Logged result", 2: "Saved past race" };

function stateOf(medal: MedalRow): { tone: "ok" | "warn" | "problem" | "unknown"; label: string } {
  if (medal.status === "failed") return { tone: "problem", label: "Failed" };
  if (medal.status === "claimed") return medal.stuck ? { tone: "problem", label: "Stuck" } : { tone: "warn", label: "Being made" };
  return { tone: "warn", label: "Queued" };
}

function Count({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5">
      <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">{label}</p>
      <p className="mt-2 text-3xl font-bold text-white">{value === undefined || value < 0 ? "–" : value.toLocaleString("en-US")}</p>
    </div>
  );
}

export default async function MedalsPage() {
  await requireAdminPage("/ops/medals");
  const queue = await loadMedalQueue();

  return (
    <>
      <PageHeader
        eyebrow="Event Passport"
        title="Medals"
        description="Each race distance gets one designed medal, made on demand by the medal worker on your PC. Until it is ready, the app draws a placeholder. Run the worker when medals are waiting; pull art that looks wrong, or send it back for a new design."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Count label="Queued" value={queue.counts.queued} />
        <Count label="Being made or stuck" value={queue.counts.claimed} />
        <Count label="Failed" value={queue.counts.failed} />
        <Count label="Ready" value={queue.counts.ready} />
      </div>

      <Panel title="Make waiting medals">
        <p className="text-sm leading-6 text-slate-300">
          In PowerShell on your PC (it uses your ChatGPT login through Codex, so it runs only when you start it):
        </p>
        <pre className="mt-3 overflow-x-auto rounded-xl border border-border-dark bg-background-dark p-4 text-sm text-sky-200">
          <code>{WORKER_COMMAND}</code>
        </pre>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          It makes up to 5 medals, prints a summary and writes a contact sheet to queue_out\&lt;date&gt;\. A medal shown as
          &quot;Stuck&quot; was claimed by a run that stopped; regenerate it to put it back in the queue.
        </p>
      </Panel>

      <Panel title="Waiting" aside="Upcoming races first">
        {queue.waiting.length === 0 ? (
          <p className="flex items-center gap-3 text-sm text-slate-300">
            <CircleCheck className="size-5 text-emerald-300" aria-hidden="true" /> Every requested medal is ready.
          </p>
        ) : (
          <ul className="divide-y divide-border-dark">
            {queue.waiting.map((medal) => {
              const state = stateOf(medal);
              return (
                <li key={medal.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-white">{medal.label ?? medal.key}</p>
                    <p className="text-xs text-slate-400">
                      {PRIORITY[medal.priority ?? -1] ?? "Requested"}
                      {medal.neededBy ? ` · needed by ${formatDay(medal.neededBy)}` : ""}
                      {medal.requestedCount ? ` · asked for ${medal.requestedCount}×` : ""}
                      {medal.attempts ? ` · ${medal.attempts} attempt${medal.attempts === 1 ? "" : "s"}` : ""}
                      {medal.failureReason ? ` · ${medal.failureReason.slice(0, 140)}` : ""}
                    </p>
                  </div>
                  <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                  {state.label !== "Queued" && state.label !== "Being made" ? (
                    <ActionForm action={medalAction} hidden={{ medal_key: medal.key, medal_action: "regenerate" }}>
                      <ActionButton label="Queue again" pendingLabel="Queuing…" />
                    </ActionForm>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Recently made" aside="Open each to check it before people see it in a post">
        {queue.recentReady.length === 0 ? (
          <p className="text-sm text-slate-400">No designed medals yet.</p>
        ) : (
          <ul className="divide-y divide-border-dark">
            {queue.recentReady.map((medal) => {
              const url = medalImageUrl(medal.artKey);
              return (
                <li key={medal.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-white">{medal.label ?? medal.key}</p>
                    <p className="text-xs text-slate-400">Ready {ago(medal.updatedAt) ?? formatUtc(medal.updatedAt)}</p>
                  </div>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-blue-400">
                      View art <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  ) : null}
                  <ActionForm action={medalAction} hidden={{ medal_key: medal.key }} className="flex gap-2">
                    <ActionButton name="medal_action" value="regenerate" label="New design" pendingLabel="Queuing…" />
                    <ActionButton name="medal_action" value="pull" tone="danger" label="Pull" pendingLabel="Pulling…" />
                  </ActionForm>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </>
  );
}
