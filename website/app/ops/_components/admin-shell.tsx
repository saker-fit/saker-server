import Link from "next/link";

import { isArenaEnabled } from "@/lib/arena/feature.mjs";

const links = [
  { href: "/ops", label: "Dashboard" },
  { href: "/ops/accounts", label: "Accounts" },
  { href: "/ops/health", label: "System Health" },
  { href: "/ops/design", label: "Design" },
  { href: "/ops/events", label: "Events" },
  ...(isArenaEnabled() ? [{ href: "/ops/arena/events", label: "Arena Events" }] : []),
  { href: "/ops/instances", label: "Instances" },
  { href: "/ops/share-tokens", label: "Share Tokens" },
  { href: "/ops/reports", label: "Reports" },
  { href: "/ops/flagged-foods", label: "Flagged Foods" },
  { href: "/ops/audit", label: "Audit" },
];

export default function AdminShell({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-builder-bg text-builder-text">
      <div className="mx-auto grid min-h-screen w-full max-w-[1800px] grid-cols-1 gap-8 px-4 py-8 lg:grid-cols-[240px_minmax(0,1fr)] xl:px-10">
        <aside className="rounded-3xl border border-builder-border bg-builder-surface/70 p-6">
          <Link href="/" className="text-sm font-semibold uppercase tracking-[0.3em] text-builder-muted">
            saker.fit
          </Link>
          <h1 className="mt-3 text-2xl font-semibold">Ops Panel</h1>
          <nav className="mt-8 flex flex-col gap-2">
            {links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="rounded-2xl border border-transparent px-4 py-3 text-sm text-builder-muted transition-colors hover:border-builder-border hover:bg-builder-surface-hover hover:text-builder-text"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </aside>

        <main className="min-w-0 space-y-6">{children}</main>
      </div>
    </div>
  );
}
