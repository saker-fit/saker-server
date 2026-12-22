import Link from "next/link";

import { ActionButton, ActionForm } from "@/app/ops/_components/action-form";
import PageHeader, { inputClass } from "@/app/ops/_components/page-header";
import { Panel, StatusBadge, formatUtc } from "@/app/ops/_components/status";
import { setFederationAction, setServerBlockedAction } from "@/app/ops/servers/actions";
import { requireAdminPage } from "@/lib/auth/admin";
import { loadFederationServers } from "@/lib/admin/servers";

export const metadata = { title: "Other servers" };
export const dynamic = "force-dynamic";

function Switch({ label, help, keyName, enabled }: { label: string; help: string; keyName: string; enabled: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-dark bg-background-dark/60 p-4">
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-white">{label}</p>
        <p className="mt-0.5 text-sm text-slate-400">{help}</p>
      </div>
      <StatusBadge tone={enabled ? "ok" : "warn"}>{enabled ? "On" : "Off"}</StatusBadge>
      <ActionForm action={setFederationAction} hidden={{ key: keyName, enabled: enabled ? "false" : "true" }}>
        <ActionButton tone={enabled ? "danger" : "primary"} label={enabled ? "Turn off" : "Turn on"} pendingLabel="Saving…" />
      </ActionForm>
    </div>
  );
}

export default async function ServersPage() {
  await requireAdminPage("/ops/servers");
  const state = await loadFederationServers();

  return (
    <>
      <PageHeader
        eyebrow="Community"
        title="Other servers"
        description="People on Saker Cloud can follow people on self-hosted Saker servers, and join their clubs. Block a server that sends abuse; turn following across servers off entirely if you ever need to."
        actions={
          <Link href="/ops/reports" className="text-sm font-semibold text-primary hover:text-blue-400">
            Reports from other servers →
          </Link>
        }
      />

      {state === "missing" ? (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-400/[0.06] p-5 text-sm leading-6 text-amber-100">
          This page needs the admin database update (app migration <code className="text-amber-200">20261221110000_admin_console</code>). Until
          it is applied, block a server from a report on the Reports page, which works today.
        </p>
      ) : state === null ? (
        <p className="rounded-2xl border border-border-dark bg-surface-dark/35 p-5 text-sm text-slate-300">The server list could not be read. Reload to try again.</p>
      ) : (
        <>
          <Panel title="Switches">
            <div className="space-y-3">
              <Switch
                label="Following across servers"
                help="People here can follow, and be followed from, other Saker servers. Off stops every exchange at once; nothing is deleted."
                keyName="enabled"
                enabled={state.enabled}
              />
              <Switch
                label="Clubs across servers"
                help="People here can join clubs hosted on other servers, and clubs here can accept members from them."
                keyName="clubs_enabled"
                enabled={state.clubsEnabled}
              />
            </div>
          </Panel>

          <div className="grid gap-6 xl:grid-cols-2">
            <Panel title="Blocked servers" aside={`${state.blocked.length}`}>
              <ActionForm action={setServerBlockedAction} hidden={{ blocked: "true" }}>
                <div className="flex gap-2">
                  <label className="flex-1">
                    <span className="sr-only">Server address</span>
                    <input name="origin" required placeholder="fit.example.com" autoComplete="off" className={inputClass} />
                  </label>
                  <ActionButton tone="danger" label="Block" pendingLabel="Blocking…" />
                </div>
              </ActionForm>
              <p className="mt-2 text-xs text-slate-500">Blocking a server blocks every address under it too (for example, everything under example.com).</p>
              {state.blocked.length === 0 ? (
                <p className="mt-4 text-sm text-slate-400">No servers are blocked.</p>
              ) : (
                <ul className="mt-4 divide-y divide-border-dark">
                  {state.blocked.map((server) => (
                    <li key={server.origin} className="flex items-center gap-3 py-2">
                      <span className="min-w-0 flex-1 break-all font-mono text-sm text-white">{server.origin}</span>
                      <span className="text-xs text-slate-500">{formatUtc(server.createdAt)}</span>
                      <ActionForm action={setServerBlockedAction} hidden={{ origin: server.origin, blocked: "false" }}>
                        <ActionButton label="Unblock" pendingLabel="Unblocking…" />
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Connected servers" aside="Follows both ways">
              {state.servers.length === 0 ? (
                <p className="text-sm text-slate-400">No server is connected yet: nobody here follows anyone on another server, and nobody there follows anyone here.</p>
              ) : (
                <ul className="divide-y divide-border-dark">
                  {state.servers.map((server) => (
                    <li key={server.origin} className="flex items-center gap-3 py-2">
                      <span className="min-w-0 flex-1 break-all font-mono text-sm text-white">{server.origin}</span>
                      <span className="text-right text-xs tabular-nums text-slate-300">
                        {server.following === null ? null : <>{server.following.toLocaleString("en-US")} here follow people there · </>}
                        {server.people.toLocaleString("en-US")} from there known here
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}
    </>
  );
}
