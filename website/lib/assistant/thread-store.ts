/**
 * Saved assistant conversations, kept only in this browser and scoped to the
 * signed-in Saker account. They hold data the athlete already chose to share
 * with their model provider, so they stay local, are capped, and can be
 * cleared from the Assistant page. Every access tolerates blocked storage.
 */
import type { ConsentDomain } from "./catalog";
import type { ChatMessage } from "./providers";
import type { ApprovalCard } from "./types";

export type ThreadEntry =
  | { id: number; kind: "user"; text: string; at?: string }
  | { id: number; kind: "assistant"; text: string; at?: string }
  | { id: number; kind: "tool"; label: string; state: "running" | "done" | "error"; detail?: string }
  | { id: number; kind: "card"; card: ApprovalCard }
  | { id: number; kind: "notice"; text: string; tone: "info" | "error" };

export interface AssistantThread {
  id: string;
  title: string;
  updatedAt: string;
  entries: ThreadEntry[];
  history: ChatMessage[];
  /** Data categories shared when this history was built. */
  domains: ConsentDomain[];
}

export interface ThreadSummary {
  id: string;
  title: string;
  updatedAt: string;
}

const PREFIX = "saker.assistant.threads.v1.";
const MAX_THREADS = 20;
const MAX_ENTRIES = 80;
const MAX_HISTORY = 40;

function storageKey(owner: string) {
  return PREFIX + owner;
}

// Chats follow the model key's choice: kept on this device only when the
// athlete chose "Remember on this device", otherwise for this tab only.
let persistAcrossSessions = false;
export function setThreadPersistence(remember: boolean, owner?: string | null) {
  persistAcrossSessions = remember;
  // Turning "remember" off (or removing the key) must not leave earlier
  // conversations behind on the device, out of reach of "Delete all".
  if (!remember && owner) {
    try {
      window.localStorage.removeItem(storageKey(owner));
    } catch {
      /* storage unavailable */
    }
  }
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return persistAcrossSessions ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

function readAll(owner: string): AssistantThread[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(storageKey(owner));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as AssistantThread[]).filter((thread) => thread && typeof thread.id === "string") : [];
  } catch {
    return [];
  }
}

function writeAll(owner: string, threads: AssistantThread[]) {
  const store = storage();
  if (!store) return;
  let remaining = threads.slice(0, MAX_THREADS);
  // Drop the oldest conversations until it fits the browser's quota.
  while (remaining.length) {
    try {
      store.setItem(storageKey(owner), JSON.stringify(remaining));
      return;
    } catch {
      remaining = remaining.slice(0, -1);
    }
  }
  try {
    store.removeItem(storageKey(owner));
  } catch {
    /* storage unavailable */
  }
}

export function threadTitle(entries: readonly ThreadEntry[]) {
  const first = entries.find((entry) => entry.kind === "user");
  const text = first && first.kind === "user" ? first.text.replace(/\s+/g, " ").trim() : "";
  return text ? (text.length > 60 ? text.slice(0, 57) + "…" : text) : "New chat";
}

export function listThreads(owner: string): ThreadSummary[] {
  return readAll(owner)
    .map(({ id, title, updatedAt }) => ({ id, title, updatedAt }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function loadThread(owner: string, id: string): AssistantThread | null {
  return readAll(owner).find((thread) => thread.id === id) ?? null;
}

export function saveThread(owner: string, thread: AssistantThread) {
  const trimmed: AssistantThread = {
    ...thread,
    // A running tool or half-streamed reply is never resumed.
    entries: thread.entries
      .slice(-MAX_ENTRIES)
      .map((entry) => (entry.kind === "tool" && entry.state === "running" ? { ...entry, state: "error" as const } : entry)),
    history: thread.history.slice(-MAX_HISTORY),
  };
  const others = readAll(owner).filter((existing) => existing.id !== thread.id);
  writeAll(owner, [trimmed, ...others].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
}

export function deleteThread(owner: string, id: string) {
  writeAll(owner, readAll(owner).filter((thread) => thread.id !== id));
}

export function clearThreads(owner: string) {
  // Both stores: chats may have been saved under either "remember" choice.
  for (const kind of ["localStorage", "sessionStorage"] as const) {
    try {
      window[kind].removeItem(storageKey(owner));
    } catch {
      /* storage unavailable */
    }
  }
}

export function newThreadId() {
  try {
    return crypto.randomUUID();
  } catch {
    return "t-" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  }
}
