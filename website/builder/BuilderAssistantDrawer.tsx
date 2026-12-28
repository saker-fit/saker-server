"use client";

import { useEffect, useRef } from "react";
import { Bot, LoaderCircle, RotateCcw, ShieldCheck, X } from "lucide-react";

import {
  AssistantSetupEmpty,
  AvailabilityNotice,
  Composer,
  focusRing,
  StarterPrompts,
  Transcript,
} from "@/app/(platform)/assistant/_components/chat-parts";
import ConsentSheet from "@/app/(platform)/assistant/_components/consent-sheet";
import { useAssistantChat } from "@/app/(platform)/assistant/_components/use-assistant-chat";
import { ALL_CONSENT_DOMAINS } from "@/lib/assistant/catalog";
import { systemPrompt } from "@/lib/assistant/loop";
import { useBuilderStore } from "./store";

const BUILDER_STARTERS = [
  "Review this week of my plan. Is the load balanced?",
  "Make the last week of my plan a deload week.",
  "Swap my next interval run for an easy run.",
];

/** What the assistant should know about the Builder the athlete is looking at. */
export function builderContextPrompt(hasUnsavedChanges: boolean) {
  const state = useBuilderStore.getState();
  const selected = state.sessions.find((session) => session.id === state.selectedSessionId);
  const lines = [
    "The athlete is in the Saker Builder, the web plan editor, with this chat open beside their plan.",
    state.loadedDeviceProgramId != null
      ? `The Builder shows their saved Saker plan "${state.name || "Untitled"}" (program ${state.loadedDeviceProgramId}), ${state.weekCount} week(s), ${state.sessions.length} session(s)` +
        (state.planStartDate ? `, starting ${state.planStartDate}.` : ".")
      : "The Builder holds a local draft that has not been sent to Saker yet, so there is no saved plan for it to change.",
    hasUnsavedChanges
      ? "The Builder has unsaved local edits. Changes you propose apply to the plan saved in Saker, not to these edits; say so before proposing, and suggest the athlete sends their draft first if the change depends on it."
      : "The Builder matches the plan saved in Saker.",
    state.selectedDays.length
      ? `Selected plan days: ${[...state.selectedDays].sort((a, b) => Number(a) - Number(b)).join(", ")} (day 1 is the plan's first day).`
      : "",
    selected ? `The athlete is editing the session "${selected.exercise}" on plan day ${selected.date}.` : "",
    "After the athlete approves a change on its card, the Builder reloads the saved plan.",
  ].filter(Boolean);
  return systemPrompt() + "\n\n" + lines.join("\n");
}

export default function BuilderAssistantDrawer({
  open,
  onClose,
  hasUnsavedChanges,
  onPlanChanged,
  reloadState,
  seedPrompt = null,
}: {
  open: boolean;
  onClose: () => void;
  hasUnsavedChanges: boolean;
  /** A request from AI Generate, placed in the composer for the athlete to review and send. */
  seedPrompt?: { id: number; text: string } | null;
  /** Called after Saker applies an approved change, so the Builder can refresh. */
  onPlanChanged: () => void;
  reloadState: { status: "idle" | "loading" | "reloaded" | "stale" | "failed"; message?: string; onReload?: () => void };
}) {
  const unsavedRef = useRef(hasUnsavedChanges);
  unsavedRef.current = hasUnsavedChanges;
  const chat = useAssistantChat({
    system: () => builderContextPrompt(unsavedRef.current),
    onApplied: () => onPlanChanged(),
  });
  const panelRef = useRef<HTMLElement>(null);
  const placedSeed = useRef(0);
  const { setDraft } = chat;
  const assistantReady = !!chat.settings;

  useEffect(() => {
    if (!seedPrompt || !assistantReady || placedSeed.current === seedPrompt.id) return;
    placedSeed.current = seedPrompt.id;
    setDraft(seedPrompt.text);
  }, [assistantReady, seedPrompt, setDraft]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || chat.consentOpen) return;
      // Escape belongs to whatever dialog sits on top (editor, confirmations, Load Plan).
      if (document.querySelector('[data-testid="session-editor-shell"], [role="dialog"], [role="alertdialog"]')) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, chat.consentOpen]);

  const { settings, provider } = chat;

  // Stays mounted while closed (hidden) so the conversation survives closing.
  return (
    <>
      {/* Below xl the drawer overlays the planner. */}
      {open ? (
        <button type="button" aria-label="Close assistant" onClick={onClose} className="absolute inset-0 z-30 cursor-default bg-black/40 xl:hidden" />
      ) : null}
      <aside
        ref={panelRef}
        aria-label="Builder assistant"
        hidden={!open}
        className="flex h-full w-[min(400px,100vw)] shrink-0 flex-col border-l border-white/10 bg-[#0b0f14] max-xl:absolute max-xl:inset-y-0 max-xl:right-0 max-xl:z-40 max-xl:shadow-2xl max-xl:shadow-black/60 xl:w-[380px]"
      >
        <header className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="size-4 shrink-0 text-blue-200" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-white">Assistant</h2>
            {provider && settings ? (
              <span className="truncate text-xs text-zinc-500">
                {provider.label}
                {provider.hosted && chat.allowance ? " · " + chat.allowance.percentUsed + "% used" : ""}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1">
            {settings ? (
              <>
                <button
                  type="button"
                  onClick={() => chat.setConsentOpen(true)}
                  disabled={chat.busy}
                  aria-label="Data sharing"
                  title="Data sharing"
                  className={`grid size-11 place-items-center rounded-md text-zinc-400 hover:bg-white/5 hover:text-white disabled:opacity-50 ${focusRing}`}
                >
                  <ShieldCheck className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={chat.newChat}
                  disabled={!chat.entries.length}
                  aria-label="New chat"
                  title="New chat"
                  className={`grid size-11 place-items-center rounded-md text-zinc-400 hover:bg-white/5 hover:text-white disabled:opacity-50 ${focusRing}`}
                >
                  <RotateCcw className="size-4" aria-hidden="true" />
                </button>
              </>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close assistant"
              className={`grid size-11 place-items-center rounded-md text-zinc-400 hover:bg-white/5 hover:text-white ${focusRing}`}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        {hasUnsavedChanges ? (
          <p className="border-b border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs leading-5 text-amber-100">
            You have unsaved Builder edits. Changes the assistant proposes apply to your plan saved in Saker, not to these edits.
          </p>
        ) : null}

        {reloadState.status === "loading" ? (
          <p role="status" className="flex items-center gap-2 border-b border-white/10 px-3 py-2 text-xs text-zinc-300">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            Reloading your updated plan…
          </p>
        ) : reloadState.status === "reloaded" ? (
          <p role="status" className="border-b border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-100">
            The Builder now shows your updated plan.
          </p>
        ) : reloadState.status === "stale" ? (
          <div role="alert" className="space-y-2 border-b border-amber-400/20 bg-amber-400/10 px-3 py-2 text-xs text-amber-100">
            <p>Your plan changed in Saker. Reloading replaces the Builder, including your unsaved edits.</p>
            <button
              type="button"
              onClick={reloadState.onReload}
              className={`inline-flex min-h-9 items-center rounded-md border border-amber-200/30 px-3 font-semibold text-amber-50 hover:bg-amber-200/10 pointer-coarse:min-h-11 ${focusRing}`}
            >
              Reload plan (discard edits)
            </button>
          </div>
        ) : reloadState.status === "failed" ? (
          <p role="alert" className="border-b border-red-400/20 bg-red-400/10 px-3 py-2 text-xs text-red-100">
            {reloadState.message ?? "The change was applied, but the Builder couldn't reload it. Use Load Plan to refresh."}
          </p>
        ) : null}

        {settings === undefined ? (
          <p role="status" className="flex items-center gap-2 p-3 text-sm text-zinc-400">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            Loading the assistant…
          </p>
        ) : !settings ? (
          <div className="overflow-y-auto p-3">
            <AssistantSetupEmpty compact />
          </div>
        ) : (
          <>
            <div className="px-3 pt-3 empty:hidden">
              <AvailabilityNotice chat={chat} />
            </div>
            <Transcript
              chat={chat}
              compact
              empty={
                chat.availability.state === "ready" ? (
                  <StarterPrompts
                    chat={chat}
                    prompts={BUILDER_STARTERS}
                    intro="Ask about the plan you're looking at. I propose changes on a card; nothing changes until you approve it."
                  />
                ) : null
              }
            />
            <div className="px-3">
              <Composer chat={chat} placeholder="Ask about or change this plan" />
            </div>
          </>
        )}
      </aside>

      {open && chat.consentOpen && provider ? (
        <ConsentSheet
          providerLabel={provider.label}
          hosted={provider.hosted === true}
          initial={chat.consent?.domains ?? ALL_CONSENT_DOMAINS}
          onAccept={chat.acceptConsent}
          onCancel={chat.cancelConsent}
        />
      ) : null}
    </>
  );
}
