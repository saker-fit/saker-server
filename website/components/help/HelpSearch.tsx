"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { searchHelp, type HelpEntry } from "@/lib/help/search";

function Entry({ entry }: { entry: HelpEntry }) {
  return (
    <li>
      <Link href={`/help/${entry.slug}`} className="group block py-4">
        <span className="font-semibold text-white underline-offset-4 group-hover:underline">{entry.title}</span>
        <span className="mt-1 block text-sm leading-6 text-slate-400">{entry.summary}</span>
      </Link>
    </li>
  );
}

const listClass = "divide-y divide-white/5 border-y border-white/5";

export default function HelpSearch({ entries, categories }: { entries: HelpEntry[]; categories: readonly string[] }) {
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const found = searchHelp(entries, query);
  return (
    <>
      <div role="search" className="relative max-w-xl">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search help"
          placeholder="Search help"
          className="h-12 w-full rounded-lg border border-border-dark bg-surface-dark pl-12 pr-4 text-white placeholder:text-slate-400 focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
      </div>
      <p className="sr-only" aria-live="polite">{searching ? `${found.length} ${found.length === 1 ? "article" : "articles"} found` : ""}</p>
      {searching ? (
        <div className="mt-8">
          {found.length > 0 ? (
            <ul className={listClass}>{found.map((entry) => <Entry key={entry.slug} entry={entry} />)}</ul>
          ) : (
            <p className="text-slate-300">
              No article matches that. Try fewer words, or{" "}
              <Link href="/support" className="font-medium text-white underline underline-offset-4 hover:text-primary">ask us</Link>.
            </p>
          )}
        </div>
      ) : (
        <div className="mt-10 grid gap-x-12 gap-y-10 md:grid-cols-2">
          {categories.map((category) => (
            <section key={category}>
              <h2 className="mb-3 text-xl font-semibold text-white">{category}</h2>
              <ul className={listClass}>
                {entries.filter((entry) => entry.category === category).map((entry) => <Entry key={entry.slug} entry={entry} />)}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}
