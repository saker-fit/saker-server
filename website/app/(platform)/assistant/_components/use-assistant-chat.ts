"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ApprovalOutcome } from "@/app/(platform)/assistant/_components/approval-card";
import {
  allowedChatTools,
  chatTool,
  changesetConsentError,
  describeChangeCommands,
  sharedToolResult,
  type ConsentDomain,
} from "@/lib/assistant/catalog";
import {
  loadAssistantConsent,
  loadAssistantSettings,
  saveAssistantConsent,
  SETTINGS_CHANGED_EVENT,
  type AssistantConsent,
  type AssistantSettings,
} from "@/lib/assistant/key-store";
import { runAssistantTurn, sentAt, MAX_TOOL_STEPS, type ToolExecutor } from "@/lib/assistant/loop";
import {
  adapterFor,
  ProviderError,
  providerInfo,
  sakerProAdapter,
  type ChatMessage,
  type SakerAllowance,
} from "@/lib/assistant/providers";
import {
  listThreads,
  loadThread,
  setThreadPersistence,
  newThreadId,
  saveThread,
  threadTitle,
  deleteThread as removeThread,
  clearThreads,
  type ThreadEntry,
  type ThreadSummary,
} from "@/lib/assistant/thread-store";
import {
  applyApprovedPreview,
  AssistantRouteError,
  callAssistantTool,
  fetchAvailableTools,
} from "@/lib/assistant/tools-client";
import type { ApplyReceipt, ApprovalCard } from "@/lib/assistant/types";

export const MAX_MESSAGE_LENGTH = 4000;

export type Entry = ThreadEntry;
type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "id"> : never) : never;

export type Availability =
  | { state: "loading"; waking: number }
  | { state: "ready"; tools: Set<string> }
  | { state: "disabled" }
  | { state: "error"; message: string };

function toolLabel(name: Parameters<typeof chatTool>[0]) {
  const tool = chatTool(name);
  return tool.kind === "preview" ? "Preparing a preview for your approval" : "Reading " + tool.title.toLowerCase();
}

export interface AssistantChatOptions {
  /** Signed-in account id; saved conversations are kept per account. Omit to not save. */
  owner?: string | null;
  /** Replaces the default system prompt, read at send time (e.g. Builder context). */
  system?: () => string;
  /** Called after Saker applies a change the athlete approved. */
  onApplied?: (card: ApprovalCard, receipt: ApplyReceipt) => void;
}

/**
 * State and actions for one assistant conversation. Shared by the Assistant
 * page and the Builder drawer so both behave identically: the browser talks to
 * the athlete's provider with their key, Saker only runs read and preview
 * tools, and nothing is applied without the athlete's approval on a card.
 */
export function useAssistantChat({ owner = null, system, onApplied }: AssistantChatOptions = {}) {
  const [settings, setSettings] = useState<AssistantSettings | null | undefined>(undefined);
  const [consent, setConsent] = useState<AssistantConsent | null>(null);
  const [availability, setAvailability] = useState<Availability>({ state: "loading", waking: 0 });
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [waking, setWaking] = useState(0);
  const [consentOpen, setConsentOpen] = useState(false);
  const [threadId, setThreadId] = useState<string>(() => newThreadId());
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [threadDomains, setThreadDomains] = useState<ConsentDomain[]>([]);
  const [lastReplyAt, setLastReplyAt] = useState(0);
  // Saker Pro only: the server's allowance figure, and whether the account lacks Pro.
  const [allowance, setAllowance] = useState<SakerAllowance | null>(null);
  const [proRequired, setProRequired] = useState(false);
  const pendingSend = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const generation = useRef(0);
  const streamingId = useRef<number | null>(null);
  // The conversation as just opened from storage: re-saving it unchanged would
  // move it to the top of the list as if it had been used.
  const openedRef = useRef<{ entries: Entry[]; history: ChatMessage[] } | null>(null);
  const systemRef = useRef(system);
  systemRef.current = system;
  const onAppliedRef = useRef(onApplied);
  onAppliedRef.current = onApplied;

  const refreshSettings = useCallback(() => {
    const stored = loadAssistantSettings();
    setSettings(stored);
    setConsent(stored ? loadAssistantConsent(stored.provider) : null);
  }, []);

  const loadTools = useCallback(async () => {
    setAvailability({ state: "loading", waking: 0 });
    try {
      const result = await fetchAvailableTools({
        onWaking: (attempt) => setAvailability({ state: "loading", waking: attempt }),
      });
      setAvailability(result.enabled ? { state: "ready", tools: new Set(result.tools) } : { state: "disabled" });
    } catch (error) {
      setAvailability({
        state: "error",
        message: error instanceof AssistantRouteError ? error.message : "Saker is temporarily unavailable. Try again shortly.",
      });
    }
  }, []);

  useEffect(() => {
    refreshSettings();
    void loadTools();
    const onChange = () => refreshSettings();
    window.addEventListener(SETTINGS_CHANGED_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      window.removeEventListener(SETTINGS_CHANGED_EVENT, onChange);
      window.removeEventListener("storage", onChange);
      abortRef.current?.abort();
    };
  }, [refreshSettings, loadTools]);

  const hosted = settings?.provider === "saker";
  useEffect(() => {
    if (!hosted) return;
    const controller = new AbortController();
    // Best effort: the header shows the percent used; a failure here hides it.
    sakerProAdapter
      .allowance(controller.signal)
      .then((state) => {
        if (!controller.signal.aborted) setAllowance(state);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [hosted]);

  useEffect(() => {
    if (settings === undefined) return;
    setThreadPersistence(settings?.remember ?? false, owner);
    if (owner) setThreads(listThreads(owner));
  }, [owner, settings]);

  // Save the conversation between turns (never mid-stream).
  useEffect(() => {
    if (!owner || busy || !entries.some((entry) => entry.kind === "user")) return;
    if (openedRef.current?.entries === entries && openedRef.current.history === history) return;
    saveThread(owner, {
      id: threadId,
      title: threadTitle(entries),
      updatedAt: new Date().toISOString(),
      entries,
      history,
      domains: threadDomains,
    });
    setThreads(listThreads(owner));
  }, [owner, busy, entries, history, threadId, threadDomains]);

  const push = useCallback((entry: NewEntry) => {
    const id = nextId.current++;
    setEntries((current) => [...current, { ...entry, id } as Entry]);
    return id;
  }, []);
  const update = useCallback((id: number, change: (entry: Entry) => Entry) => {
    setEntries((current) => current.map((entry) => (entry.id === id ? change(entry) : entry)));
  }, []);

  async function send(text: string, activeConsent: AssistantConsent, prior: readonly ChatMessage[] = history) {
    if (!settings || availability.state !== "ready" || busy) return;
    const message = text.trim().slice(0, MAX_MESSAGE_LENGTH);
    if (!message) return;
    const enabled = new Set<ConsentDomain>(activeConsent.domains);
    const tools = allowedChatTools(availability.tools, enabled);
    const controller = new AbortController();
    abortRef.current = controller;
    const turnGeneration = generation.current;
    const now = new Date();
    // The model reads the time from each message; the athlete sees only theirs.
    const userMessage: ChatMessage = { role: "user", text: sentAt(now) + "\n" + message };
    const baseHistory = [...prior, userMessage];
    setHistory(baseHistory);
    setThreadDomains([...activeConsent.domains]);
    setDraft("");
    setBusy(true);
    setProRequired(false);
    push({ kind: "user", text: message, at: now.toISOString() });
    streamingId.current = null;

    const execute: ToolExecutor = async (name, input, signal) => {
      if (name === "describe_change_commands") return describeChangeCommands(input, enabled);
      if (name === "propose_changes") {
        const refusal = changesetConsentError(input, enabled);
        if (refusal) return { isError: true, content: refusal };
      }
      try {
        const run = await callAssistantTool(name, input, {
          ...(signal ? { signal } : {}),
          onWaking: (attempt) => setWaking(attempt),
        });
        if (run.card) push({ kind: "card", card: run.card });
        return { isError: false, content: JSON.stringify(sharedToolResult(name, run.result, enabled)) };
      } catch (error) {
        if (signal?.aborted) throw error;
        const routeError = error instanceof AssistantRouteError ? error : null;
        if (routeError?.code === "unauthorized")
          push({ kind: "notice", tone: "error", text: "Your Saker session expired. Sign in again to keep using your data." });
        return { isError: true, content: routeError?.message ?? "Saker is temporarily unavailable." };
      } finally {
        setWaking(0);
      }
    };

    const toolEntries = new Map<string, number>();
    try {
      const result = await runAssistantTurn({
        adapter: adapterFor(settings.provider),
        key: settings.key,
        model: settings.model,
        history: baseHistory,
        tools,
        execute,
        signal: controller.signal,
        ...(systemRef.current ? { system: systemRef.current() } : {}),
        onStep: (turn) => {
          if (turn.allowance) setAllowance(turn.allowance);
          if (turn.notice) {
            streamingId.current = null;
            push({ kind: "notice", tone: "info", text: turn.notice });
          }
        },
        onText: (delta) => {
          if (streamingId.current === null)
            streamingId.current = push({ kind: "assistant", text: delta, at: new Date().toISOString() });
          else update(streamingId.current, (entry) => (entry.kind === "assistant" ? { ...entry, text: entry.text + delta } : entry));
        },
        onToolStart: (call) => {
          streamingId.current = null;
          const known = tools.some((tool) => tool.name === call.name);
          toolEntries.set(
            call.id,
            push({ kind: "tool", state: "running", label: known ? toolLabel(call.name as Parameters<typeof chatTool>[0]) : "Using a tool" }),
          );
        },
        onToolResult: (call, outcome) => {
          const id = toolEntries.get(call.id);
          if (id !== undefined)
            update(id, (entry) =>
              entry.kind === "tool"
                ? {
                    ...entry,
                    state: outcome.isError ? "error" : "done",
                    ...(outcome.isError ? { detail: outcome.content.slice(0, 300) } : {}),
                  }
                : entry,
            );
        },
      });
      // Approval notes recorded mid-turn go after this turn's call/result pairs.
      setHistory((current) => [...baseHistory, ...result.messages, ...current.slice(baseHistory.length)]);
      if (result.stopped === "step_cap")
        push({ kind: "notice", tone: "info", text: "Stopped after " + MAX_TOOL_STEPS + " steps. Ask a follow-up to continue." });
      if (result.stopped === "length") push({ kind: "notice", tone: "info", text: "The reply was cut off by the model's length limit." });
    } catch (error) {
      // "New chat" aborts the turn; its notice would land in the fresh conversation.
      if (generation.current !== turnGeneration) return;
      if (error instanceof ProviderError && error.kind === "pro_required") setProRequired(true);
      const text = controller.signal.aborted
        ? "Stopped."
        : error instanceof ProviderError
          ? error.message
          : "Something went wrong talking to the model provider. Try again.";
      push({ kind: "notice", tone: controller.signal.aborted ? "info" : "error", text });
    } finally {
      streamingId.current = null;
      abortRef.current = null;
      setBusy(false);
      setWaking(0);
      setLastReplyAt(Date.now());
    }
  }

  /** Sends `text` (or the draft), asking for data-sharing consent first if needed. */
  function submit(text?: string) {
    const message = text ?? draft;
    if (!message.trim() || busy) return;
    if (!consent) {
      pendingSend.current = message;
      setConsentOpen(true);
      return;
    }
    void send(message, consent);
  }

  function acceptConsent(domains: ConsentDomain[]) {
    if (!settings) return;
    // Earlier turns may hold a withdrawn category's data and every request resends the
    // whole history, so sharing less forgets the conversation.
    const narrowed = !!consent && consent.domains.some((domain) => !domains.includes(domain)) && (history.length > 0 || busy);
    const saved = saveAssistantConsent(settings.provider, domains, settings.remember);
    setConsent(saved);
    setConsentOpen(false);
    if (narrowed) {
      generation.current += 1;
      abortRef.current?.abort();
      setHistory([]);
      push({ kind: "notice", tone: "info", text: "You shared less, so the assistant forgot this conversation. Nothing earlier will be sent again." });
    }
    const pending = pendingSend.current;
    pendingSend.current = null;
    if (pending) void send(pending, saved, narrowed ? [] : history);
  }

  function cancelConsent() {
    pendingSend.current = null;
    setConsentOpen(false);
  }

  function resolveCard(card: ApprovalCard, outcome: ApprovalOutcome) {
    // The next model turn learns what the athlete decided; the model never applies.
    const text =
      outcome.status === "applied"
        ? "[Approval card] I approved preview " + card.preview_id + " and Saker applied it" + (outcome.receipt.duplicate ? " (it was already applied)." : ".")
        : outcome.status === "declined"
          ? "[Approval card] I declined preview " + card.preview_id + ". Nothing was changed."
          : "[Approval card] Applying preview " + card.preview_id + " failed: " + outcome.message;
    setHistory((current) => [...current, { role: "user", text }]);
    if (outcome.status === "applied") onAppliedRef.current?.(card, outcome.receipt);
  }

  function stop() {
    abortRef.current?.abort();
  }

  function newChat() {
    generation.current += 1;
    abortRef.current?.abort();
    setEntries([]);
    setHistory([]);
    setThreadDomains([]);
    setDraft("");
    setThreadId(newThreadId());
  }

  function openThread(id: string) {
    if (!owner || busy) return;
    const thread = loadThread(owner, id);
    if (!thread) return;
    generation.current += 1;
    const shared = new Set(consent?.domains ?? []);
    // Resuming resends the history: only when every category it used is still shared.
    const canResume = thread.domains.every((domain) => shared.has(domain));
    nextId.current = Math.max(0, ...thread.entries.map((entry) => entry.id)) + 1;
    const openedHistory = canResume ? thread.history : [];
    const openedEntries: Entry[] = canResume
      ? thread.entries
      : [
          ...thread.entries,
          {
            id: nextId.current++,
            kind: "notice",
            tone: "info",
            text: "You now share less than when this chat started, so the assistant won't see its earlier messages.",
          },
        ];
    openedRef.current = { entries: openedEntries, history: openedHistory };
    setThreadId(thread.id);
    setThreadDomains(canResume ? thread.domains : []);
    setHistory(openedHistory);
    setEntries(openedEntries);
    setDraft("");
  }

  function deleteThread(id: string) {
    if (!owner) return;
    removeThread(owner, id);
    setThreads(listThreads(owner));
    if (id === threadId) newChat();
  }

  function deleteAllThreads() {
    if (!owner) return;
    clearThreads(owner);
    setThreads([]);
    newChat();
  }

  return {
    settings,
    provider: settings ? providerInfo(settings.provider) : null,
    // Only meaningful while Saker Pro is the chosen provider.
    allowance: hosted ? allowance : null,
    proRequired: hosted && proRequired,
    consent,
    availability,
    entries,
    draft,
    setDraft,
    busy,
    waking,
    consentOpen,
    setConsentOpen,
    lastReplyAt,
    threadId,
    threads,
    loadTools,
    submit,
    stop,
    newChat,
    acceptConsent,
    cancelConsent,
    resolveCard,
    applyPreview: (kind: ApprovalCard["kind"], previewId: string) => applyApprovedPreview(kind, previewId),
    openThread,
    deleteThread,
    deleteAllThreads,
  };
}

export type AssistantChatState = ReturnType<typeof useAssistantChat>;
