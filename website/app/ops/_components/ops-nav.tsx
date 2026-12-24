"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import {
  Activity,
  Ban,
  Bike,
  Flag,
  Image as ImageIcon,
  LayoutDashboard,
  MapPinned,
  Medal,
  Menu,
  PackagePlus,
  ScanBarcode,
  ScrollText,
  Server,
  Trophy,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

import { isSelfHosted, selfHostedRouteFor } from "@/lib/self-hosted.mjs";

/** Keys of the counts the shell passes in; each matches a menu item's badge. */
export type NavCountKey = "reports" | "foodFlags" | "submittedFoods" | "races" | "medals";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  count?: NavCountKey;
}

interface NavGroup {
  label: string | null;
  items: NavItem[];
}

/** The menu, without the pages a self-hosted server leaves out (lib/self-hosted.mjs). */
export function opsNavGroups(arenaEnabled: boolean, selfHosted = isSelfHosted()): NavGroup[] {
  return allOpsNavGroups(arenaEnabled)
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => selfHostedRouteFor(item.href, selfHosted) === null),
    }))
    .filter((group) => group.items.length > 0);
}

function allOpsNavGroups(arenaEnabled: boolean): NavGroup[] {
  return [
    { label: null, items: [{ href: "/ops", label: "Today", icon: LayoutDashboard }] },
    {
      label: "Moderation",
      items: [
        { href: "/ops/reports", label: "Reports", icon: Flag, count: "reports" },
        { href: "/ops/flagged-foods", label: "Food flags", icon: ScanBarcode, count: "foodFlags" },
        { href: "/ops/submitted-foods", label: "Submitted foods", icon: PackagePlus, count: "submittedFoods" },
        { href: "/ops/word-filter", label: "Word filter", icon: Ban },
      ],
    },
    {
      label: "Community",
      items: [
        { href: "/ops/accounts", label: "Accounts", icon: Users },
        { href: "/ops/challenges", label: "Challenges", icon: Trophy },
        { href: "/ops/servers", label: "Other servers", icon: Server },
      ],
    },
    {
      label: "Event Passport",
      items: [
        { href: "/ops/races", label: "Race review", icon: MapPinned, count: "races" },
        { href: "/ops/medals", label: "Medals", icon: Medal, count: "medals" },
      ],
    },
    {
      label: "System",
      items: [
        { href: "/ops/health", label: "Health", icon: Activity },
        { href: "/ops/audit", label: "Audit log", icon: ScrollText },
      ],
    },
    {
      label: "Tools",
      items: [
        { href: "/ops/design", label: "Screenshot studio", icon: ImageIcon },
        ...(arenaEnabled ? [{ href: "/ops/arena/events", label: "Arena events", icon: Bike }] : []),
      ],
    },
  ];
}

function isActive(pathname: string, href: string) {
  if (href === "/ops") return pathname === "/ops";
  return pathname === href || pathname.startsWith(href + "/");
}

function CountBadge({ value }: { value: number | null | undefined }) {
  if (value === undefined || value === 0) return null;
  if (value === null) {
    return (
      <span className="ml-auto rounded-full border border-slate-600 px-1.5 text-[11px] font-semibold text-slate-400" title="Could not be counted">
        ?
      </span>
    );
  }
  return (
    <span className="ml-auto min-w-6 rounded-full bg-primary px-1.5 text-center text-[11px] font-bold leading-5 text-white">
      {value > 99 ? "99+" : value}
      <span className="sr-only"> waiting</span>
    </span>
  );
}

function NavList({ groups, counts, onNavigate }: { groups: NavGroup[]; counts: Partial<Record<NavCountKey, number | null>>; onNavigate?: () => void }) {
  const pathname = usePathname() ?? "/ops";
  return (
    <div className="space-y-6">
      {groups.map((group) => (
        <div key={group.label ?? "top"}>
          {group.label ? (
            <p className="mb-2 px-3 text-[11px] font-bold uppercase tracking-[0.24em] text-slate-500">{group.label}</p>
          ) : null}
          <ul className="space-y-1">
            {group.items.map((item) => {
              const active = isActive(pathname, item.href);
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className={[
                      "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                      active ? "bg-primary/15 text-white ring-1 ring-primary/40" : "text-slate-400 hover:bg-surface-dark/60 hover:text-white",
                    ].join(" ")}
                  >
                    <Icon className={["size-4 shrink-0", active ? "text-primary" : ""].join(" ")} aria-hidden="true" />
                    <span>{item.label}</span>
                    {item.count ? <CountBadge value={counts[item.count]} /> : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The admin menu: a column on wide screens, a drawer under the header on phones. */
export default function OpsNav({ counts, arenaEnabled }: { counts: Partial<Record<NavCountKey, number | null>>; arenaEnabled: boolean }) {
  const [open, setOpen] = useState(false);
  const groups = opsNavGroups(arenaEnabled);
  const waiting = Object.values(counts).reduce<number>((total, value) => total + (value ?? 0), 0);

  return (
    <>
      <div className="lg:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="ops-mobile-menu"
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-between rounded-xl border border-border-dark bg-surface-dark/40 px-4 py-3 text-sm font-semibold text-white"
        >
          <span className="flex items-center gap-2">
            {open ? <X className="size-4" aria-hidden="true" /> : <Menu className="size-4" aria-hidden="true" />}
            Admin menu
          </span>
          {waiting > 0 ? <span className="rounded-full bg-primary px-2 text-xs font-bold leading-5">{waiting} waiting</span> : null}
        </button>
        {open ? (
          <nav id="ops-mobile-menu" aria-label="Admin" className="mt-3 rounded-xl border border-border-dark bg-surface-dark/40 p-3">
            <NavList groups={groups} counts={counts} onNavigate={() => setOpen(false)} />
          </nav>
        ) : null}
      </div>
      <nav aria-label="Admin" className="hidden lg:block">
        <NavList groups={groups} counts={counts} />
      </nav>
    </>
  );
}
