import Link from "next/link";
import { CircleCheck } from "lucide-react";

import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader, { inputClass } from "@/app/ops/_components/page-header";
import { Panel, StatusBadge, ago, formatDay, formatUtc } from "@/app/ops/_components/status";
import { decideRaceAction } from "@/app/ops/races/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { formatDistance, loadRaceReview, type UserRace } from "@/lib/admin/races";

export const metadata = { title: "Race review" };
export const dynamic = "force-dynamic";

const SPORT: Record<string, string> = {
  run_5k: "5K run",
  run_10k: "10K run",
  run_half: "Half marathon",
  run_marathon: "Marathon",
  tri_sprint: "Sprint triathlon",
};

function describe(race: UserRace) {
  return [race.date ? formatDay(race.date) : null, SPORT[race.sportKey ?? ""] ?? race.sportKey, formatDistance(race.distanceMeters), race.place ?? race.location].filter(Boolean).join(" · ");
}

const STATUS_LABEL: Record<string, string> = { approved: "Approved", pending: "Waiting", rejected: "Rejected" };
const STATUS_TONE: Record<string, "ok" | "warn" | "problem" | "unknown"> = { approved: "ok", pending: "warn", rejected: "problem" };

export default async function RaceReviewPage() {
  await requireAdminPage("/ops/races");
  const review = await loadRaceReview();

  return (
    <>
      <PageHeader
        eyebrow="Event Passport"
        title="Race review"
        description="When someone adds a race in a catalog town that Saker does not list yet, it waits here. Approving it lets everyone find it and lets its medal be made. Rejecting keeps it private to the person who added it."
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">Waiting for you</p>
          <p className="mt-2 text-3xl font-bold text-white">{review.pending.length}</p>
        </div>
        <div className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">Upcoming catalog races</p>
          <p className="mt-2 text-3xl font-bold text-white">{review.catalog.upcoming?.toLocaleString("en-US") ?? "–"}</p>
        </div>
        <div className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.2em] text-slate-400">Last catalog import</p>
          <p className="mt-2 text-lg font-semibold text-white">{review.catalog.lastImportAt ? ago(review.catalog.lastImportAt) ?? formatUtc(review.catalog.lastImportAt) : "–"}</p>
          <p className="mt-1 text-xs text-slate-400">Races are loaded with the race loader on your PC.</p>
        </div>
      </div>

      <Panel title="Waiting for approval" aside="Oldest first">
        {review.pending.length === 0 ? (
          <p className="flex items-center gap-3 text-sm text-slate-300">
            <CircleCheck className="size-5 text-emerald-300" aria-hidden="true" /> No races are waiting.
          </p>
        ) : (
          <ul className="space-y-4">
            {review.pending.map((race) => {
              const targets = review.mergeTargets[race.id] ?? [];
              return (
                <li key={race.id} className="rounded-xl border border-border-dark bg-background-dark/60 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-base font-semibold text-white">{race.name}</p>
                    <p className="text-xs text-slate-400">Added {ago(race.createdAt) ?? formatUtc(race.createdAt)}</p>
                  </div>
                  <p className="mt-1 text-sm text-slate-300">{describe(race) || "No date or distance given"}</p>
                  {race.createdBy ? (
                    <p className="mt-1 text-xs text-slate-500">
                      <Link href={`/ops/accounts/${race.createdBy}`} className="hover:text-primary">
                        Creator&apos;s account
                      </Link>{" "}
                      (opening it is recorded in the audit log)
                    </p>
                  ) : null}
                  <ActionForm action={decideRaceAction} hidden={{ race_id: race.id }} className="mt-4">
                    <div className="flex flex-wrap items-end gap-2">
                      <ActionButton name="decision" value="approve" tone="primary" label="Approve" pendingLabel="Approving…" />
                      <ActionButton name="decision" value="reject" tone="danger" label="Reject" pendingLabel="Rejecting…" />
                      {targets.length ? (
                        <div className="flex flex-1 flex-wrap items-end gap-2 sm:ml-4">
                          <label className="min-w-56 flex-1">
                            <span className="mb-1 block text-xs text-slate-400">Or merge into an approved race nearby</span>
                            <select name="merge_into" defaultValue="" className={inputClass}>
                              <option value="">Choose the race it duplicates…</option>
                              {targets.map((target) => (
                                <option key={target.id} value={target.id}>
                                  {formatDay(target.date)} · {target.name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <ActionButton name="decision" value="merge" label="Merge" pendingLabel="Merging…" />
                        </div>
                      ) : null}
                    </div>
                  </ActionForm>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Recently added by people" aside="Newest 25">
        {review.recent.length === 0 ? (
          <p className="text-sm text-slate-400">No races have been added yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm">
              <thead className="text-[11px] uppercase tracking-[0.2em] text-slate-400">
                <tr>
                  <th className="pb-3 font-bold">Race</th>
                  <th className="pb-3 font-bold">Details</th>
                  <th className="pb-3 font-bold">Status</th>
                  <th className="pb-3 font-bold">Added</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-dark">
                {review.recent.map((race) => (
                  <tr key={race.id}>
                    <td className="py-3 pr-4 font-medium text-white">{race.name}</td>
                    <td className="py-3 pr-4 text-slate-300">{describe(race)}</td>
                    <td className="py-3 pr-4">
                      <StatusBadge tone={race.duplicateOf ? "unknown" : STATUS_TONE[race.approvalStatus] ?? "unknown"}>
                        {race.duplicateOf ? "Merged" : race.approvalStatus === "approved" && !race.place ? "Private" : STATUS_LABEL[race.approvalStatus] ?? race.approvalStatus}
                      </StatusBadge>
                    </td>
                    <td className="py-3 text-slate-400">{ago(race.createdAt) ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-4 text-xs leading-5 text-slate-500">
          &quot;Private&quot; races have no catalog town, so only their creator sees them and they need no review.
        </p>
      </Panel>
    </>
  );
}
