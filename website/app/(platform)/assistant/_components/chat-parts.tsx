"use client";

import Link from "next/link";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, Bot, Check, Copy, KeyRound, LoaderCircle, Send, Sparkles, Square, TriangleAlert, Wrench } from "lucide-react";

import ApprovalCard from "@/app/(platform)/assistant/_components/approval-card";
import Markdown from "@/app/(platform)/assistant/_components/markdown";
import { MAX_MESSAGE_LENGTH, type AssistantChatState } from "@/app/(platform)/assistant/_components/use-assistant-chat";
import { appDownloadLinks, GET_APP_PATH } from "@/lib/app-download";
import { sakerProEnabled } from "@/lib/assistant/saker-pro";
import { SELF_HOSTED } from "@/lib/self-hosted.mjs";

export const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
export const secondaryButton = `inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-3 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

function formatTime(value?: string) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      }}
      className={`inline-flex min-h-8 items-center gap-1 rounded px-1.5 text-xs text-zinc-500 hover:text-zinc-200 pointer-coarse:min-h-11 ${focusRing}`}
      aria-label={copied ? "Copied" : "Copy reply"}
    >
      {copied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/**
 * The conversation. Scrolls itself; it follows new output while the reader is
 * at the bottom and offers "Jump to latest" when they have scrolled up.
 * Screen readers hear one announcement per finished reply, not every chunk.
 */
export function Transcript({
  chat,
  empty,
  compact = false,
}: {
  chat: AssistantChatState;
  empty?: ReactNode;
  compact?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const [announcement, setAnnouncement] = useState("");
  const { entries, lastReplyAt, busy } = chat;

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && pinned) element.scrollTop = element.scrollHeight;
  }, [entries, pinned]);

  useEffect(() => {
    if (!lastReplyAt || busy) return;
    const last = [...entries].reverse().find((entry) => entry.kind === "assistant" || entry.kind === "notice");
    setAnnouncement(last ? (last.kind === "assistant" ? "Assistant replied." : last.text) : "");
  }, [lastReplyAt, busy, entries]);

  const jumpToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    setPinned(true);
  };

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        role="log"
        aria-label="Conversation"
        aria-live="off"
        aria-busy={busy}
        tabIndex={0}
        onScroll={(event) => {
          const element = event.currentTarget;
          setPinned(element.scrollHeight - element.scrollTop - element.clientHeight < 48);
        }}
        className={`h-full space-y-4 overflow-y-auto overscroll-contain ${compact ? "px-3 py-3" : "px-1 py-4"} ${focusRing}`}
      >
        {entries.length === 0 ? empty : null}
        {entries.map((entry) => {
          if (entry.kind === "user")
            return (
              <div key={entry.id} className="flex flex-col items-end gap-1">
                <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-blue-500/20 px-4 py-2 text-sm leading-6 text-white">
                  <span className="sr-only">You: </span>
                  {entry.text}
                </p>
                {formatTime(entry.at) ? <span className="text-[11px] text-zinc-600">{formatTime(entry.at)}</span> : null}
              </div>
            );
          if (entry.kind === "assistant")
            return entry.text.trim() ? (
              <div key={entry.id} className="group flex flex-col items-start gap-1">
                <div className="max-w-[92%] rounded-lg border border-white/10 bg-white/[0.04] px-4 py-3 text-sm leading-6 text-zinc-100">
                  <span className="sr-only">Assistant: </span>
                  <Markdown text={entry.text} />
                </div>
                <div className="flex items-center gap-2">
                  {formatTime(entry.at) ? <span className="text-[11px] text-zinc-600">{formatTime(entry.at)}</span> : null}
                  <CopyButton text={entry.text} />
                </div>
              </div>
            ) : null;
          if (entry.kind === "tool")
            return (
              <div key={entry.id} className="text-xs text-zinc-500">
                <p className="flex items-center gap-2">
                  {entry.state === "running" ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : entry.state === "error" ? (
                    <TriangleAlert className="size-3.5 text-amber-300" aria-hidden="true" />
                  ) : (
                    <Wrench className="size-3.5" aria-hidden="true" />
                  )}
                  {entry.label}
                  {entry.state === "running" ? "…" : entry.state === "error" ? " didn't work" : ""}
                </p>
                {entry.state === "error" && entry.detail ? (
                  <details className="ml-5 mt-1">
                    <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Details</summary>
                    <p className="mt-1 whitespace-pre-wrap break-words text-zinc-400">{entry.detail}</p>
                  </details>
                ) : null}
              </div>
            );
          if (entry.kind === "card")
            return (
              <ApprovalCard
                key={entry.id}
                card={entry.card}
                onApply={(kind, previewId) => chat.applyPreview(kind, previewId)}
                onResolved={chat.resolveCard}
              />
            );
          return (
            <p
              key={entry.id}
              role={entry.tone === "error" ? "alert" : undefined}
              className={`text-sm ${entry.tone === "error" ? "text-red-200" : "text-zinc-400"}`}
            >
              {entry.text}
            </p>
          );
        })}
      </div>
      {!pinned ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className={`absolute bottom-3 left-1/2 inline-flex min-h-10 -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-[#111827] px-4 text-xs font-semibold text-white shadow-lg shadow-black/40 hover:bg-[#182235] ${focusRing}`}
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          Jump to latest
        </button>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

function isCoarsePointer() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

/** Auto-growing message box. Enter sends with a keyboard; on touch screens the button sends. */
export function Composer({ chat, placeholder }: { chat: AssistantChatState; placeholder?: string }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const { draft, setDraft, busy, availability, provider } = chat;
  const ready = availability.state === "ready";
  const [touch, setTouch] = useState(false);

  useEffect(() => setTouch(isCoarsePointer()), []);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = Math.min(element.scrollHeight, 200) + "px";
  }, [draft]);
  useEffect(() => {
    if (!busy && ready && !touch) ref.current?.focus();
  }, [busy, ready, touch]);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (touch) return;
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      chat.submit();
    }
  }

  const remaining = MAX_MESSAGE_LENGTH - draft.length;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        chat.submit();
      }}
      className="border-t border-white/10 bg-[#0b0f14] pt-3"
    >
      <label htmlFor={id} className="sr-only">
        Message the assistant
      </label>
      <div className="flex items-end gap-2">
        <textarea
          id={id}
          ref={ref}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          maxLength={MAX_MESSAGE_LENGTH}
          disabled={!ready}
          placeholder={placeholder ?? "Ask about your workouts, plan, nutrition or weight"}
          aria-describedby={id + "-hint"}
          className={`max-h-[200px] min-h-11 w-full resize-none rounded-md border border-white/10 bg-black/20 px-3 py-2.5 text-base leading-6 text-white placeholder:text-zinc-600 disabled:opacity-60 sm:text-sm ${focusRing}`}
        />
        {busy ? (
          <button type="button" onClick={chat.stop} className={`${secondaryButton} shrink-0`} aria-label="Stop the response">
            <Square className="size-4" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim() || !ready}
            aria-label="Send message"
            className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md bg-blue-500 px-4 text-white hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
          >
            <Send className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <p id={id + "-hint"} className="mt-2 flex flex-wrap justify-between gap-2 pb-1 text-xs text-zinc-500">
        <span>
          {touch ? "Tap send to ask." : "Enter sends, Shift+Enter adds a line."}{" "}
          {provider?.hosted
            ? SELF_HOSTED
              ? "Messages go through this server to Anthropic's Claude."
              : "Messages go through Saker to Anthropic's Claude with your Saker Pro subscription."
            : `Messages go to ${provider?.label ?? "your provider"} with your key.`}
        </span>
        {remaining < 500 ? <span className={remaining < 100 ? "text-amber-300" : ""}>{remaining} characters left</span> : null}
      </p>
    </form>
  );
}

/** Shown when no model key is set up yet. */
export function AssistantSetupEmpty({ compact = false }: { compact?: boolean }) {
  return (
    <section aria-labelledby="assistant-setup-title" className={`rounded-lg border border-white/10 bg-white/[0.04] ${compact ? "p-4" : "p-6"}`}>
      <KeyRound className="size-6 text-blue-200" aria-hidden="true" />
      <h2 id="assistant-setup-title" className="mt-3 text-lg font-semibold text-white">
        Add your own model key
      </h2>
      <p className="mt-2 text-sm leading-6 text-zinc-300">
        Paste an OpenAI, Anthropic or Google Gemini API key in Settings. It stays in this browser and goes only to that provider.
      </p>
      {sakerProEnabled() ? (
        <p className="mt-2 text-sm leading-6 text-zinc-300">
          {SELF_HOSTED
            ? "This server has a built-in AI. Choose it in Settings instead. No key needed."
            : "Have Saker Pro? Choose Saker Pro (built-in) in Settings instead. No key needed."}
        </p>
      ) : null}
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <Link
          href="/settings#ai-assistant"
          className={`inline-flex min-h-11 items-center justify-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white hover:bg-blue-400 ${focusRing}`}
        >
          Set up in Settings
        </Link>
        <Link href="/settings#ai-connections" className={secondaryButton}>
          Prefer ChatGPT or Claude? Connect it
        </Link>
      </div>
    </section>
  );
}

/**
 * Shown when the built-in AI answers 402 pro_required. Saker Pro is sold on
 * saker.fit/pro and in the Saker app (store billing); either one turns it on
 * for the same account.
 */
export function SakerProRequired() {
  const links = appDownloadLinks();
  if (SELF_HOSTED) {
    return (
      <section aria-labelledby="saker-pro-required-title" className="rounded-lg border border-blue-300/20 bg-blue-500/10 p-4 text-sm text-blue-50">
        <p id="saker-pro-required-title" className="flex items-center gap-2 font-semibold text-white">
          <Sparkles className="size-4 text-blue-200" aria-hidden="true" />
          The built-in AI isn&apos;t available to this account
        </p>
        <p className="mt-1 leading-6 text-blue-50/90">
          Ask the person who runs this server, or use your own API key in Settings.
        </p>
      </section>
    );
  }
  return (
    <section aria-labelledby="saker-pro-required-title" className="rounded-lg border border-blue-300/20 bg-blue-500/10 p-4 text-sm text-blue-50">
      <p id="saker-pro-required-title" className="flex items-center gap-2 font-semibold text-white">
        <Sparkles className="size-4 text-blue-200" aria-hidden="true" />
        The built-in AI needs Saker Pro
      </p>
      <p className="mt-1 leading-6 text-blue-50/90">
        Get Saker Pro on saker.fit or in the Saker app, signed in to the same account. Your own API key and Connect AI work
        without Saker Pro.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href="/pro" className={secondaryButton}>
          Get Saker Pro
        </Link>
        {links.appStoreUrl ? (
          <a href={links.appStoreUrl} rel="noopener noreferrer" target="_blank" className={secondaryButton}>
            App Store
          </a>
        ) : null}
        {links.playStoreUrl ? (
          <a href={links.playStoreUrl} rel="noopener noreferrer" target="_blank" className={secondaryButton}>
            Google Play
          </a>
        ) : null}
        {!links.appStoreUrl && !links.playStoreUrl ? (
          <Link href={GET_APP_PATH} className={secondaryButton}>
            Get the Saker app
          </Link>
        ) : null}
        <Link href="/settings#ai-assistant" className={secondaryButton}>
          Use your own key
        </Link>
      </div>
    </section>
  );
}

/** "42% of this month's built-in AI used", from the server's figure. */
export function allowanceLabel(percentUsed: number) {
  return percentUsed + "% of this month's built-in AI used";
}

/** Loading, disabled and error states for the Saker tool connection. */
export function AvailabilityNotice({ chat }: { chat: AssistantChatState }) {
  const { availability } = chat;
  if (chat.proRequired) return <SakerProRequired />;
  if (availability.state === "loading")
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-zinc-400">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {availability.waking ? "Saker is waking up. The first request after a quiet spell can take up to a minute…" : "Connecting to Saker…"}
      </p>
    );
  if (availability.state === "disabled")
    return (
      <p role="status" className="text-sm text-zinc-300">
        The assistant isn&apos;t available on this Saker server yet.
      </p>
    );
  if (availability.state === "error")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-200">
        <span>{availability.message}</span>
        <button type="button" onClick={() => void chat.loadTools()} className={secondaryButton}>
          Retry
        </button>
      </div>
    );
  return null;
}

/** Starter prompts; tapping one sends it. */
export function StarterPrompts({ chat, prompts, intro }: { chat: AssistantChatState; prompts: readonly string[]; intro: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-5">
      <Bot className="size-6 text-blue-200" aria-hidden="true" />
      <p className="mt-3 text-sm leading-6 text-zinc-300">{intro}</p>
      <ul className="mt-3 flex flex-col gap-2">
        {prompts.map((prompt) => (
          <li key={prompt}>
            <button
              type="button"
              disabled={chat.availability.state !== "ready" || chat.busy}
              onClick={() => chat.submit(prompt)}
              className={`min-h-11 w-full rounded-md border border-white/10 bg-black/20 px-3 py-2 text-left text-sm text-zinc-200 hover:bg-white/5 disabled:opacity-50 ${focusRing}`}
            >
              {prompt}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
