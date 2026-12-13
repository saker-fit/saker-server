import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AssistantChat from "@/app/(platform)/assistant/_components/assistant-chat";
import AiAssistantSettings from "@/app/(platform)/settings/_components/ai-assistant-settings";
import { CHAT_TOOL_NAMES } from "@/lib/assistant/catalog";
import { loadAssistantSettings, saveAssistantConsent, saveAssistantSettings, SETTINGS_STORAGE_KEY } from "@/lib/assistant/key-store";
import {
  availableProviders,
  isProviderId,
  ProviderError,
  type ChatMessage,
  type CompletionRequest,
  type ToolDefinition,
} from "@/lib/assistant/providers";
import {
  createSakerProAdapter,
  SAKER_AI_ALLOWANCE_URL,
  SAKER_AI_MESSAGES_URL,
  SAKER_PRO_MESSAGES,
  sakerProError,
} from "@/lib/assistant/providers/saker";
import { sakerProEnabled } from "@/lib/assistant/saker-pro";

const TOKEN = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl";

const getSession = vi.fn(async () => ({ data: { session: { access_token: TOKEN } }, error: null }));
vi.mock("@/lib/supabase/browser", () => ({
  createSupabaseBrowserClient: () => ({ auth: { getSession } }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}
function message(content: unknown[], stopReason = "end_turn") {
  return { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: stopReason, usage: { input_tokens: 10, output_tokens: 5 } };
}
function refusal(status: number, code: string, retry?: number) {
  return json(status, {
    error: { code, failure_kind: "rate_limited", message: "server text", request_id: "r1", ...(retry ? { retry_after_seconds: retry } : {}) },
  });
}
const allowanceHeaders = { "saker-ai-allowance": "42", "saker-ai-allowance-tier": "full" };

const tools: ToolDefinition[] = [
  {
    name: "get_weight_history",
    description: "Read-only. Weight entries.",
    parameters: { type: "object", properties: { from: { type: "string" } }, required: ["from"], additionalProperties: false },
  },
];
const history: ChatMessage[] = [
  { role: "user", text: "How is my weight?" },
  { role: "assistant", text: "Let me check.", toolCalls: [{ id: "toolu_1", name: "get_weight_history", arguments: { from: "2026-11-01" } }] },
  { role: "tool", results: [{ callId: "toolu_1", name: "get_weight_history", content: '{"items":[]}', isError: false }] },
];
const request = (model = "claude-haiku-5-5"): CompletionRequest => ({ key: "", model, system: "SYSTEM", messages: history, tools });

function calls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map(([url, init]) => {
    const request = init as RequestInit;
    return {
      url: String(url),
      init: request,
      headers: request.headers as Record<string, string>,
      body: request.body ? (JSON.parse(String(request.body)) as Record<string, unknown>) : null,
    };
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  getSession.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SAKER_PRO_ENABLED", "true");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Saker Pro adapter", () => {
  it("calls the Saker API with the session as a bearer token and only the accepted fields", async () => {
    const fetchMock = vi.fn(async () =>
      json(
        200,
        message([
          { type: "text", text: "Checking." },
          { type: "tool_use", id: "toolu_2", name: "get_weight_history", input: { from: "2026-10-01" } },
        ], "tool_use"),
        allowanceHeaders,
      ),
    );
    const deltas: string[] = [];
    const adapter = createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch });
    const turn = await adapter.complete({ ...request(), onText: (delta) => deltas.push(delta) });

    const [sent] = calls(fetchMock);
    expect(sent!.url).toBe("https://api.saker.fit/v1/ai/messages");
    expect(sent!.url).toBe(SAKER_AI_MESSAGES_URL);
    expect(sent!.init.method).toBe("POST");
    expect(sent!.init.credentials).toBe("omit");
    expect(sent!.headers).toEqual({ authorization: "Bearer " + TOKEN, "content-type": "application/json" });
    expect(Object.keys(sent!.headers)).not.toContain("x-api-key");
    expect(Object.keys(sent!.headers)).not.toContain("anthropic-version");
    expect(Object.keys(sent!.body!).sort()).toEqual(["cache_control", "max_tokens", "messages", "model", "system", "tools"]);
    for (const refused of ["temperature", "stream", "metadata", "top_p", "stop_sequences", "thinking"]) expect(sent!.body).not.toHaveProperty(refused);
    expect(sent!.body!.model).toBe("claude-haiku-5-5");
    expect(sent!.body!.max_tokens).toBeLessThanOrEqual(16_384);
    expect(sent!.body!.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "How is my weight?" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "toolu_1", name: "get_weight_history", input: { from: "2026-11-01" } },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"items":[]}' }] },
    ]);

    expect(turn).toEqual({
      text: "Checking.",
      toolCalls: [{ id: "toolu_2", name: "get_weight_history", arguments: { from: "2026-10-01" } }],
      stop: "tool_calls",
      allowance: { percentUsed: 42, tier: "full" },
    });
    expect(deltas).toEqual(["Checking."]);
  });

  it("reads the token from the site's Supabase session by default", async () => {
    const fetchMock = vi.fn(async () => json(200, message([{ type: "text", text: "Hi" }])));
    vi.stubGlobal("fetch", fetchMock);
    await createSakerProAdapter().complete(request());
    expect(getSession).toHaveBeenCalled();
    expect(calls(fetchMock)[0]!.headers.authorization).toBe("Bearer " + TOKEN);
  });

  it("asks the athlete to sign in, without calling Saker, when there is no session", async () => {
    const fetchMock = vi.fn();
    const error = await createSakerProAdapter({ accessToken: async () => null, fetch: fetchMock as typeof fetch })
      .complete(request())
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("auth");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [402, "pro_required", "pro_required", SAKER_PRO_MESSAGES.proRequired],
    [429, "allowance_exhausted", "rate_limit", SAKER_PRO_MESSAGES.allowanceExhausted],
    [429, "rate_limited", "rate_limit", SAKER_PRO_MESSAGES.tooFast],
    [503, "service_budget_reached", "unavailable", SAKER_PRO_MESSAGES.paused],
    [400, "prompt_too_large", "invalid", SAKER_PRO_MESSAGES.tooLong],
    [400, "model_not_allowed", "invalid", SAKER_PRO_MESSAGES.model],
    [400, "unsupported_field", "invalid", SAKER_PRO_MESSAGES.rejected],
    [400, "ai_request_rejected", "invalid", SAKER_PRO_MESSAGES.rejected],
    [401, "invalid_token", "auth", SAKER_PRO_MESSAGES.signedOut],
    [403, "insufficient_scope", "auth", SAKER_PRO_MESSAGES.wrongSession],
    [404, "", "unavailable", SAKER_PRO_MESSAGES.notOn],
    [503, "ai_upstream_busy", "unavailable", SAKER_PRO_MESSAGES.unavailable],
    [504, "ai_upstream_timeout", "unavailable", SAKER_PRO_MESSAGES.unavailable],
    [503, "ai_ledger_unavailable", "unavailable", SAKER_PRO_MESSAGES.unavailable],
  ])("maps %i %s to a clear %s message", async (status, code, kind, text) => {
    const fetchMock = vi.fn(async () => refusal(status, code));
    const error = (await createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch })
      .complete(request())
      .catch((caught: unknown) => caught)) as ProviderError;
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe(kind);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain("server text");
    expect(sakerProError(status, code).message).toBe(text);
  });

  it("falls back once to Haiku when the Sonnet allowance is used up, then stays on Haiku", async () => {
    let clock = 1_000_000;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(refusal(429, "allowance_sonnet_exhausted", 86_400 * 10))
      .mockResolvedValueOnce(json(200, message([{ type: "text", text: "From Haiku" }]), { ...allowanceHeaders, "saker-ai-allowance-tier": "haiku_only" }))
      .mockResolvedValueOnce(json(200, message([{ type: "text", text: "Again" }])));
    const adapter = createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch, now: () => clock });

    const turn = await adapter.complete(request("claude-sonnet-5-5"));
    expect(calls(fetchMock).map((call) => call.body!.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(turn.text).toBe("From Haiku");
    expect(turn.notice).toBe(SAKER_PRO_MESSAGES.sonnetFallback);
    expect(turn.allowance).toEqual({ percentUsed: 42, tier: "haiku_only" });

    clock += 60_000;
    const next = await adapter.complete(request("claude-sonnet-5-5"));
    expect(calls(fetchMock).map((call) => call.body!.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5", "claude-haiku-5-5"]);
    expect(next.notice).toBeUndefined();
  });

  it("falls back only once: a Haiku failure after the fallback is reported, not retried", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(refusal(429, "allowance_sonnet_exhausted", 3600))
      .mockResolvedValueOnce(refusal(429, "allowance_exhausted", 3600));
    const error = (await createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch })
      .complete(request("claude-sonnet-5-5"))
      .catch((caught: unknown) => caught)) as ProviderError;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(error.message).toBe(SAKER_PRO_MESSAGES.allowanceExhausted);
  });

  it("does not fall back when Haiku itself was refused", async () => {
    const fetchMock = vi.fn(async () => refusal(429, "allowance_sonnet_exhausted", 3600));
    await createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch })
      .complete(request("claude-haiku-5-5"))
      .catch(() => {});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows a plain message for a refusal stop reason", async () => {
    const fetchMock = vi.fn(async () => json(200, message([], "refusal")));
    const error = (await createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch })
      .complete(request())
      .catch((caught: unknown) => caught)) as ProviderError;
    expect(error.message).toBe(SAKER_PRO_MESSAGES.refusal);
  });

  it("reads the allowance from GET /v1/ai/allowance", async () => {
    const fetchMock = vi.fn(async () => json(200, { tier: "daily", percent_used: 100 }));
    const state = await createSakerProAdapter({ accessToken: async () => TOKEN, fetch: fetchMock as typeof fetch }).allowance();
    expect(state).toEqual({ percentUsed: 100, tier: "daily" });
    const [sent] = calls(fetchMock);
    expect(sent!.url).toBe(SAKER_AI_ALLOWANCE_URL);
    expect(sent!.init.method).toBe("GET");
    expect(sent!.headers).toEqual({ authorization: "Bearer " + TOKEN });
  });
});

describe("Saker Pro flag", () => {
  it("is off by default and hides the provider everywhere", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_PRO_ENABLED", "");
    expect(sakerProEnabled()).toBe(false);
    expect(isProviderId("saker")).toBe(false);
    expect(availableProviders().map((provider) => provider.id)).toEqual(["openai", "anthropic", "gemini"]);
    // A choice saved while the flag was on reads as nothing set.
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ provider: "saker", model: "claude-haiku-5-5", key: "" }));
    expect(loadAssistantSettings()).toBeNull();
    render(<AiAssistantSettings />);
    expect(screen.queryByRole("radio", { name: "Saker Pro (built-in)" })).toBeNull();
    expect(screen.queryByText(/Saker Pro/)).toBeNull();
  });

  it("accepts only the exact value true", () => {
    expect(sakerProEnabled({ NEXT_PUBLIC_SAKER_PRO_ENABLED: "true" })).toBe(true);
    for (const value of [undefined, "", "1", "TRUE", "yes", "false"])
      expect(sakerProEnabled({ NEXT_PUBLIC_SAKER_PRO_ENABLED: value })).toBe(false);
  });

  it("with the flag on, Settings offers Saker Pro with no key and only its two models", async () => {
    render(<AiAssistantSettings />);
    fireEvent.click(screen.getByRole("radio", { name: "Saker Pro (built-in)" }));
    expect(screen.queryByPlaceholderText("sk-…")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue("claude-haiku-5-5");
    expect(screen.getAllByRole("option").map((option) => (option as HTMLOptionElement).value)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    fireEvent.click(screen.getByRole("button", { name: "Use Saker Pro" }));
    expect(loadAssistantSettings()).toEqual({ provider: "saker", model: "claude-haiku-5-5", key: "", remember: false });
    expect(() => saveAssistantSettings({ provider: "saker", model: "claude-opus-5-5", key: "", remember: false })).toThrow();
    expect(() => saveAssistantSettings({ provider: "saker", model: "claude-haiku-5-5", key: "sk-ant-should-not-be-here", remember: false })).toThrow();
  });

  it("checks the allowance from Settings", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { tier: "full", percent_used: 12 })));
    render(<AiAssistantSettings />);
    fireEvent.click(screen.getByRole("radio", { name: "Saker Pro (built-in)" }));
    fireEvent.click(screen.getByRole("button", { name: "Check allowance" }));
    expect(await screen.findByText("Signed in. 12% of this month's built-in AI used.")).toBeInTheDocument();
  });
});

describe("assistant chat with Saker Pro", () => {
  function chatFetch(messages: () => Response) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === SAKER_AI_ALLOWANCE_URL) return json(200, { tier: "full", percent_used: 7 });
      if (url === SAKER_AI_MESSAGES_URL) return messages();
      if (url === "/api/assistant/tools" && (init?.method ?? "GET") === "GET") return json(200, { enabled: true, tools: CHAT_TOOL_NAMES });
      throw new Error("Unexpected fetch " + url);
    });
  }
  async function send(text: string) {
    const composer = await screen.findByRole("textbox", { name: "Message the assistant" });
    await waitFor(() => expect(composer).toBeEnabled());
    fireEvent.change(composer, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  }

  it("shows the reply and the allowance percent", async () => {
    vi.stubGlobal("fetch", chatFetch(() => json(200, message([{ type: "text", text: "You're on track." }]), { ...allowanceHeaders, "saker-ai-allowance": "9" })));
    saveAssistantSettings({ provider: "saker", model: "claude-haiku-5-5", key: "", remember: false });
    saveAssistantConsent("saker", ["training"], false);
    render(<AssistantChat />);
    expect(await screen.findByText("7% of this month's built-in AI used")).toBeInTheDocument();
    await send("How am I doing?");
    expect(await screen.findByText("You're on track.")).toBeInTheDocument();
    expect(await screen.findByText("9% of this month's built-in AI used")).toBeInTheDocument();
  });

  it("points to the Saker app, with the store links, when the account has no Saker Pro", async () => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_PLAY_STORE_URL", "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro");
    vi.stubEnv("NEXT_PUBLIC_SAKER_APP_STORE_URL", "https://apps.apple.com/app/id123456789");
    vi.stubGlobal("fetch", chatFetch(() => refusal(402, "pro_required")));
    saveAssistantSettings({ provider: "saker", model: "claude-haiku-5-5", key: "", remember: false });
    saveAssistantConsent("saker", ["training"], false);
    render(<AssistantChat />);
    await send("Plan my week");
    expect(await screen.findByText("The built-in AI needs Saker Pro")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Get Saker Pro" })).toHaveAttribute("href", "/pro");
    expect(screen.getByRole("link", { name: "Google Play" })).toHaveAttribute(
      "href",
      "https://play.google.com/store/apps/details?id=com.sakerpro.saker_pro",
    );
    expect(screen.getByRole("link", { name: "App Store" })).toHaveAttribute("href", "https://apps.apple.com/app/id123456789");
    // No web checkout.
    expect(screen.queryByRole("link", { name: /subscribe|buy|checkout/i })).toBeNull();
  });

  it("names Saker and Anthropic in the consent sheet", async () => {
    vi.stubGlobal("fetch", chatFetch(() => json(200, message([{ type: "text", text: "Hi" }]))));
    saveAssistantSettings({ provider: "saker", model: "claude-haiku-5-5", key: "", remember: false });
    render(<AssistantChat />);
    await send("Hello");
    const dialog = await screen.findByRole("dialog", { name: "Choose what Claude can see" });
    expect(dialog).toHaveTextContent(/Saker sends your messages .* to Anthropic/);
  });
});
