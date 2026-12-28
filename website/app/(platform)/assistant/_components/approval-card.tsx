"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckCircle, ClipboardCheck, XCircle } from "lucide-react";

import type { ApplyReceipt, ApprovalCard as Card } from "@/lib/assistant/types";
import { AssistantRouteError } from "@/lib/assistant/tools-client";

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
const MAX_ROWS = 80;
// Planner sets sit at exercises › #n › sets › #n › field.
const MAX_DEPTH = 5;
const HIDDEN_KEYS = new Set(["id", "version", "expected_version", "owner_id", "user_id"]);
const systemNow = () => Date.now();

export type ApprovalOutcome =
  | { status: "applied"; receipt: ApplyReceipt }
  | { status: "declined" }
  | { status: "failed"; code: string; message: string };

function label(path: string[]) {
  return path
    .map((part) => (/^\d+$/.test(part) ? "#" + (Number(part) + 1) : part.replaceAll("_", " ")))
    .join(" › ");
}
function display(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" || typeof value === "string") return String(value);
  // Deeper than the rows go: still show it, so nothing is approved unseen.
  return JSON.stringify(value);
}
/** Flattens a record into readable field paths, bounded in depth. */
export function flatten(value: unknown, path: string[] = [], out = new Map<string, string>()) {
  if (value !== null && typeof value === "object" && path.length < MAX_DEPTH) {
    const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value);
    if (Array.isArray(value) && value.length === 0) out.set(label(path), "None");
    for (const [key, entry] of entries) if (!HIDDEN_KEYS.has(key)) flatten(entry, [...path, key], out);
    return out;
  }
  out.set(path.length ? label(path) : "Value", display(value));
  return out;
}

function ChangeRows({ before, after }: { before: unknown; after: unknown }) {
  const [showAll, setShowAll] = useState(false);
  const was = before === null ? new Map<string, string>() : flatten(before);
  const now = after === null ? new Map<string, string>() : flatten(after);
  const fields = [...new Set([...was.keys(), ...now.keys()])];
  const isChanged = (field: string) => (was.get(field) ?? "—") !== (now.get(field) ?? "—");
  const changedFields = fields.filter(isChanged);
  const ordered = [...changedFields, ...fields.filter((field) => !isChanged(field))];
  const shown = showAll ? ordered : ordered.slice(0, MAX_ROWS);
  const hiddenChanges = Math.max(0, changedFields.length - shown.length);
  if (before === null && after === null) return <p className="text-sm text-zinc-400">No details.</p>;
  return (
    <>
      {before === null ? <p className="text-xs font-semibold uppercase text-emerald-200">New</p> : null}
      {after === null ? <p className="text-xs font-semibold uppercase text-red-200">Removed</p> : null}
      <ul className="mt-2 divide-y divide-white/5">
        {shown.map((field) => {
          const from = was.get(field) ?? "—";
          const to = now.get(field) ?? "—";
          const changed = isChanged(field);
          return (
            <li key={field} className={`py-2 text-sm ${changed ? "" : "text-zinc-400"}`}>
              <p className="text-xs text-zinc-500">
                {field}
                {changed ? <span className="ml-2 rounded bg-amber-400/15 px-1.5 text-[11px] font-semibold text-amber-100">Changed</span> : null}
              </p>
              <div className="mt-1 grid grid-cols-2 gap-3">
                <p className="min-w-0 break-words">
                  <span className="sr-only">Before: </span>
                  <span className={changed ? "text-zinc-400 line-through decoration-zinc-600" : ""}>{from}</span>
                </p>
                <p className="min-w-0 break-words">
                  <span className="sr-only">After: </span>
                  <span className={changed ? "font-medium text-white" : ""}>{to}</span>
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {fields.length > shown.length ? (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className={`mt-2 min-h-11 rounded-md text-left text-sm font-semibold text-blue-200 underline underline-offset-2 hover:text-blue-100 ${focusRing}`}
        >
          {hiddenChanges > 0
            ? `Show all ${fields.length} fields (${hiddenChanges} more ${hiddenChanges === 1 ? "change" : "changes"})`
            : `Show all ${fields.length} fields`}
        </button>
      ) : null}
    </>
  );
}

export default function ApprovalCard({
  card,
  onApply,
  onResolved,
  now = systemNow,
}: {
  card: Card;
  onApply: (kind: Card["kind"], previewId: string) => Promise<ApplyReceipt>;
  onResolved?: (card: Card, outcome: ApprovalOutcome) => void;
  now?: () => number;
}) {
  const [state, setState] = useState<"idle" | "applying" | ApprovalOutcome["status"]>("idle");
  const [message, setMessage] = useState("");
  const statusRef = useRef<HTMLParagraphElement>(null);
  const titleId = useId();
  const expiresAt = Date.parse(card.expires_at);
  const [expired, setExpired] = useState(() => Number.isFinite(expiresAt) && expiresAt <= now());

  useEffect(() => {
    if (!Number.isFinite(expiresAt) || expired || state !== "idle") return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, Math.min(expiresAt - now(), 2_147_000_000)));
    return () => clearTimeout(timer);
  }, [expiresAt, expired, state, now]);

  function finish(outcome: ApprovalOutcome, text: string) {
    setState(outcome.status);
    setMessage(text);
    onResolved?.(card, outcome);
    requestAnimationFrame(() => statusRef.current?.focus());
  }

  async function approve() {
    if (state !== "idle" && state !== "failed") return;
    if (Number.isFinite(expiresAt) && expiresAt <= now()) {
      setExpired(true);
      return;
    }
    setState("applying");
    setMessage("Applying your approved changes…");
    try {
      const receipt = await onApply(card.kind, card.preview_id);
      finish(
        { status: "applied", receipt },
        receipt.duplicate ? "These changes were already applied." : "Applied. Your Saker data is updated.",
      );
    } catch (error) {
      const code = error instanceof AssistantRouteError ? error.code : "waking";
      const text =
        error instanceof AssistantRouteError
          ? error.message
          : "Saker may be waking up or temporarily unavailable. Wait a moment, then try again.";
      if (code === "expired") setExpired(true);
      finish({ status: "failed", code, message: text }, text);
    }
  }

  function decline() {
    if (state !== "idle" && state !== "failed") return;
    finish({ status: "declined" }, "Declined. Nothing was changed.");
  }

  const settled = state === "applied" || state === "declined";
  const canAct = !settled && state !== "applying" && !expired;
  const expiresLabel = Number.isFinite(expiresAt)
    ? new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-lg border border-blue-300/25 bg-[linear-gradient(180deg,rgba(59,130,246,0.10),rgba(255,255,255,0.02))] p-4"
    >
      <header className="flex items-start gap-3">
        <ClipboardCheck className="mt-0.5 size-5 shrink-0 text-blue-200" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase text-blue-200">Review before anything changes</p>
          <h3 id={titleId} className="mt-1 break-words text-base font-semibold text-white">
            {card.summary}
          </h3>
          {expiresLabel ? (
            <p className="mt-1 text-xs text-zinc-400">{expired ? "This preview expired." : "Preview expires at " + expiresLabel + "."}</p>
          ) : null}
        </div>
      </header>

      <ol className="mt-4 space-y-3">
        {card.changes.map((change, index) => (
          <li key={index} className="rounded-md border border-white/10 bg-black/20 p-3">
            <h4 className="break-words text-sm font-semibold text-zinc-100">{change.title}</h4>
            <div className="mt-2 grid grid-cols-2 gap-3 text-[11px] font-semibold uppercase text-zinc-500" aria-hidden="true">
              <span>Before</span>
              <span>After</span>
            </div>
            <ChangeRows before={change.before} after={change.after} />
          </li>
        ))}
      </ol>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void approve()}
          disabled={!canAct}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
        >
          <CheckCircle className="size-4" aria-hidden="true" />
          {state === "applying" ? "Applying…" : state === "failed" ? "Try approving again" : "Approve"}
        </button>
        <button
          type="button"
          onClick={decline}
          disabled={!canAct}
          className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
        >
          <XCircle className="size-4" aria-hidden="true" />
          Decline
        </button>
      </div>
      <p
        ref={statusRef}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className={`mt-3 min-h-5 text-sm outline-none ${
          state === "applied" ? "text-emerald-200" : state === "failed" ? "text-red-200" : "text-zinc-300"
        }`}
      >
        {expired && !settled && state !== "failed" ? "This preview expired. Ask the assistant for a new one." : message}
      </p>
    </section>
  );
}
