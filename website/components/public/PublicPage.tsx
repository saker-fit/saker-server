import Link from "next/link";
import type { ReactNode } from "react";

import Footer from "@/components/Footer";
import JsonLd from "@/components/JsonLd";
import SiteHeader from "@/components/SiteHeader";
import { getSiteUrl } from "@/lib/site-url";

export type Crumb = { label: string; href: string };

type Props = {
  title: string;
  intro?: ReactNode;
  /** The pages above this one, without Home and without the page itself. */
  crumbs?: Crumb[];
  /** This page's path, for the breadcrumb data. */
  path: string;
  children: ReactNode;
  /** Text pages read better narrow. */
  narrow?: boolean;
};

/** Header, breadcrumb, title and footer shared by the calculators, help and self-hosting pages. */
export default function PublicPage({ title, intro, crumbs = [], path, children, narrow = false }: Props) {
  const width = narrow ? "max-w-3xl" : "max-w-5xl";
  const trail = [{ label: "Home", href: "/" }, ...crumbs];
  return (
    <div className="flex min-h-screen w-full flex-col bg-background-dark font-display text-white antialiased">
      <SiteHeader />
      <main className={`mx-auto w-full flex-1 px-4 py-10 sm:px-6 sm:py-14 ${width}`}>
        <nav aria-label="Breadcrumb" className="mb-6 text-sm text-slate-400">
          <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {trail.map((crumb) => (
              <li key={crumb.href} className="flex items-center gap-2">
                <Link href={crumb.href} className="transition-colors hover:text-white">{crumb.label}</Link>
                <span aria-hidden="true" className="text-slate-600">/</span>
              </li>
            ))}
            <li aria-current="page" className="text-slate-300">{title}</li>
          </ol>
        </nav>
        <h1 className="font-headline text-3xl font-bold tracking-tight text-white sm:text-4xl">{title}</h1>
        {intro ? <div className="mt-4 max-w-3xl text-base leading-7 text-slate-300">{intro}</div> : null}
        <div className="mt-8">{children}</div>
      </main>
      <Footer />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [...trail, { label: title, href: path }].map((crumb, index) => ({
            "@type": "ListItem",
            position: index + 1,
            name: crumb.label,
            item: `${getSiteUrl()}${crumb.href}`,
          })),
        }}
      />
    </div>
  );
}
