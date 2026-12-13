import { Panel, StatusBadge, formatUtc } from "@/app/ops/_components/status";
import { loadSystemHealth } from "@/lib/admin/health";
import type { CheckState } from "@/lib/admin/health-model";
import { requireAdminPage } from "@/lib/auth/admin";

export const metadata = { title: "System health" };
export const dynamic = "force-dynamic";

const STATE_LABEL: Record<CheckState, string> = { ok: "Working", problem: "Needs attention", unknown: "Not checked" };
const HEADLINE: Record<CheckState, string> = {
  ok: "Everything this page can check is working",
  problem: "Something needs attention",
  unknown: "Nothing is failing, but not everything could be checked",
};

export default async function AdminHealthPage() {
  await requireAdminPage("/ops/health");
  const health = await loadSystemHealth();

  return (
    <>
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8" aria-live="polite">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">System health</p>
        <h1 className="mt-3 text-3xl font-semibold">{HEADLINE[health.overall]}</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-builder-muted">
          Checked {formatUtc(health.checkedAt)}, when this page loaded. Reload to check again. This page asks each service once; it is not a monitor and
          does not alert anyone.
        </p>
      </section>

      <Panel title="Checked now">
        <ul className="divide-y divide-builder-border">
          {health.checks.map((check) => (
            <li key={check.key} className="grid gap-x-4 gap-y-1 py-4 sm:grid-cols-[minmax(0,16rem)_9rem_minmax(0,1fr)] sm:items-baseline">
              <p className="font-semibold">{check.label}</p>
              <p>
                <StatusBadge tone={check.state}>{STATE_LABEL[check.state]}</StatusBadge>
              </p>
              <p className="text-sm text-builder-muted">
                {check.detail}
                {check.latencyMs !== null && check.state === "ok" ? ` ${check.latencyMs.toLocaleString("en-US")} ms.` : ""}
              </p>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Not measured yet" aside="These are not known to be working">
        <ul className="space-y-4">
          {health.notMeasured.map((item) => (
            <li key={item.label}>
              <p className="font-semibold">{item.label}</p>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-builder-muted">{item.why}</p>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  );
}
