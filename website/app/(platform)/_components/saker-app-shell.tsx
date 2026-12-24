"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import CommandPalette, { type PaletteDestination } from "@/app/(platform)/_components/CommandPalette";
import {
  ArrowDownUp,
  TrendingUp,
  Utensils,
  Activity,
  HeartPulse,
  BarChart3,
  BicepsFlexed,
  Bot,
  CalendarDays,
  Dumbbell,
  LayoutDashboard,
  LoaderCircle,
  Lock,
  LogIn,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Swords,
  Trophy,
  UserPlus,
  X,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";

import SignOutForm from "@/components/auth/SignOutForm";
import ResponsiveImage from "@/components/ResponsiveImage";
import { isArenaEnabled } from "@/lib/arena/feature.mjs";
import type { AppUserSummary } from "@/lib/app-hub/types";
import {
  buildCreateAccountUrl,
  buildLoginUrl,
} from "@/lib/auth/redirect";
import {
  parsePlatformSidebarCollapsed,
  platformSidebarCollapsedCookieMaxAgeSeconds,
  platformSidebarCollapsedPreferenceName,
} from "@/lib/platform/sidebar-preferences";

export type SakerAppShellSessionState = "authenticated" | "guest" | "loading";

type SakerNavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  matches: string[];
  guestAccess: "open" | "locked";
};

export type SakerAppShellProps = {
  children: React.ReactNode;
  user?: AppUserSummary | null;
  dashboardHref?: string;
  defaultSidebarCollapsed?: boolean;
  guestActionNextPath?: string;
  performanceEnabled?: boolean;
  progressionEnabled?: boolean;
  sessionState?: SakerAppShellSessionState;
  workspace?: "standard" | "dense";
};

const platformSidebarCollapsedStorageKey = platformSidebarCollapsedPreferenceName;
const shellFocusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#080b10]";
const platformSidebarCollapseEvent = "saker-platform:set-sidebar-collapsed";

function readPlatformSidebarCollapsed() {
  if (typeof window === "undefined") {
    return null;
  }

  const storedCookie = readPlatformSidebarCollapsedCookie();

  if (storedCookie !== null) {
    return storedCookie;
  }

  try {
    const raw = window.localStorage.getItem(platformSidebarCollapsedStorageKey);
    return parsePlatformSidebarCollapsed(raw);
  } catch {
    // Local persistence is best-effort and should never block navigation.
  }

  return null;
}

function readPlatformSidebarCollapsedCookie() {
  if (typeof document === "undefined") {
    return null;
  }

  try {
    const prefix = `${platformSidebarCollapsedStorageKey}=`;
    const cookie = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix));

    if (!cookie) {
      return null;
    }

    return parsePlatformSidebarCollapsed(decodeURIComponent(cookie.slice(prefix.length)));
  } catch {
    // Cookie persistence is best-effort and should never block navigation.
  }

  return null;
}

function loadPlatformSidebarCollapsed(fallback: boolean) {
  const stored = readPlatformSidebarCollapsed();
  return stored ?? fallback;
}

function ensurePlatformSidebarCollapsed(fallback: boolean) {
  const stored = readPlatformSidebarCollapsed();

  if (stored !== null) {
    savePlatformSidebarCollapsed(stored);
    return stored;
  }

  savePlatformSidebarCollapsed(fallback);
  return fallback;
}

function savePlatformSidebarCollapsed(collapsed: boolean) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(platformSidebarCollapsedStorageKey, String(collapsed));
  } catch {
    // Local persistence is best-effort and should never block navigation.
  }

  try {
    document.cookie = [
      `${platformSidebarCollapsedStorageKey}=${String(collapsed)}`,
      "Path=/",
      `Max-Age=${platformSidebarCollapsedCookieMaxAgeSeconds}`,
      "SameSite=Lax",
    ].join("; ");
  } catch {
    // Cookie persistence is best-effort and should never block navigation.
  }
}

function getNavItems(
  dashboardHref: string,
  performanceEnabled: boolean,
  progressionEnabled: boolean,
): SakerNavItem[] {
  const items: SakerNavItem[] = [
    {
      href: dashboardHref,
      label: "Dashboard",
      icon: LayoutDashboard,
      matches: ["/", "/dashboard"],
      guestAccess: "locked",
    },
    { href: "/builder", label: "Builder", icon: Dumbbell, matches: ["/builder"], guestAccess: "open" },
    ...(isArenaEnabled()
      ? [{ href: "/arena", label: "Arena", icon: Swords, matches: ["/arena"], guestAccess: "open" } satisfies SakerNavItem]
      : []),
    { href: "/calendar", label: "Calendar", icon: CalendarDays, matches: ["/calendar"], guestAccess: "locked" },
    { href: "/activities", label: "Activities", icon: Activity, matches: ["/activities"], guestAccess: "locked" },
    { href: "/strength", label: "Strength", icon: BicepsFlexed, matches: ["/strength"], guestAccess: "locked" },
    { href: "/body", label: "Body", icon: HeartPulse, matches: ["/body"], guestAccess: "locked" },
    { href: "/food", label: "Food", icon: Utensils, matches: ["/food"], guestAccess: "locked" },
    { href: "/trends", label: "Trends", icon: TrendingUp, matches: ["/trends"], guestAccess: "locked" },
    { href: "/assistant", label: "Assistant", icon: Bot, matches: ["/assistant"], guestAccess: "locked" },
    { href: "/imports", label: "Import & export", icon: ArrowDownUp, matches: ["/imports"], guestAccess: "locked" },
    { href: "/settings", label: "Settings", icon: Settings, matches: ["/settings"], guestAccess: "locked" },
  ];
  if (performanceEnabled) {
    items.splice(items.length - 1, 0, {
      href: "/performance",
      label: "Performance",
      icon: BarChart3,
      matches: ["/performance"],
      guestAccess: "locked",
    });
  }
  if (progressionEnabled) {
    items.splice(items.length - 1, 0, {
      href: "/progression",
      label: "Progression",
      icon: Trophy,
      matches: ["/progression"],
      guestAccess: "locked",
    });
  }
  return items;
}

function isActive(pathname: string, item: SakerNavItem) {
  return item.matches.some((match) => {
    if (match === "/") return pathname === "/";
    return pathname === match || pathname.startsWith(`${match}/`);
  });
}

function getInitials(name: string) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  return initials || "S";
}

function SakerBrandMark() {
  return (
    <ResponsiveImage
      src="/media/web_icon_nobg.png"
      width={48}
      height={48}
      alt=""
      aria-hidden="true"
      className="size-12 shrink-0 rounded-lg object-contain"
    />
  );
}

function NavLink({
  active,
  collapsed = false,
  guestLocked,
  item,
  onNavigate,
}: {
  active: boolean;
  collapsed?: boolean;
  guestLocked: boolean;
  item: SakerNavItem;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const title = collapsed
    ? guestLocked
      ? `${item.label} requires sign-in`
      : item.label
    : undefined;

  return (
    <Link
      href={item.href}
      prefetch={false}
      aria-current={active ? "page" : undefined}
      title={title}
      onClick={onNavigate}
      className={[
        "flex min-h-11 items-center rounded-lg text-sm font-medium transition-colors",
        shellFocusRing,
        // Touch has no hover tooltips, so the collapsed rail shows a small label.
        collapsed ? "justify-center px-0 pointer-coarse:flex-col pointer-coarse:gap-1 pointer-coarse:py-2" : "gap-3 px-3",
        active
          ? "bg-blue-500/15 text-white ring-1 ring-blue-400/30"
          : "text-zinc-400 hover:bg-white/5 hover:text-white",
      ].join(" ")}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span
        className={
          collapsed
            ? "sr-only pointer-coarse:not-sr-only pointer-coarse:max-w-full pointer-coarse:truncate pointer-coarse:text-[10px] pointer-coarse:leading-tight"
            : "truncate"
        }
      >
        {item.label}
      </span>
      {!collapsed && guestLocked ? (
        <Lock className="ml-auto size-3.5 shrink-0 text-zinc-500" aria-hidden="true" />
      ) : null}
      {collapsed && guestLocked ? <span className="sr-only"> requires sign-in</span> : null}
    </Link>
  );
}

function UserFooter({
  collapsed = false,
  user,
}: {
  collapsed?: boolean;
  user: AppUserSummary;
}) {
  return (
    <div className={["border-t border-white/10 pt-4", collapsed ? "space-y-3" : "space-y-3"].join(" ")}>
      <div className={["flex min-w-0 items-center", collapsed ? "justify-center" : "gap-3"].join(" ")}>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/10 text-xs font-bold text-white">
          {getInitials(user.name)}
        </span>
        {collapsed ? null : (
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-white">{user.name}</span>
            {user.email ? <span className="block truncate text-xs text-zinc-500">{user.email}</span> : null}
          </span>
        )}
      </div>
      <SignOutForm>
        <button
          type="submit"
          title="Sign out"
          aria-label="Sign out"
          className={[
            "flex min-h-10 w-full items-center rounded-lg border border-white/10 bg-white/[0.04] text-sm font-semibold text-zinc-300 transition-colors hover:bg-white/10 hover:text-white",
            shellFocusRing,
            collapsed ? "justify-center px-0" : "justify-center gap-2 px-3",
          ].join(" ")}
        >
          <LogOut className="size-4" aria-hidden="true" />
          {collapsed ? null : <span>Sign out</span>}
        </button>
      </SignOutForm>
    </div>
  );
}

function GuestFooter({
  collapsed = false,
  nextPath,
}: {
  collapsed?: boolean;
  nextPath: string;
}) {
  return (
    <div className="space-y-3 border-t border-white/10 pt-4">
      <div className={["flex min-w-0 items-center", collapsed ? "justify-center" : "gap-3"].join(" ")}>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/10 text-xs font-bold text-white">
          G
        </span>
        {collapsed ? null : (
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-white">Guest</span>
            <span className="block truncate text-xs text-zinc-500">Signed out</span>
          </span>
        )}
      </div>
      <div className="space-y-2">
        <Link
          href={buildLoginUrl(nextPath)}
          prefetch={false}
          title="Sign in"
          aria-label="Sign in"
          className={[
            "flex min-h-10 w-full items-center rounded-lg bg-blue-500 text-sm font-semibold text-white transition-colors hover:bg-blue-400",
            shellFocusRing,
            collapsed ? "justify-center px-0" : "justify-center gap-2 px-3",
          ].join(" ")}
        >
          <LogIn className="size-4" aria-hidden="true" />
          {collapsed ? null : <span>Sign in</span>}
        </Link>
        <Link
          href={buildCreateAccountUrl(nextPath)}
          prefetch={false}
          title="Create account"
          aria-label="Create account"
          className={[
            "flex min-h-10 w-full items-center rounded-lg border border-white/10 bg-white/[0.04] text-sm font-semibold text-zinc-300 transition-colors hover:bg-white/10 hover:text-white",
            shellFocusRing,
            collapsed ? "justify-center px-0" : "justify-center gap-2 px-3",
          ].join(" ")}
        >
          <UserPlus className="size-4" aria-hidden="true" />
          {collapsed ? null : <span>Create account</span>}
        </Link>
      </div>
    </div>
  );
}

function LoadingFooter({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className="space-y-3 border-t border-white/10 pt-4" role="status" aria-label="Checking session">
      <div className={["flex min-w-0 items-center", collapsed ? "justify-center" : "gap-3"].join(" ")}>
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/10 text-zinc-300">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        </span>
        {collapsed ? null : (
          <span className="min-w-0">
            <span className="block truncate text-sm font-medium text-white">Checking session</span>
            <span className="block truncate text-xs text-zinc-500">Please wait</span>
          </span>
        )}
      </div>
    </div>
  );
}

function SakerAppFooter({
  collapsed = false,
  nextPath,
  sessionState,
  user,
}: {
  collapsed?: boolean;
  nextPath: string;
  sessionState: SakerAppShellSessionState;
  user?: AppUserSummary | null;
}) {
  if (sessionState === "loading") {
    return <LoadingFooter collapsed={collapsed} />;
  }

  if (sessionState === "authenticated" && user) {
    return <UserFooter collapsed={collapsed} user={user} />;
  }

  return <GuestFooter collapsed={collapsed} nextPath={nextPath} />;
}

function SakerAppSidebar({
  collapsed,
  dashboardHref,
  guestActionNextPath,
  mobileNavigationId,
  mobileOpen,
  navItems,
  onCloseMobile,
  onToggleCollapsed,
  pathname,
  sessionState,
  user,
}: {
  collapsed: boolean;
  dashboardHref: string;
  guestActionNextPath: string;
  mobileNavigationId: string;
  mobileOpen: boolean;
  navItems: SakerNavItem[];
  onCloseMobile: () => void;
  onToggleCollapsed: () => void;
  pathname: string;
  sessionState: SakerAppShellSessionState;
  user?: AppUserSummary | null;
}) {
  const guestMode = sessionState === "guest";

  return (
    <>
      {mobileOpen ? (
        <>
          <button
            type="button"
            aria-label="Close navigation"
            className="fixed inset-0 z-[95] bg-black/60 backdrop-blur-sm lg:hidden"
            onClick={onCloseMobile}
          />

          <aside
            id={mobileNavigationId}
            className="fixed inset-y-0 left-0 z-[96] flex w-[min(18rem,calc(100vw-2rem))] flex-col overflow-y-auto border-r border-white/10 bg-[#080b10] px-4 py-5 shadow-2xl shadow-black/40 lg:hidden"
            aria-label="Platform navigation"
            aria-modal="true"
            role="dialog"
          >
            <div className="flex items-center justify-between gap-3">
              <Link
                href={dashboardHref}
                prefetch={false}
                className={`flex items-center gap-3 rounded-lg ${shellFocusRing}`}
                onClick={onCloseMobile}
              >
                <SakerBrandMark />
                <span className="block text-lg font-bold text-white">SAKER</span>
              </Link>
              <button
                type="button"
                className={`grid size-10 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white ${shellFocusRing}`}
                aria-label="Close navigation"
                onClick={onCloseMobile}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>

            <nav className="mt-8 flex flex-1 flex-col gap-1" aria-label="Platform navigation">
              {navItems.map((item) => (
                <NavLink
                  key={item.href}
                  active={isActive(pathname, item)}
                  guestLocked={guestMode && item.guestAccess === "locked"}
                  item={item}
                  onNavigate={onCloseMobile}
                />
              ))}
            </nav>

            <SakerAppFooter
              nextPath={guestActionNextPath}
              sessionState={sessionState}
              user={user}
            />
          </aside>
        </>
      ) : null}

      <aside
        className={[
          "fixed inset-y-0 left-0 z-40 hidden overflow-y-auto border-r border-white/10 bg-[#080b10] py-5 transition-[width] duration-200 lg:flex lg:flex-col",
          collapsed ? "w-20 px-3" : "w-64 px-4",
        ].join(" ")}
        aria-label="Platform navigation"
      >
        <div className={["flex items-center", collapsed ? "justify-center" : "justify-between gap-3"].join(" ")}>
          <Link
            href={dashboardHref}
            prefetch={false}
            className={[
              "rounded-lg",
              shellFocusRing,
              "flex items-center",
              collapsed ? "justify-center" : "gap-3 px-2",
            ].join(" ")}
          >
            <SakerBrandMark />
            {collapsed ? null : (
              <span className="block text-lg font-bold text-white">SAKER</span>
            )}
          </Link>
          {collapsed ? null : (
            <button
              type="button"
              className={`grid size-9 pointer-coarse:size-11 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white ${shellFocusRing}`}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              onClick={onToggleCollapsed}
            >
              <PanelLeftClose className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {collapsed ? (
          <button
            type="button"
            className={`mx-auto mt-5 grid size-10 pointer-coarse:size-11 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white ${shellFocusRing}`}
            aria-label="Expand sidebar"
            title="Expand sidebar"
            onClick={onToggleCollapsed}
          >
            <PanelLeftOpen className="size-4" aria-hidden="true" />
          </button>
        ) : null}

        <nav className="mt-8 flex flex-1 flex-col gap-1" aria-label="Platform navigation">
          {navItems.map((item) => (
            <NavLink
              key={item.href}
              active={isActive(pathname, item)}
              collapsed={collapsed}
              guestLocked={guestMode && item.guestAccess === "locked"}
              item={item}
            />
          ))}
        </nav>

        <SakerAppFooter
          collapsed={collapsed}
          nextPath={guestActionNextPath}
          sessionState={sessionState}
          user={user}
        />
      </aside>
    </>
  );
}

/** Places the search palette offers besides the navigation itself. */
const EXTRA_DESTINATIONS: PaletteDestination[] = [
  { label: "Log food", href: "/food", keywords: "calories macros meal diary nutrition" },
  { label: "Log my weight", href: "/body#log-weight", keywords: "weigh-in scale body" },
  { label: "Upload a FIT file", href: "/activities?import=fit", keywords: "import garmin zwift wahoo activity file" },
  { label: "Import from another app", href: "/migrate", keywords: "import csv history migrate hevy strong fitnotes macrofactor cronometer myfitnesspal" },
  { label: "Download all my data", href: "/imports#export-all", keywords: "export backup json" },
  { label: "Connect an AI assistant", href: "/settings#ai-connections", keywords: "chatgpt claude mcp" },
  { label: "Delete my account", href: "/settings#data-deletion", keywords: "remove close" },
];

function SakerAppTopNav({
  activeLabel,
  desktopHidden,
  destinations,
  mobileNavigationId,
  mobileOpen,
  onOpenMobile,
}: {
  activeLabel: string;
  destinations: PaletteDestination[];
  desktopHidden: boolean;
  mobileNavigationId: string;
  mobileOpen: boolean;
  onOpenMobile: () => void;
}) {
  return (
    <header
      className={[
        "sticky top-0 z-20 border-b border-white/10 bg-[#0b0f14]/90 px-4 py-3 backdrop-blur sm:px-6 lg:px-8",
        desktopHidden ? "lg:hidden" : "",
      ].join(" ")}
    >
      <div className="mx-auto flex max-w-[1500px] items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            className={`grid size-10 place-items-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white lg:hidden ${shellFocusRing}`}
            aria-label="Open navigation"
            aria-controls={mobileNavigationId}
            aria-expanded={mobileOpen}
            onClick={onOpenMobile}
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold text-white">{activeLabel}</h1>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <CommandPalette destinations={destinations} />
          <div
            id="platform-top-nav-actions"
            className="flex shrink-0 items-center gap-2"
            aria-label="Page actions"
          />
        </div>
      </div>
    </header>
  );
}

export default function SakerAppShell({
  children,
  dashboardHref = "/",
  defaultSidebarCollapsed = false,
  guestActionNextPath,
  performanceEnabled = false,
  progressionEnabled = false,
  sessionState,
  user,
  workspace = "standard",
}: SakerAppShellProps) {
  const pathname = usePathname() || "/";
  const resolvedSessionState = sessionState ?? (user ? "authenticated" : "guest");
  const resolvedGuestActionNextPath = guestActionNextPath ?? pathname;
  const [collapsed, setCollapsed] = useState(defaultSidebarCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileNavigationId = useId();
  const navItems = getNavItems(dashboardHref, performanceEnabled, progressionEnabled);
  const activeItem = navItems.find((item) => isActive(pathname, item));
  const denseWorkspace = workspace === "dense";
  const wideStandardWorkspace =
    !denseWorkspace &&
    navItems
      .filter((item) =>
        [dashboardHref, "/calendar", "/activities", "/performance", "/progression"].includes(item.href),
      )
      .some((item) => isActive(pathname, item));

  useEffect(() => {
    setCollapsed(ensurePlatformSidebarCollapsed(defaultSidebarCollapsed));

    function handleStorage(event: StorageEvent) {
      if (event.key === platformSidebarCollapsedStorageKey) {
        setCollapsed(loadPlatformSidebarCollapsed(defaultSidebarCollapsed));
      }
    }

    function handleCollapseEvent(event: Event) {
      const collapsedDetail = (event as CustomEvent<{ collapsed?: unknown }>).detail?.collapsed;
      if (typeof collapsedDetail !== "boolean") {
        return;
      }

      setCollapsed(collapsedDetail);
      savePlatformSidebarCollapsed(collapsedDetail);
    }

    window.addEventListener("storage", handleStorage);
    window.addEventListener(platformSidebarCollapseEvent, handleCollapseEvent);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(platformSidebarCollapseEvent, handleCollapseEvent);
    };
  }, [defaultSidebarCollapsed]);

  useEffect(() => {
    if (!mobileOpen) {
      return;
    }

    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileOpen(false);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = originalOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileOpen]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      savePlatformSidebarCollapsed(next);
      return next;
    });
  }, []);

  return (
    <div className="min-h-dvh bg-[#0b0f14] font-builder text-zinc-50 antialiased">
      <a
        href="#platform-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-zinc-950"
      >
        Skip to main content
      </a>
      <SakerAppSidebar
        collapsed={collapsed}
        dashboardHref={dashboardHref}
        guestActionNextPath={resolvedGuestActionNextPath}
        mobileNavigationId={mobileNavigationId}
        mobileOpen={mobileOpen}
        navItems={navItems}
        onCloseMobile={() => setMobileOpen(false)}
        onToggleCollapsed={toggleCollapsed}
        pathname={pathname}
        sessionState={resolvedSessionState}
        user={user}
      />
      <div
        className={[
          denseWorkspace ? "flex h-dvh min-h-0 flex-col overflow-hidden" : "min-h-dvh",
          collapsed ? "lg:pl-20" : "lg:pl-64",
        ].join(" ")}
      >
        <SakerAppTopNav
          activeLabel={activeItem?.label ?? "Saker"}
          desktopHidden={denseWorkspace}
          destinations={[...navItems.map((item) => ({ label: item.label, href: item.href })), ...EXTRA_DESTINATIONS]}
          mobileNavigationId={mobileNavigationId}
          mobileOpen={mobileOpen}
          onOpenMobile={() => setMobileOpen(true)}
        />
        <main
          id="platform-main"
          tabIndex={-1}
          className={
            denseWorkspace
              ? "relative min-h-0 flex-1 overflow-hidden"
              : [
                  "mx-auto flex w-full flex-col gap-6 px-4 py-5 sm:px-6 lg:px-8",
                  wideStandardWorkspace ? "max-w-none" : "max-w-[1500px]",
                ].join(" ")
          }
        >
          {children}
        </main>
      </div>
    </div>
  );
}
