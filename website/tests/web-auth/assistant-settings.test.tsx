import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AiAssistantSettings from "@/app/(platform)/settings/_components/ai-assistant-settings";
import {
  CONSENT_STORAGE_KEY,
  SETTINGS_CHANGED_EVENT,
  SETTINGS_STORAGE_KEY,
  clearAssistantSettings,
  loadAssistantConsent,
  loadAssistantSettings,
  saveAssistantConsent,
  saveAssistantSettings,
} from "@/lib/assistant/key-store";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

const KEY = "sk-test-key-1234567890";

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("assistant key storage", () => {
  it("keeps the key in sessionStorage unless remembered on this device", () => {
    saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: KEY, remember: false });
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({ provider: "openai", model: "gpt-6-luna", key: KEY });
    expect(loadAssistantSettings()).toEqual({ provider: "openai", model: "gpt-6-luna", key: KEY, remember: false });

    saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: KEY, remember: true });
    expect(sessionStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).not.toBeNull();
    expect(loadAssistantSettings()?.remember).toBe(true);
  });

  it("removes the key and consent everywhere and announces the change", () => {
    const listener = vi.fn();
    window.addEventListener(SETTINGS_CHANGED_EVENT, listener);
    saveAssistantSettings({ provider: "anthropic", model: "claude-sonnet-5-5", key: KEY, remember: true });
    saveAssistantConsent("anthropic", ["training"], true);
    clearAssistantSettings();
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBeNull();
    expect(loadAssistantSettings()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    window.removeEventListener(SETTINGS_CHANGED_EVENT, listener);
  });

  it("asks for consent again after switching providers", () => {
    saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: KEY, remember: false });
    saveAssistantConsent("openai", ["training", "nutrition"], false);
    expect(loadAssistantConsent("openai")?.domains).toEqual(["training", "nutrition"]);
    expect(loadAssistantConsent("gemini")).toBeNull();
    saveAssistantSettings({ provider: "gemini", model: "gemini-3.8-flash", key: "AIzaTestKey1234", remember: false });
    expect(loadAssistantConsent("openai")).toBeNull();
  });

  it("moves a saved model that OpenAI shut down to the default, and leaves others alone", () => {
    const saved = (provider: string, model: string) => {
      sessionStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ provider, model, key: KEY }));
      return loadAssistantSettings()?.model;
    };
    for (const model of ["gpt-5-mini", "gpt-5", "gpt-5-2025-08-07", "gpt-4.1"]) expect(saved("openai", model)).toBe("gpt-6-luna");
    expect(saved("openai", "gpt-5.1")).toBe("gpt-5.1");
    expect(saved("gemini", "gemini-2.5-flash")).toBe("gemini-2.5-flash");
  });

  it("ignores corrupt or invalid stored values", () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, "{not json");
    sessionStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ provider: "other", key: KEY }));
    expect(loadAssistantSettings()).toBeNull();
    expect(() => saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: "short", remember: false })).toThrow();
    expect(() => saveAssistantSettings({ provider: "openai", model: "a b", key: KEY, remember: false })).toThrow();
  });
});

describe("AI assistant settings section", () => {
  it("saves the chosen provider, key and model for this tab by default", async () => {
    render(<AiAssistantSettings />);
    expect(screen.getByText(/Saker never receives, logs or stores it/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Anthropic" }));
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("claude-sonnet-5-5");
    const key = screen.getByLabelText("Anthropic API key");
    expect(key).toHaveAttribute("type", "password");
    expect(key).toHaveAttribute("autocomplete", "off");
    fireEvent.change(key, { target: { value: "sk-ant-test-1234567890" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(await screen.findByRole("status")).toHaveTextContent("this browser tab only");
    expect(loadAssistantSettings()).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      key: "sk-ant-test-1234567890",
      remember: false,
    });
    expect(screen.getByRole("link", { name: /Prefer ChatGPT or Claude\? Connect them below/ })).toHaveAttribute("href", "#ai-connections");
  });

  it("remembers on this device when asked", () => {
    render(<AiAssistantSettings />);
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: KEY } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Remember on this device/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toContain(KEY);
  });

  it("tests the key with the provider directly and reports the result", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AiAssistantSettings />);
    fireEvent.change(screen.getByLabelText("OpenAI API key"), { target: { value: KEY } });
    fireEvent.click(screen.getByRole("button", { name: "Test key" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("The key works with gpt-6-luna."));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/models/gpt-6-luna");
    expect(init?.credentials).toBe("omit");
    // Nothing went to Saker.
    expect(fetchMock.mock.calls.some(([target]) => String(target).startsWith("/"))).toBe(false);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }));
    fireEvent.click(screen.getByRole("button", { name: "Test key" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("rejected this API key"));
  });

  it("loads a saved key and removes it", async () => {
    saveAssistantSettings({ provider: "gemini", model: "gemini-3.5-flash-lite", key: "AIzaTestKey1234", remember: true });
    render(<AiAssistantSettings />);
    await waitFor(() => expect(screen.getByLabelText("Google Gemini API key")).toHaveValue("AIzaTestKey1234"));
    expect(screen.getByRole("checkbox", { name: /Remember on this device/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Show API key" }));
    expect(screen.getByLabelText("Google Gemini API key")).toHaveAttribute("type", "text");
    fireEvent.click(screen.getByRole("button", { name: /Remove key/ }));
    expect(loadAssistantSettings()).toBeNull();
    expect(screen.getByLabelText("Google Gemini API key")).toHaveValue("");
    expect(screen.getByRole("status")).toHaveTextContent("Removed the key from this browser.");
  });
});
