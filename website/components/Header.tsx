"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import ResponsiveImage from './ResponsiveImage';
import { Menu, X } from 'lucide-react';
import { getBuilderUrl } from '@/lib/site-url';

type NavItem = { label: string; href: string; external?: boolean };

/** One list for the desktop and mobile menus, in this order. Connect AI is in the footer. */
export function headerNavItems(builderUrl: string, showPro = false): NavItem[] {
  return [
    { label: "App", href: "/#app" },
    { label: "Builder", href: builderUrl, external: true },
    { label: "Features", href: "/#features" },
    { label: "Free & Pro", href: "/#pricing" },
    { label: "Blog", href: "/blog" },
    // Only while Saker Pro is on sale (lib/pro/checkout.ts proOnSale, decided on the server).
    ...(showPro ? [{ label: "Pro", href: "/pro" }] : []),
  ];
}

function NavLink({ item, className, onClick }: { item: NavItem; className: string; onClick?: () => void }) {
  // The Builder lives on the app host, so it is a plain link rather than a client-side route.
  return item.external
    ? <a href={item.href} onClick={onClick} className={className}>{item.label}</a>
    : <Link href={item.href} onClick={onClick} className={className}>{item.label}</Link>;
}

const Header: React.FC<{ showPro?: boolean }> = ({ showPro = false }) => {
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const navItems = headerNavItems(getBuilderUrl(), showPro);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMobileOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border-dark bg-background-dark/95 backdrop-blur supports-[backdrop-filter]:bg-background-dark/80">
      <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-6 lg:px-8">
        {/* Logo Area */}
        <Link href="/" className="flex items-center gap-3 select-none cursor-pointer group">
          <ResponsiveImage
            width={48} height={48} loading="eager" fetchPriority="high"
            src="/media/web_icon_nobg.png"
            alt="Saker Logo"
            className="size-12 object-contain"
          />
          <div className="flex items-baseline gap-2">
            <h2 className="text-lg font-bold tracking-wider text-white sm:text-xl font-headline">
              SAKER
            </h2>
          </div>
        </Link>

        {/* Desktop Navigation Links */}
        <nav aria-label="Main navigation" className="hidden md:flex items-center gap-6">
          {navItems.map((item) => (
            <NavLink key={item.label} item={item} className="text-sm font-medium text-slate-400 hover:text-white transition-colors tracking-wide" />
          ))}
          <Link
            href="/login"
            className="text-sm font-medium text-slate-200 hover:text-white transition-colors tracking-wide"
          >
            Sign in
          </Link>
          <Link
            href="/#get-started"
            className="inline-flex h-10 items-center justify-center rounded border border-primary/30 bg-primary px-4 text-sm font-bold tracking-wide text-white transition-all hover:bg-blue-500 hover:shadow-[0_0_20px_rgba(59,130,246,0.25)]"
          >
            Get Started
          </Link>
        </nav>

        {/* Mobile Menu Button */}
        <button
          ref={menuButton}
          type="button"
          aria-label={mobileOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={mobileOpen}
          aria-controls="saker-mobile-navigation"
          className="md:hidden text-slate-400 hover:text-white transition-colors"
          onClick={() => setMobileOpen(!mobileOpen)}
        >
          {mobileOpen ? <X size={24} /> : <Menu size={24} />}
        </button>
      </div>

      {/* Mobile Nav Drawer */}
      {mobileOpen && (
        <nav id="saker-mobile-navigation" aria-label="Mobile navigation" className="md:hidden border-t border-border-dark bg-background-dark/98 backdrop-blur px-4 py-4 space-y-3">
          {navItems.map((item) => (
            <NavLink
              key={item.label}
              item={item}
              onClick={() => setMobileOpen(false)}
              className="block w-full text-left text-sm font-medium text-slate-400 hover:text-white transition-colors tracking-wide py-2"
            />
          ))}
          <Link
            href="/login" onClick={() => setMobileOpen(false)}
            className="block w-full text-left text-sm font-medium text-slate-200 hover:text-white transition-colors tracking-wide py-2"
          >
            Sign in
          </Link>
          <Link
            href="/#get-started" onClick={() => setMobileOpen(false)}
            className="mt-2 flex h-11 w-full items-center justify-center rounded border border-primary/30 bg-primary px-4 text-sm font-bold tracking-wide text-white transition-all hover:bg-blue-500"
          >
            Get Started
          </Link>
        </nav>
      )}
    </header>
  );
};

export default Header;
