import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader, { inputClass } from "@/app/ops/_components/page-header";
import { Panel, StatusBadge } from "@/app/ops/_components/status";
import { addChallengeAction, setChallengeActiveAction } from "@/app/ops/challenges/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { loadChallenges } from "@/lib/admin/challenges";
import { challengeTitle } from "@/lib/admin/challenges-model";

export const metadata = { title: "Challenges" };
export const dynamic = "force-dynamic";

export default async function ChallengesPage() {
  await requireAdminPage("/ops/challenges");
  const { challenges, joinedThisMonth } = await loadChallenges();
  const month = new Date().toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });

  return (
    <>
      <PageHeader
        eyebrow="Community"
        title="Monthly challenges"
        description="The challenges everyone sees in the app each month. They restart on the 1st by themselves. Switch one off to retire it, or add a new one; the app writes its title, so nothing needs a new build."
      />

      <Panel title="Challenges" aside={`Joined in ${month}`}>
        <ul className="divide-y divide-border-dark">
          {challenges.map((challenge) => (
            <li key={challenge.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1">
                <p className={`font-semibold ${challenge.active ? "text-white" : "text-slate-500"}`}>{challengeTitle(challenge)}</p>
                <p className="text-xs text-slate-500">{challenge.id}</p>
              </div>
              <span className="text-sm tabular-nums text-slate-300">{(joinedThisMonth[challenge.id] ?? 0).toLocaleString("en-US")} joined</span>
              <StatusBadge tone={challenge.active ? "ok" : "unknown"}>{challenge.active ? "On" : "Off"}</StatusBadge>
              <ActionForm action={setChallengeActiveAction} hidden={{ id: challenge.id, active: challenge.active ? "false" : "true" }}>
                <ActionButton label={challenge.active ? "Switch off" : "Switch on"} pendingLabel="Saving…" />
              </ActionForm>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Add a challenge">
        <ActionForm action={addChallengeAction}>
          <div className="grid gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto] sm:items-end">
            <label>
              <span className="mb-1 block text-xs text-slate-400">Kind</span>
              <select name="metric" defaultValue="distance" className={inputClass}>
                <option value="distance">Distance</option>
                <option value="active_minutes">Active minutes</option>
                <option value="lifting_sessions">Lifting sessions</option>
                <option value="food_log_days">Days with food logged</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs text-slate-400">Sport (distance only)</span>
              <select name="sport" defaultValue="run" className={inputClass}>
                <option value="run">Run</option>
                <option value="ride">Ride</option>
                <option value="walk">Walk or hike</option>
                <option value="swim">Swim</option>
              </select>
            </label>
            <label>
              <span className="mb-1 block text-xs text-slate-400">Target (km for distance)</span>
              <input name="target" required inputMode="decimal" placeholder="100" className={inputClass} />
            </label>
            <ActionButton tone="primary" label="Add" pendingLabel="Adding…" />
          </div>
        </ActionForm>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          A challenge is never edited in place: to change a target, add the new one and switch the old one off, so people&apos;s past
          months keep the goal they actually had.
        </p>
      </Panel>
    </>
  );
}
