"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Bot, Eye, EyeOff, KeyRound, Link2, Sparkles, Trash2 } from "lucide-react";
import { SELF_HOSTED } from "@/lib/self-hosted.mjs";

import {
  clearAssistantSettings,
  loadAssistantSettings,
  saveAssistantSettings,
  validKey,
  validModel,
} from "@/lib/assistant/key-store";
import {
  adapterFor,
  availableProviders,
  ProviderError,
  providerInfo,
  sakerProAdapter,
  type ProviderId,
} from "@/lib/assistant/providers";

const SAKER_MODEL_LABELS: Record<string, string> = {
  "claude-haiku-5-5": "Claude Haiku 5.5 (everyday)",
  "claude-sonnet-5-5": "Claude Sonnet 5.5 (deeper answers, uses more of the allowance)",
};

const focusRing =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0f14]";
const inputClass = `min-h-10 w-full rounded-md border border-white/10 bg-black/20 px-3 text-sm text-white placeholder:text-zinc-600 ${focusRing}`;
const secondaryButton = `inline-flex min-h-10 items-center justify-center gap-2 rounded-md border border-white/10 bg-white/[0.04] px-4 text-sm font-semibold text-zinc-100 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60 ${focusRing}`;

type Status = { tone: "ok" | "error" | "info"; text: string } | null;

export default function AiAssistantSettings() {
  const [provider, setProvider] = useState<ProviderId>("openai");
  const [model, setModel] = useState(providerInfo("openai").defaultModel);
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const testAbort = useRef<AbortController | null>(null);
  const ids = useId();

  useEffect(() => {
    const stored = loadAssistantSettings();
    if (stored) {
      setProvider(stored.provider);
      setModel(stored.model);
      setKey(stored.key);
      setRemember(stored.remember);
      setSaved(true);
    }
    return () => testAbort.current?.abort();
  }, []);

  const hosted = provider === "saker";

  function chooseProvider(next: ProviderId) {
    setProvider(next);
    // Keep a custom model name; swap a stock default for the new provider's.
    // Saker Pro accepts only its own two models.
    if (
      !model.trim() ||
      availableProviders().some((entry) => entry.models.includes(model)) ||
      (next === "saker" && !providerInfo("saker").models.includes(model))
    )
      setModel(providerInfo(next).defaultModel);
    setStatus(null);
  }

  function formError() {
    if (hosted) return providerInfo("saker").models.includes(model) ? null : "Choose a Saker Pro model.";
    if (!validKey(key)) return "Paste a valid API key.";
    if (!validModel(model)) return "Choose a model name.";
    return null;
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const error = formError();
    if (error) {
      setStatus({ tone: "error", text: error });
      return;
    }
    saveAssistantSettings({ provider, model, key: hosted ? "" : key, remember });
    if (hosted) setKey("");
    else setKey(key.trim());
    setModel(model.trim());
    setSaved(true);
    setStatus({
      tone: "ok",
      text: hosted
        ? "The assistant now uses Saker Pro's built-in AI."
        : remember
          ? "Saved in this browser on this device."
          : "Saved for this browser tab only. It's cleared when the tab closes.",
    });
  }

  async function test() {
    const error = formError();
    if (error) {
      setStatus({ tone: "error", text: error });
      return;
    }
    testAbort.current?.abort();
    const controller = new AbortController();
    testAbort.current = controller;
    setTesting(true);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    try {
      if (hosted) {
        setStatus({ tone: "info", text: "Checking your Saker Pro allowance…" });
        const allowance = await sakerProAdapter.allowance(signal);
        setStatus({ tone: "ok", text: "Signed in. " + allowance.percentUsed + "% of this month's built-in AI used." });
        return;
      }
      setStatus({ tone: "info", text: "Checking the key with " + providerInfo(provider).label + "…" });
      await adapterFor(provider).test(key.trim(), model.trim(), signal);
      setStatus({ tone: "ok", text: "The key works with " + model.trim() + "." });
    } catch (caught) {
      if (controller.signal.aborted) return;
      setStatus({
        tone: "error",
        text:
          caught instanceof ProviderError && caught.status === 404
            ? "The key works, but " + providerInfo(provider).label + " doesn't offer the model " + model.trim() + " to it."
            : caught instanceof ProviderError
              ? caught.message
              : "Couldn't check the key. Try again.",
      });
    } finally {
      if (testAbort.current === controller) setTesting(false);
    }
  }

  function remove() {
    testAbort.current?.abort();
    clearAssistantSettings();
    setKey("");
    setSaved(false);
    setShowKey(false);
    setRemember(false);
    setModel(providerInfo(provider).defaultModel);
    setStatus({ tone: "ok", text: hosted ? "Turned off the built-in AI in this browser." : "Removed the key from this browser." });
  }

  const info = providerInfo(provider);
  const providers = availableProviders();
  return (
    <form onSubmit={save} className="space-y-5" aria-describedby={ids + "-privacy"}>
      {hosted ? (
        <p id={ids + "-privacy"} className="flex gap-3 rounded-md border border-blue-300/20 bg-blue-500/10 p-3 text-sm leading-6 text-blue-50">
          <Sparkles className="mt-1 size-4 shrink-0" aria-hidden="true" />
          {SELF_HOSTED ? (
            <span>
              This server&apos;s built-in AI needs no key. The server sends your messages, and any Saker data the assistant reads for
              you, to Anthropic&apos;s Claude with its operator&apos;s own API key.
            </span>
          ) : (
          <span>
            Saker Pro&apos;s built-in AI needs no key. Saker sends your messages, and any Saker data the assistant reads for you, to
            Anthropic&apos;s Claude, and keeps only token counts for your monthly allowance, never your messages or replies. Get Saker Pro
            at <Link href="/pro" className="underline">saker.fit/pro</Link> or in the Saker app.
          </span>
          )}
        </p>
      ) : (
        <p id={ids + "-privacy"} className="flex gap-3 rounded-md border border-blue-300/20 bg-blue-500/10 p-3 text-sm leading-6 text-blue-50">
          <KeyRound className="mt-1 size-4 shrink-0" aria-hidden="true" />
          <span>
            Your key stays in this browser. Saker never receives, logs or stores it: the assistant sends it only to the provider you
            choose, straight from this device. Your Saker data reaches that provider only when the assistant reads it for you.
          </span>
        </p>
      )}

      <fieldset>
        <legend className="mb-2 block text-xs uppercase text-zinc-500">Provider</legend>
        <div className={`grid gap-2 ${providers.length > 3 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3"}`}>
          {providers.map((entry) => (
            <label
              key={entry.id}
              className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-300 ${
                provider === entry.id ? "border-blue-300/60 bg-blue-500/15 text-white" : "border-white/10 bg-black/20 text-zinc-300"
              }`}
            >
              <input
                type="radio"
                name="assistant-provider"
                value={entry.id}
                checked={provider === entry.id}
                onChange={() => chooseProvider(entry.id)}
                className="size-4 accent-blue-400"
              />
              {entry.label}
            </label>
          ))}
        </div>
      </fieldset>

      {hosted ? (
        <label className="block min-w-0 lg:max-w-md">
          <span className="mb-2 block text-xs uppercase text-zinc-500">Model</span>
          <select
            name="assistant-model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            className={inputClass}
          >
            {info.models.map((name) => (
              <option key={name} value={name}>
                {SAKER_MODEL_LABELS[name] ?? name}
              </option>
            ))}
          </select>
        </label>
      ) : (
      <div className="grid gap-4 lg:grid-cols-2">
        <label className="block min-w-0">
          <span className="mb-2 block text-xs uppercase text-zinc-500">{info.label} API key</span>
          <span className="flex gap-2">
            <input
              name="assistant-key"
              type={showKey ? "text" : "password"}
              value={key}
              onChange={(event) => {
                setKey(event.target.value);
                setSaved(false);
              }}
              placeholder={info.keyHint}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => setShowKey((value) => !value)}
              aria-label={showKey ? "Hide API key" : "Show API key"}
              aria-pressed={showKey}
              className={`${secondaryButton} px-3`}
            >
              {showKey ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
            </button>
          </span>
        </label>
        <div className="min-w-0">
          <label htmlFor={ids + "-model"} className="mb-2 block text-xs uppercase text-zinc-500">
            Model
          </label>
          <input
            id={ids + "-model"}
            name="assistant-model"
            aria-describedby={ids + "-model-default"}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            list={ids + "-models"}
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
          />
          <datalist id={ids + "-models"}>
            {info.models.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <p id={ids + "-model-default"} className="mt-1 text-xs text-zinc-500">
            Default: {info.defaultModel}
          </p>
        </div>
      </div>
      )}

      <label className="flex items-start gap-3 text-sm text-zinc-200">
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
          className="mt-1 size-4 accent-blue-400"
        />
        <span>
          Remember on this device
          <span className="block text-xs text-zinc-500">
            {hosted
              ? "Off keeps this choice and your saved chats for this browser tab only. On keeps them in this browser."
              : "Off (recommended) keeps the key for this browser tab only. On keeps it in this browser until you remove it, where browser extensions and anyone using this browser can read it."}
          </span>
        </span>
      </label>

      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          className={`inline-flex min-h-10 items-center justify-center rounded-md bg-blue-500 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-400 ${focusRing}`}
        >
          {hosted ? "Use Saker Pro" : "Save key"}
        </button>
        <button type="button" onClick={() => void test()} disabled={testing} className={secondaryButton}>
          {testing ? "Testing…" : hosted ? "Check allowance" : "Test key"}
        </button>
        <button type="button" onClick={remove} disabled={!saved && !key} className={secondaryButton}>
          <Trash2 className="size-4" aria-hidden="true" />
          {hosted ? "Turn off" : "Remove key"}
        </button>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`min-h-5 text-sm ${status?.tone === "error" ? "text-red-200" : status?.tone === "ok" ? "text-emerald-200" : "text-zinc-400"}`}
      >
        {status?.text ?? ""}
      </p>

      <div className="flex flex-col gap-3 border-t border-white/10 pt-4 text-sm sm:flex-row sm:items-center sm:justify-between">
        <Link href="/assistant" className={`inline-flex items-center gap-2 font-semibold text-blue-200 hover:text-blue-100 ${focusRing}`}>
          <Bot className="size-4" aria-hidden="true" />
          Open the assistant
        </Link>
        <a href="#ai-connections" className={`inline-flex items-center gap-2 text-zinc-300 hover:text-white ${focusRing}`}>
          <Link2 className="size-4" aria-hidden="true" />
          Prefer ChatGPT or Claude? Connect them below
        </a>
      </div>
    </form>
  );
}
