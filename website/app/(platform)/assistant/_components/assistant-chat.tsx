"use client";

import Link from "next/link";
import { useState } from "react";
import { History, LoaderCircle, Plus, ShieldCheck, Trash2, X } from "lucide-react";

import ConfirmDialog from "@/components/ui/ConfirmDialog";
import {
  allowanceLabel,
  AssistantSetupEmpty,
  AvailabilityNotice,
  Composer,
  focusRing,
  secondaryButton,
  StarterPrompts,
  Transcript,
} from "@/app/(platform)/assistant/_components/chat-parts";
import ConsentSheet from "@/app/(platform)/assistant/_components/consent-sheet";
import { useAssistantChat, type AssistantChatState } from "@/app/(platform)/assistant/_components/use-assistant-chat";
import { ALL_CONSENT_DOMAINS } from "@/lib/assistant/catalog";

const STARTERS = [
  "How did my training go over the last 7 days?",
  "What's on my plan this week, and is anything missing?",
  "Summarize my nutrition this week against my targets.",
  "How has my weight trended over the last month?",
];

function formatThreadDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function ThreadList({
  chat,
  onPicked,
  onDeleteAll,
}: {
  chat: AssistantChatState;
  onPicked?: () => void;
  onDeleteAll: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <button
        type="button"
        onClick={() => {
          chat.newChat();
          onPicked?.();
        }}
        disabled={chat.busy}
        className={`${secondaryButton} w-full justify-start`}
      >
        <Plus className="size-4" aria-hidden="true" />
        New chat
      </button>
      <p className="mt-4 text-xs uppercase text-zinc-500">Recent chats</p>
      {chat.threads.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-500">Your chats are saved in this browser only.</p>
      ) : (
        <ul className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto">
          {chat.threads.map((thread) => (
            <li key={thread.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  chat.openThread(thread.id);
                  onPicked?.();
                }}
                disabled={chat.busy}
                aria-current={thread.id === chat.threadId ? "true" : undefined}
                className={`min-h-11 min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm disabled:opacity-50 ${
                  thread.id === chat.threadId ? "bg-blue-500/15 text-white" : "text-zinc-300 hover:bg-white/5"
                } ${focusRing}`}
              >
                <span className="block truncate">{thread.title}</span>
                <span className="block text-[11px] text-zinc-500">{formatThreadDate(thread.updatedAt)}</span>
              </button>
              <button
                type="button"
                onClick={() => chat.deleteThread(thread.id)}
                aria-label={`Delete chat: ${thread.title}`}
                className={`grid size-9 shrink-0 place-items-center rounded-md text-zinc-500 opacity-0 hover:bg-white/5 hover:text-red-300 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100 ${focusRing}`}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {chat.threads.length > 0 ? (
        <button type="button" onClick={onDeleteAll} className={`mt-3 min-h-11 text-left text-xs text-zinc-500 hover:text-red-300 ${focusRing}`}>
          Delete all saved chats
        </button>
      ) : null}
    </div>
  );
}

export default function AssistantChat({ owner = null }: { owner?: string | null }) {
  const chat = useAssistantChat({ owner });
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const { settings, provider } = chat;

  if (settings === undefined)
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-zinc-400">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        Loading the assistant…
      </p>
    );

  if (!settings)
    return (
      <div className="mx-auto w-full max-w-3xl">
        <h2 className="text-2xl font-semibold text-white">Assistant</h2>
        <div className="mt-6">
          <AssistantSetupEmpty />
        </div>
      </div>
    );

  return (
    // Fixed height so the conversation, not the page, scrolls.
    <div className="mx-auto flex h-[calc(100dvh-9rem)] min-h-[26rem] w-full max-w-6xl gap-6">
      <aside aria-label="Saved chats" className="hidden w-64 shrink-0 flex-col lg:flex">
        <ThreadList chat={chat} onDeleteAll={() => setConfirmDeleteAll(true)} />
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="text-lg font-semibold text-white">Assistant</h2>
            {provider ? (
              <Link
                href="/settings#ai-assistant"
                className={`truncate rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-300 hover:bg-white/10 ${focusRing}`}
                title="Change provider or model in Settings"
              >
                {provider.label} · {settings.model}
              </Link>
            ) : null}
            {provider?.hosted && chat.allowance ? (
              <span className="truncate text-xs text-zinc-400">{allowanceLabel(chat.allowance.percentUsed)}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              aria-expanded={historyOpen}
              className={`${secondaryButton} lg:hidden`}
            >
              <History className="size-4" aria-hidden="true" />
              Chats
            </button>
            <button type="button" onClick={() => chat.setConsentOpen(true)} disabled={chat.busy} className={secondaryButton}>
              <ShieldCheck className="size-4" aria-hidden="true" />
              Data sharing
            </button>
            <button type="button" onClick={chat.newChat} disabled={!chat.entries.length} className={`${secondaryButton} lg:hidden`}>
              <Plus className="size-4" aria-hidden="true" />
              New chat
            </button>
          </div>
        </header>

        {historyOpen ? (
          <div className="relative z-10 mt-2 flex max-h-[60dvh] flex-col rounded-lg border border-white/10 bg-[#0f141c] p-3 shadow-xl shadow-black/40 lg:hidden">
            <button
              type="button"
              onClick={() => setHistoryOpen(false)}
              aria-label="Close saved chats"
              className={`absolute right-2 top-2 grid size-11 place-items-center rounded-md text-zinc-400 hover:bg-white/5 ${focusRing}`}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
            <ThreadList chat={chat} onPicked={() => setHistoryOpen(false)} onDeleteAll={() => setConfirmDeleteAll(true)} />
          </div>
        ) : null}

        <div className="mt-3">
          <AvailabilityNotice chat={chat} />
        </div>

        <Transcript
          chat={chat}
          empty={
            chat.availability.state === "ready" ? (
              <StarterPrompts
                chat={chat}
                prompts={STARTERS}
                intro="I can read your workouts, plan, nutrition, weight, recovery and device health, and propose changes you approve on a card. Try:"
              />
            ) : null
          }
        />

        {chat.waking ? (
          <p role="status" className="mb-2 flex items-center gap-2 text-sm text-amber-100">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            Saker is waking up. Retrying…
          </p>
        ) : null}

        <Composer chat={chat} />
      </div>

      {chat.consentOpen && provider ? (
        <ConsentSheet
          providerLabel={provider.label}
          hosted={provider.hosted === true}
          initial={chat.consent?.domains ?? ALL_CONSENT_DOMAINS}
          onAccept={chat.acceptConsent}
          onCancel={chat.cancelConsent}
        />
      ) : null}

      <ConfirmDialog
        open={confirmDeleteAll}
        title="Delete all saved chats?"
        description="This removes every conversation saved in this browser for your account. Nothing in your Saker data changes."
        confirmLabel="Delete all"
        onConfirm={() => {
          chat.deleteAllThreads();
          setConfirmDeleteAll(false);
        }}
        onClose={() => setConfirmDeleteAll(false)}
      />
    </div>
  );
}
