"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";

import { searchMyDataAction, type SearchActionResult } from "@/app/(platform)/_components/search-actions";
import { useDialogFocus } from "@/components/ui/use-dialog-focus";
import { SEARCH_MIN_LENGTH } from "@/lib/search/search-data";

export interface PaletteDestination {
  label: string;
  href: string;
  /** Extra words that should find it ("upload", "export"…). */
  keywords?: string;
}

type Option = { id: string; group: string; title: string; detail: string; href: string };

const KIND_GROUP: Record<string, string> = { activity: "Activities", exercise: "Exercises", planned: "Planned sessions" };
const KIND_NAME: Record<string, string> = { activity: "Activities", exercise: "Exercises", planned: "Planned sessions" };

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";

/**
 * Ctrl+K / Cmd+K, or the Search button: go to any page, or find your own
 * activities, exercises and planned sessions by name. A combobox with a
 * listbox, so it works from the keyboard and with a screen reader.
 */
export default function CommandPalette({ destinations }: { destinations: PaletteDestination[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<SearchActionResult | null>(null);
  const [searching, startSearch] = useTransition();
  const panel = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const listId = `${baseId}-list`;

  useDialogFocus(open, panel, () => setOpen(false));

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setFound(null);
      setActive(0);
    }
  }, [open]);

  // Ask the server only after typing pauses, and only for a long enough query.
  useEffect(() => {
    const text = query.trim();
    if (!open || text.length < SEARCH_MIN_LENGTH) {
      setFound(null);
      return;
    }
    // A newer query (or closing the palette) makes this search obsolete: its
    // answer, success or failure, is then dropped instead of shown.
    let current = true;
    const timer = window.setTimeout(() => {
      startSearch(async () => {
        try {
          const response = await searchMyDataAction(text);
          if (current) setFound(response);
        } catch {
          if (current) setFound({ results: [], failed: ["activity", "exercise", "planned"], message: null });
        }
      });
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const options = useMemo<Option[]>(() => {
    const text = query.trim().toLowerCase();
    const pages = destinations
      .filter((item) => !text || `${item.label} ${item.keywords ?? ""}`.toLowerCase().includes(text))
      .map((item, index) => ({ id: `${baseId}-page-${index}`, group: "Go to", title: item.label, detail: "", href: item.href }));
    const data = (found?.results ?? []).map((result, index) => ({
      id: `${baseId}-result-${index}`,
      group: KIND_GROUP[result.kind],
      title: result.title,
      detail: result.detail,
      href: result.href,
    }));
    return [...pages, ...data];
  }, [baseId, destinations, found, query]);

  useEffect(() => setActive(0), [query, found]);

  function go(option: Option | undefined) {
    if (!option) return;
    setOpen(false);
    router.push(option.href);
  }

  function onInputKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(options[active]);
    }
  }

  const text = query.trim();
  const status = searching
    ? "Searching your data…"
    : found?.message
      ? found.message
      : found && found.failed.length
        ? `${found.failed.map((kind) => KIND_NAME[kind]).join(" and ")} could not be searched just now.`
        : text.length >= SEARCH_MIN_LENGTH && found && options.length === 0
          ? "Nothing matches."
          : `${options.length} result${options.length === 1 ? "" : "s"}`;

  // Options stay in one flat order (for the arrow keys); the list shows them in labelled groups.
  const groups: Array<{ name: string; items: Array<{ option: Option; index: number }> }> = [];
  options.forEach((option, index) => {
    const last = groups.at(-1);
    if (last && last.name === option.group) last.items.push({ option, index });
    else groups.push({ name: option.group, items: [{ option, index }] });
  });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+K Meta+K"
        className={`inline-flex min-h-10 items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-sm font-medium text-zinc-300 transition-colors hover:bg-white/10 hover:text-white ${focusRing}`}
      >
        <Search className="size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Search</span>
        <kbd className="hidden rounded border border-white/15 px-1.5 text-xs text-zinc-500 md:inline">Ctrl K</kbd>
      </button>

      {open ? (
        <div className="fixed inset-0 z-[97] flex items-start justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-sm" onClick={() => setOpen(false)}>
          <div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label="Search Saker"
            className="w-full max-w-xl overflow-hidden rounded-xl border border-white/10 bg-[#11161d] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-white/10 px-3">
              <Search className="size-4 shrink-0 text-zinc-500" aria-hidden="true" />
              <input
                data-dialog-autofocus
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={options[active]?.id}
                aria-autocomplete="list"
                aria-label="Search pages and your data"
                placeholder="Search pages, activities, exercises, planned sessions"
                value={query}
                maxLength={60}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onInputKey}
                className="min-h-12 w-full bg-transparent text-base text-white placeholder:text-zinc-500 focus:outline-none"
              />
            </div>
            <div id={listId} role="listbox" aria-label="Results" className="max-h-[55vh] overflow-y-auto py-2">
              {groups.map((group) => (
                <div key={group.name} role="group" aria-labelledby={`${listId}-${group.name.replace(/W+/g, "-")}`}>
                  <p id={`${listId}-${group.name.replace(/W+/g, "-")}`} className="px-4 pb-1 pt-2 text-xs uppercase tracking-[0.18em] text-zinc-500">
                    {group.name}
                  </p>
                  {group.items.map(({ option, index }) => (
                    <div
                      key={option.id}
                      id={option.id}
                      role="option"
                      aria-selected={index === active}
                      onMouseEnter={() => setActive(index)}
                      onClick={() => go(option)}
                      className={[
                        "mx-2 flex cursor-pointer items-baseline justify-between gap-3 rounded-md px-3 py-2 text-sm",
                        index === active ? "bg-blue-500/20 text-white" : "text-zinc-200",
                      ].join(" ")}
                    >
                      <span className="truncate">{option.title}</span>
                      {option.detail ? <span className="shrink-0 text-xs text-zinc-500">{option.detail}</span> : null}
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <p role="status" aria-live="polite" className="border-t border-white/10 px-4 py-2 text-xs text-zinc-500">
              {status}
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
