"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ShieldCheck } from "lucide-react";

import { CONSENT_DOMAINS, type ConsentDomain } from "@/lib/assistant/catalog";

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";

export default function ConsentSheet({
  providerLabel,
  hosted = false,
  initial,
  onAccept,
  onCancel,
}: {
  providerLabel: string;
  /** Saker Pro's built-in AI: Saker passes the request to Anthropic. */
  hosted?: boolean;
  initial: readonly ConsentDomain[];
  onAccept: (domains: ConsentDomain[]) => void;
  onCancel: () => void;
}) {
  const [enabled, setEnabled] = useState<Set<ConsentDomain>>(() => new Set(initial));
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>("input, button")?.focus();
    return () => previous?.focus?.();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    // Keep keyboard focus inside the dialog while it is open.
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function toggle(domain: ConsentDomain, on: boolean) {
    setEnabled((current) => {
      const next = new Set(current);
      if (on) next.add(domain);
      else next.delete(domain);
      return next;
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={onKeyDown}
        className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-xl border border-white/10 bg-[#0f141b] p-5 shadow-2xl sm:rounded-xl"
      >
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-1 size-5 shrink-0 text-blue-200" aria-hidden="true" />
          <div>
            <h2 id={titleId} className="text-lg font-semibold text-white">
              Choose what {hosted ? "Claude" : providerLabel} can see
            </h2>
            {hosted ? (
              <p id={descriptionId} className="mt-2 text-sm leading-6 text-zinc-300">
                To answer, Saker sends your messages and any Saker data the assistant reads for you to Anthropic, which runs Claude,
                under Anthropic&apos;s commercial API terms. Saker keeps only token counts for your allowance, never your messages or
                replies. Switch off anything you don&apos;t want to share; the assistant won&apos;t be able to read or change it.
              </p>
            ) : (
              <p id={descriptionId} className="mt-2 text-sm leading-6 text-zinc-300">
                To answer, {providerLabel} receives your messages and any Saker data the assistant reads for you, under{" "}
                {providerLabel}&apos;s own data policy. Switch off anything you don&apos;t want to share; the assistant won&apos;t be able
                to read or change it.
              </p>
            )}
          </div>
        </div>

        <fieldset className="mt-5">
          <legend className="text-xs font-semibold uppercase text-zinc-500">Data the assistant may read</legend>
          <ul className="mt-2 space-y-2">
            {CONSENT_DOMAINS.map((domain) => (
              <li key={domain.id}>
                <label className="flex cursor-pointer items-start gap-3 rounded-md border border-white/10 bg-black/20 p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-300">
                  <input
                    type="checkbox"
                    checked={enabled.has(domain.id)}
                    onChange={(event) => toggle(domain.id, event.target.checked)}
                    className="mt-1 size-4 accent-blue-400"
                  />
                  <span>
                    <span className="block text-sm font-medium text-white">{domain.label}</span>
                    <span className="block text-xs leading-5 text-zinc-400">{domain.description}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <p className="mt-4 text-xs leading-5 text-zinc-500">
          Any change the assistant proposes appears as a card you approve or decline. Nothing changes without your tap.
        </p>

        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className={`inline-flex min-h-10 items-center justify-center rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 hover:bg-white/10 ${focusRing}`}
          >
            Not now
          </button>
          <button
            type="button"
            onClick={() => onAccept([...enabled])}
            className={`inline-flex min-h-10 items-center justify-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white hover:bg-blue-400 ${focusRing}`}
          >
            Share and start chatting
          </button>
        </div>
      </div>
    </div>
  );
}
