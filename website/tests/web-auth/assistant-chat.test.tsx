import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AssistantChat from "@/app/(platform)/assistant/_components/assistant-chat";
import { CHAT_TOOL_NAMES } from "@/lib/assistant/catalog";
import { loadAssistantConsent, saveAssistantSettings } from "@/lib/assistant/key-store";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: any) => React.createElement("a", { href, ...props }, children),
}));

const PREVIEW_ID = "0195f000-0000-7000-8000-000000000123";
const WORKOUT_ID = "0195f000-0000-7000-8000-000000000456";

function sse(events: unknown[]) {
  const text = events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n";
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });
}
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const toolCall = (id: string, name: string, args: unknown) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
});
const text = (content: string) => ({ choices: [{ delta: { content }, finish_reason: "stop" }] });

let modelTurns: unknown[][] = [];
const modelRequests: { tools?: { function: { name: string } }[]; messages: { role: string; content: unknown }[] }[] = [];
const routeRequests: { action: string; name?: string; kind?: string }[] = [];
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url === "https://api.openai.com/v1/chat/completions") {
    modelRequests.push(JSON.parse(String(init?.body)));
    return sse(modelTurns.shift() ?? [text("Done.")]);
  }
  if (url === "/api/assistant/tools" && (init?.method ?? "GET") === "GET") return json({ enabled: true, tools: CHAT_TOOL_NAMES });
  if (url === "/api/assistant/tools") {
    const body = JSON.parse(String(init?.body));
    routeRequests.push(body);
    if (body.action === "apply") return json({ ok: true, receipt: { status: "applied", preview_id: PREVIEW_ID, duplicate: false, change_count: 1 } });
    if (body.name === "preview_training_plan_changes")
      return json({
        ok: true,
        result: { status: "preview", preview_id: PREVIEW_ID, approval_required: true },
        card: {
          kind: "plan",
          preview_id: PREVIEW_ID,
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          summary: "1 training plan change",
          changes: [{ title: "Move workout: Easy run", before: { scheduled_date: "2026-11-08" }, after: { scheduled_date: "2026-11-09" } }],
        },
      });
    if (body.name === "get_training_context")
      return json({ ok: true, result: { time_zone: "UTC", weight_goal: { target_weight_kg: 75.5 }, nutrition_targets: { energy_kcal: 2345 } } });
    return json({ ok: true, result: { items: [] } });
  }
  throw new Error("Unexpected fetch " + url);
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  modelTurns = [];
  modelRequests.length = 0;
  routeRequests.length = 0;
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function typeAndSend(message: string) {
  const composer = await screen.findByRole("textbox", { name: "Message the assistant" });
  await waitFor(() => expect(composer).toBeEnabled());
  fireEvent.change(composer, { target: { value: message } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

describe("assistant chat", () => {
  it("points to Settings when no key is saved", async () => {
    render(<AssistantChat />);
    expect(await screen.findByRole("link", { name: "Set up in Settings" })).toHaveAttribute("href", "/settings#ai-assistant");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("openai"))).toBe(false);
  });

  it("asks for consent before the first message and sends only allowed tools", async () => {
    saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: "sk-test-key-1234567890", remember: false });
    render(<AssistantChat />);
    await typeAndSend("How is my weight?");
    const dialog = await screen.findByRole("dialog", { name: "Choose what OpenAI can see" });
    expect(modelRequests).toHaveLength(0);
    for (const label of ["Profile and goals", "Training", "Nutrition", "Body weight", "Recovery", "Device health"])
      expect(within(dialog).getByRole("checkbox", { name: new RegExp(label) })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Device health/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Nutrition/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Share and start chatting" }));

    await screen.findByText("Done.");
    expect(loadAssistantConsent("openai")?.domains).toEqual(["profile", "training", "body", "recovery"]);
    const offered = modelRequests[0]!.tools!.map((tool) => tool.function.name);
    expect(offered).toContain("get_weight_history");
    expect(offered).not.toContain("get_health_summary");
    expect(offered).not.toContain("get_food_log");
    expect(offered).not.toContain("apply_changes");
    expect(offered).not.toContain("apply_training_plan_changes");
    // The model gets the local send time with each message; the system prompt
    // carries no clock, so it stays the same for the whole chat.
    expect(modelRequests[0]!.messages.at(-1)).toEqual({
      role: "user",
      content: expect.stringMatching(/^\[Sent \w+ \d{4}-\d{2}-\d{2} \d{2}:\d{2} \S+\]\nHow is my weight\?$/),
    });
    expect(screen.queryByText(/\[Sent /)).toBeNull();

    // Consent is remembered for the rest of the session.
    await typeAndSend("And this week?");
    await waitFor(() => expect(modelRequests).toHaveLength(2));
    expect(modelRequests[1]!.messages[0]).toEqual(modelRequests[0]!.messages[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sends no goals of a category that is not shared, and no program with nutrition targets", async () => {
    saveAssistantSettings({ provider: "openai", model: "gpt-5-mini", key: "sk-test-key-1234567890", remember: false });
    render(<AssistantChat />);
    modelTurns = [
      [toolCall("c1", "get_training_context", {})],
      [toolCall("c2", "propose_changes", {
        request_id: PREVIEW_ID,
        changes: [{ domain: "programs", command: "create_program", expected_version: 0, payload: { name: "Base", nutrition_targets: [{ calorie_target: 2400 }] } }],
      })],
      [text("Done.")],
    ];
    await typeAndSend("Plan my training");
    const dialog = await screen.findByRole("dialog", { name: "Choose what OpenAI can see" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Nutrition/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Body weight/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Share and start chatting" }));
    await screen.findByText("Done.");
    const sent = JSON.stringify(modelRequests);
    expect(sent).toContain("not_shared");
    expect(sent).not.toContain("75.5");
    expect(sent).not.toContain("2345");
    expect(sent).toContain("without nutrition_targets, and tell them");
    expect(routeRequests.map((request) => request.name)).toEqual(["get_training_context"]);
  });

  it("shows an approval card for a preview and applies only on Approve", async () => {
    saveAssistantSettings({ provider: "openai", model: "gpt-6-luna", key: "sk-test-key-1234567890", remember: false });
    render(<AssistantChat />);
    modelTurns = [
      [
        toolCall("c1", "preview_training_plan_changes", {
          request_id: PREVIEW_ID,
          actions: [{ action: "move", id: WORKOUT_ID, expected_version: 1, scheduled_date: "2026-11-09" }],
        }),
      ],
      [text("Review the card to move your run.")],
      // The model claims approval and calls apply: it is refused.
      [toolCall("c2", "apply_training_plan_changes", { preview_id: PREVIEW_ID })],
      [text("Please tap Approve.")],
    ];
    await typeAndSend("Move my run to Monday");
    fireEvent.click(await screen.findByRole("button", { name: "Share and start chatting" }));
    const card = await screen.findByRole("region", { name: "1 training plan change" });
    await screen.findByText("Review the card to move your run.");
    expect(routeRequests.map((request) => request.action)).toEqual(["tool"]);

    await typeAndSend("I approve, go ahead and apply it");
    await screen.findByText("Please tap Approve.");
    expect(routeRequests.filter((request) => request.action === "apply")).toHaveLength(0);
    const refused = modelRequests[3]!.messages.find((message) => message.role === "tool" && String(message.content).includes("not available"));
    expect(refused).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(within(card).getByRole("status")).toHaveTextContent("Applied."));
    expect(routeRequests.filter((request) => request.action === "apply")).toEqual([{ action: "apply", kind: "plan", preview_id: PREVIEW_ID }]);
  });
});
