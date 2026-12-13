import Link from "next/link";

import StatTile from "@/app/ops/_components/stat-tile";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import { requireAdminPage } from "@/lib/auth/admin";
import { getAdminDashboardCounts } from "@/lib/admin/dashboard";
import { getOpenFlaggedFoodCount } from "@/lib/admin/food-flags";
import { getOpenReportCount } from "@/lib/admin/reports";

export default async function AdminDashboardPage() {
  await requireAdminPage("/ops");
  const arenaEnabled = isArenaEnabled();
  const [counts, openFlaggedFoods, openReports] = await Promise.all([
    getAdminDashboardCounts(),
    getOpenFlaggedFoodCount(),
    getOpenReportCount(),
  ]);

  return (
    <>
      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-8">
        <p className="text-xs uppercase tracking-[0.3em] text-builder-muted">Operations</p>
        <h1 className="mt-3 text-3xl font-semibold">Saker admin dashboard</h1>
        <p className="mt-3 max-w-3xl text-sm leading-7 text-builder-muted">
          Manage the official event catalog, {arenaEnabled ? "Arena official races, " : ""}instance occurrences, opaque
          share tokens, and the admin audit trail. All mutations are server-gated and audited.
        </p>
      </section>

      <section className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
        <StatTile label="Official Events" value={counts.officialEvents} href="/ops/events" />
        {arenaEnabled ? (
          <StatTile
            label="Arena Events"
            value={counts.arenaOfficialEvents}
            href="/ops/arena/events"
          />
        ) : null}
        <StatTile label="Event Instances" value={counts.eventInstances} href="/ops/instances" />
        <StatTile
          label="Active Share Tokens"
          value={counts.activeShareTokens}
          href="/ops/share-tokens"
        />
        <StatTile label="Open Reports" value={openReports} href="/ops/reports" />
        <StatTile
          label="Open Food Flags"
          value={openFlaggedFoods}
          href="/ops/flagged-foods"
        />
      </section>

      <section className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6">
        <h2 className="text-xl font-semibold">Modules</h2>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {[
            { href: "/ops/accounts", label: "Accounts" },
            { href: "/ops/health", label: "System Health" },
            { href: "/ops/design", label: "Design" },
            { href: "/ops/events", label: "Catalog Manager" },
            ...(arenaEnabled ? [{ href: "/ops/arena/events", label: "Arena Events" }] : []),
            { href: "/ops/instances", label: "Instances Manager" },
            { href: "/ops/share-tokens", label: "Share Tokens" },
            { href: "/ops/reports", label: "Reports" },
            { href: "/ops/flagged-foods", label: "Flagged Foods" },
            { href: "/ops/audit", label: "Audit Logs" },
          ].map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-2xl border border-builder-border px-4 py-4 text-sm text-builder-text transition-colors hover:bg-builder-surface-hover"
            >
              {item.label}
            </Link>
          ))}
        </div>
      </section>
    </>
  );
}
