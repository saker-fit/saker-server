import { expect, test, type Route } from "@playwright/test";

import { addFixtureAuthCookie } from "./auth";
import { attachHydrationConsoleFailures } from "./console";

const KEY = "sk-browser-check-0123456789";
const PREVIEW_ID = "0195f000-0000-7000-8000-000000000123";
const WORKOUT_ID = "0195f000-0000-7000-8000-000000000456";
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

function sse(events: unknown[]) {
  return events.map((event) => "data: " + JSON.stringify(event) + "\n\n").join("") + "data: [DONE]\n\n";
}

test("assistant chats through a stubbed provider and applies only from the approval card", async ({ baseURL, context, page, hasTouch }) => {
  expect(baseURL).toBeTruthy();
  await addFixtureAuthCookie(context, baseURL!);

  // The fixture has no Saker API: the real route reports the assistant as disabled.
  const real = await page.request.get("/api/assistant/tools", { headers: { "sec-fetch-site": "same-origin" } });
  expect(await real.json()).toEqual({ enabled: false, tools: [] });

  const routeBodies: Record<string, unknown>[] = [];
  const routeHeaders: string[] = [];
  await page.route("**/api/assistant/tools", async (route: Route) => {
    const request = route.request();
    routeHeaders.push(JSON.stringify(request.headers()));
    if (request.method() === "GET")
      return route.fulfill({ json: { enabled: true, tools: ["get_my_profile", "get_training_plan", "get_planned_workout", "get_health_summary", "preview_training_plan_changes"] } });
    const body = request.postDataJSON() as Record<string, unknown>;
    routeBodies.push(body);
    if (body.action === "apply")
      return route.fulfill({ json: { ok: true, receipt: { status: "applied", preview_id: PREVIEW_ID, duplicate: false, change_count: 1 } } });
    return route.fulfill({
      json: {
        ok: true,
        result: { status: "preview", preview_id: PREVIEW_ID, approval_required: true },
        card: {
          kind: "plan",
          preview_id: PREVIEW_ID,
          expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
          summary: "1 training plan change",
          changes: [
            {
              title: "Move workout: Easy run",
              before: { name: "Easy run", scheduled_date: "2026-11-08", duration_minutes: 40 },
              after: { name: "Easy run", scheduled_date: "2026-11-09", duration_minutes: 40 },
            },
          ],
        },
      },
    });
  });

  const providerBodies: { tools?: { function: { name: string } }[] }[] = [];
  const providerAuth: string[] = [];
  const turns = [
    sse([
      { choices: [{ delta: { content: "Preparing that change. " } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  function: {
                    name: "preview_training_plan_changes",
                    arguments: JSON.stringify({
                      request_id: PREVIEW_ID,
                      actions: [{ action: "move", id: WORKOUT_ID, expected_version: 2, scheduled_date: "2026-11-09" }],
                    }),
                  },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      },
    ]),
    sse([{ choices: [{ delta: { content: "Review the card to move your easy run to Monday." }, finish_reason: "stop" }] }]),
  ];
  await page.route("https://api.openai.com/**", async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    providerAuth.push(request.headers()["authorization"] ?? "");
    providerBodies.push(request.postDataJSON());
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "text/event-stream" }, body: turns.shift() ?? sse([]) });
  });

  const guard = attachHydrationConsoleFailures(page);

  // Settings: save a session-only key through the real form.
  await page.goto("/settings#ai-assistant", { waitUntil: "domcontentloaded" });
  await page.getByLabel("OpenAI API key").fill(KEY);
  await page.getByRole("button", { name: "Save key" }).click();
  await expect(page.getByText("Saved for this browser tab only")).toBeVisible();
  expect(await page.evaluate(() => window.localStorage.getItem("saker.assistant.settings.v1"))).toBeNull();

  // Assistant: sending opens the consent sheet before anything reaches the provider.
  await page.goto("/assistant", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("log", { name: "Conversation" })).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Message the assistant" });
  await expect(composer).toBeEnabled();
  await composer.fill("Move my easy run to Monday");
  if (hasTouch) {
    // On touch screens Enter adds a line; the button sends.
    await composer.press("Enter");
    await expect(composer).toHaveValue(/Monday\n$/);
    await composer.fill("Move my easy run to Monday");
    await page.getByRole("button", { name: "Send message" }).click();
  } else {
    await composer.press("Enter");
  }
  const dialog = page.getByRole("dialog", { name: "Choose what OpenAI can see" });
  await expect(dialog).toBeVisible();
  expect(providerBodies).toHaveLength(0);
  await expect(dialog.getByRole("checkbox").first()).toBeFocused();
  await dialog.getByRole("checkbox", { name: /Device health/ }).uncheck();
  await dialog.getByRole("button", { name: "Share and start chatting" }).click();

  const card = page.getByRole("region", { name: "1 training plan change" });
  await expect(card).toBeVisible();
  await expect(page.getByText("Review the card to move your easy run to Monday.")).toBeVisible();
  await expect(card.getByText("scheduled date").locator("xpath=ancestor::li[1]")).toContainText("2026-11-09");

  const offered = providerBodies[0]!.tools!.map((tool) => tool.function.name);
  expect(offered).toEqual(["get_my_profile", "get_training_plan", "get_planned_workout", "preview_training_plan_changes"]);
  expect(providerAuth).toEqual(["Bearer " + KEY, "Bearer " + KEY]);
  expect(routeBodies.map((body) => body.action)).toEqual(["tool"]);

  // Phone width keeps the card and composer inside the viewport.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card.getByRole("status")).toHaveText("Applied. Your Saker data is updated.");
  expect(routeBodies.at(-1)).toEqual({ action: "apply", kind: "plan", preview_id: PREVIEW_ID });

  // The key went only to the provider, never to Saker's route.
  expect(routeHeaders.some((headers) => headers.includes(KEY))).toBe(false);
  expect(JSON.stringify(routeBodies)).not.toContain(KEY);
  guard.assertNoFailures();
});
