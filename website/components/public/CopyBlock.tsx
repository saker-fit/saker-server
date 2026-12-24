"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

/** Text to paste elsewhere, with a copy button. Commands scroll sideways; prose wraps. */
export default function CopyBlock({ text, label, wrap = false }: { text: string; label: string; wrap?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-border-dark bg-surface-dark/60">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border-dark pl-4 pr-2">
        <span className="text-sm text-slate-400">{label}</span>
        <button type="button" onClick={copy} className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-slate-200 hover:bg-white/5 hover:text-white">
          {state === "copied" ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          <span aria-live="polite" className="text-sm">{state === "copied" ? "Copied" : state === "failed" ? "Select it to copy" : "Copy"}</span>
        </button>
      </div>
      <pre tabIndex={wrap ? undefined : 0} aria-label={wrap ? undefined : label} className={`p-4 text-sm leading-6 text-slate-200 ${wrap ? "whitespace-pre-wrap font-display" : "overflow-x-auto font-mono"}`}>
        {text}
      </pre>
    </div>
  );
}
