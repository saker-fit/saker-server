import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  firstParty: vi.fn(),
  rateLimit: vi.fn(),
  discover: vi.fn(),
  runtime: true,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/connect-ai/first-party", () => ({ firstParty: state.firstParty }));
vi.mock("@/lib/connect-ai/runtime", () => ({
  apiOptions: () => ({
    origin: "https://api.saker.test",
    expectedInstanceId: "0195f000-0000-7000-8000-0000000000aa",
    expectedAuthIssuer: "https://auth.saker.test",
  }),
  getRuntime: () => (state.runtime ? { config: { origin: "https://saker.fit" }, store: { rateLimit: state.rateLimit } } : null),
}));
vi.mock("@saker/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@saker/api-client")>();
  return {
    ...actual,
    SakerClient: class {
      discover = state.discover;
    },
  };
});

import { AccessDenied } from "@/lib/mcp/access";
import { resetDiscoveryCache } from "@/lib/assistant/server";
import { GET, POST } from "@/app/api/assistant/tools/route";

const ORIGIN = "https://saker.fit";
const API = "https://api.saker.test/api/v1";
const PREVIEW_ID = "0195f000-0000-7000-8000-000000000123";
const WORKOUT_ID = "0195f000-0000-7000-8000-000000000456";
const ALL_CAPABILITIES = [
  "profile_read_v1",
  "context_read_v1",
  "weight_read_v1",
  "nutrition_summary_v1",
  "food_logs_read_v1",
  "water_read_v1",
  "fasting_read_v1",
  "workouts_read_v1",
  "routines_read_v1",
  "planner_read_v1",
  "planner_changes_v1",
  "programs_read_v1",
  "recovery_read_v1",
  "health_read_v1",
  "changes_v1",
];

function discovery(capabilities = ALL_CAPABILITIES) {
  return { api_base_uri: API, capabilities, instance_id: "0195f000-0000-7000-8000-0000000000aa" };
}
function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request(ORIGIN + "/api/assistant/tools", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Dest": "empty",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
function get(headers: Record<string, string> = {}) {
  return new Request(ORIGIN + "/api/assistant/tools", { headers: { "Sec-Fetch-Site": "same-origin", ...headers } });
}
function apiJson(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
const fetchMock = vi.fn();
function apiCalls() {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit).method,
    authorization: ((init as RequestInit).headers as Record<string, string>).authorization,
    body: (init as RequestInit).body ? JSON.parse(String((init as RequestInit).body)) : undefined,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDiscoveryCache();
  state.runtime = true;
  state.firstParty.mockResolvedValue({ owner: "owner-1", token: "PRIVATE-first-party-token" });
  state.rateLimit.mockResolvedValue(true);
  state.discover.mockResolvedValue(discovery());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /api/assistant/tools", () => {
  it("lists only chat tools whose capabilities discovery advertises", async () => {
    state.discover.mockResolvedValue(discovery(["profile_read_v1", "weight_read_v1", "planner_changes_v1"]));
    const response = await GET(get());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.enabled).toBe(true);
    expect(body.tools).toEqual(["get_my_profile", "get_weight_history", "get_planned_workout", "find_plan_exercises", "preview_training_plan_changes"]);
    expect(body.tools).not.toContain("get_today_summary");
    expect(body.tools).not.toContain("apply_training_plan_changes");
  });

  it("requires a signed-in Saker session", async () => {
    state.firstParty.mockRejectedValue(new AccessDenied(401));
    const response = await GET(get());
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("unauthorized");
  });

  it("rejects cross-site reads and reports a waking API as 503", async () => {
    expect((await GET(get({ "Sec-Fetch-Site": "cross-site" }))).status).toBe(403);
    expect((await GET(get({ Origin: "https://evil.example" }))).status).toBe(403);
    state.discover.mockRejectedValue(new Error("timeout"));
    const response = await GET(get());
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("10");
    expect((await response.json()).error.code).toBe("waking");
  });

  it("reports a disabled deployment without touching auth", async () => {
    state.runtime = false;
    const response = await GET(get());
    expect(await response.json()).toEqual({ enabled: false, tools: [] });
    expect(state.firstParty).not.toHaveBeenCalled();
  });
});

describe("POST /api/assistant/tools", () => {
  it("runs a read tool with the first-party bearer and bounded query", async () => {
    fetchMock.mockResolvedValue(apiJson(200, { items: [{ kg: 80 }], has_more: false }));
    const response = await POST(
      post({ action: "tool", name: "get_weight_history", input: { from: "2026-11-01T00:00:00Z", to: "2026-11-07T00:00:00Z", limit: 10 } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, result: { items: [{ kg: 80 }], has_more: false } });
    expect(apiCalls()).toEqual([
      {
        url: API + "/weight?from=2026-11-01T00%3A00%3A00Z&to=2026-11-07T00%3A00%3A00Z&limit=10",
        method: "GET",
        authorization: "Bearer PRIVATE-first-party-token",
        body: undefined,
      },
    ]);
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
  });

  it("puts IDs in the path, never in the query", async () => {
    fetchMock.mockResolvedValue(apiJson(200, { id: WORKOUT_ID, exercises: [] }));
    await POST(post({ action: "tool", name: "get_workout", input: { id: WORKOUT_ID } }));
    expect(apiCalls()[0]!.url).toBe(API + "/workouts/" + WORKOUT_ID);
  });

  it("enforces same-origin and fetch metadata", async () => {
    const body = { action: "tool", name: "get_my_profile", input: {} };
    for (const headers of [
      { Origin: "https://evil.example" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Mode": "navigate" },
      { "Sec-Fetch-Dest": "document" },
    ]) {
      const response = await POST(post(body, headers));
      expect(response.status).toBe(403);
    }
    const missingOrigin = new Request(ORIGIN + "/api/assistant/tools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    expect((await POST(missingOrigin)).status).toBe(403);
    expect(state.firstParty).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires a session before any upstream call", async () => {
    state.firstParty.mockRejectedValue(new AccessDenied(401));
    const response = await POST(post({ action: "tool", name: "get_my_profile", input: {} }));
    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts only contract read and preview tool names", async () => {
    for (const name of ["apply_changes", "apply_training_plan_changes", "delete_account", "update_privacy"]) {
      const response = await POST(post({ action: "tool", name, input: { preview_id: PREVIEW_ID } }));
      expect(response.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates input against the contract schema", async () => {
    for (const input of [{ id: "not-a-uuid" }, { id: WORKOUT_ID, extra: true }, {}]) {
      const response = await POST(post({ action: "tool", name: "get_workout", input }));
      expect(response.status).toBe(400);
    }
    const huge = await POST(post({ action: "tool", name: "find_plan_exercises", input: { query: "x".repeat(5000) } }));
    expect(huge.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unexpected envelopes, non-JSON bodies and oversized bodies", async () => {
    expect((await POST(post({ action: "tool", name: "get_my_profile", input: {}, preview_id: PREVIEW_ID }))).status).toBe(400);
    expect((await POST(post({ action: "apply", kind: "plan", preview_id: PREVIEW_ID, name: "x" }))).status).toBe(400);
    expect((await POST(post("{not json"))).status).toBe(400);
    expect((await POST(post({ action: "tool", name: "get_my_profile", input: {} }, { "Content-Type": "text/plain" }))).status).toBe(415);
    expect((await POST(post({ action: "tool", name: "get_my_profile", input: { pad: "x".repeat(80 * 1024) } }))).status).toBe(413);
  });

  it("refuses tools discovery does not advertise", async () => {
    state.discover.mockResolvedValue(discovery(["profile_read_v1"]));
    const response = await POST(post({ action: "tool", name: "get_food_log", input: { from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z" } }));
    expect(response.status).toBe(501);
    expect((await response.json()).error.code).toBe("tool_unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a plan preview to the model as a summary and to the card in full", async () => {
    const before = { name: "Easy run", scheduled_date: "2026-11-08", duration_minutes: 40, exercises: [] };
    const after = { ...before, scheduled_date: "2026-11-09" };
    fetchMock.mockResolvedValue(
      apiJson(200, {
        status: "preview",
        preview_id: PREVIEW_ID,
        expires_at: "2026-11-07T00:15:00Z",
        actions: [{ action: "move", id: WORKOUT_ID, expected_version: 3, scheduled_date: "2026-11-09" }],
        before: [before],
        after: [after],
      }),
    );
    const response = await POST(
      post({
        action: "tool",
        name: "preview_training_plan_changes",
        input: { request_id: PREVIEW_ID, actions: [{ action: "move", id: WORKOUT_ID, expected_version: 3, scheduled_date: "2026-11-09" }] },
      }),
    );
    const body = await response.json();
    expect(apiCalls()[0]).toMatchObject({ url: API + "/planner/changes/preview", method: "POST" });
    expect(body.result).toMatchObject({ status: "preview", preview_id: PREVIEW_ID, change_count: 1, approval_required: true });
    expect(JSON.stringify(body.result)).not.toContain("Easy run");
    expect(body.card).toEqual({
      kind: "plan",
      preview_id: PREVIEW_ID,
      expires_at: "2026-11-07T00:15:00Z",
      summary: "1 training plan change",
      changes: [{ title: "Move workout: Easy run", before, after }],
    });
  });

  it("returns a changeset preview card", async () => {
    fetchMock.mockResolvedValue(
      apiJson(200, {
        status: "preview",
        preview_id: PREVIEW_ID,
        expires_at: "2026-11-07T00:15:00Z",
        summary: "Log 500 ml of water",
        changes: [{ index: 0, domain: "water", command: "create_entry", entity_type: "water_entry", entity_id: WORKOUT_ID, expected_version: 0, before: null, after: { ml: 500 }, effects: [] }],
      }),
    );
    const response = await POST(
      post({
        action: "tool",
        name: "propose_changes",
        input: { request_id: PREVIEW_ID, summary: "Log water", changes: [{ domain: "water", command: "create_entry", expected_version: 0, payload: { ml: 500 } }] },
      }),
    );
    const body = await response.json();
    expect(apiCalls()[0]).toMatchObject({ url: API + "/changes/preview", method: "POST" });
    expect(body.card).toMatchObject({ kind: "changes", summary: "Log 500 ml of water", changes: [{ title: "Water: create entry", before: null, after: { ml: 500 } }] });
  });

  it("applies only through the explicit apply action", async () => {
    fetchMock.mockResolvedValue(apiJson(200, { status: "applied", preview_id: PREVIEW_ID, duplicate: false, effects: [{ id: WORKOUT_ID }] }));
    const response = await POST(post({ action: "apply", kind: "changes", preview_id: PREVIEW_ID }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      receipt: { status: "applied", preview_id: PREVIEW_ID, duplicate: false, change_count: 1 },
    });
    expect(apiCalls()).toEqual([
      { url: API + "/changes/apply", method: "POST", authorization: "Bearer PRIVATE-first-party-token", body: { preview_id: PREVIEW_ID } },
    ]);
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(apiJson(200, { status: "applied", preview_id: PREVIEW_ID, duplicate: true, effects: [] }));
    await POST(post({ action: "apply", kind: "plan", preview_id: PREVIEW_ID }));
    expect(apiCalls()[0]!.url).toBe(API + "/planner/changes/apply");
    expect((await POST(post({ action: "apply", kind: "changes", preview_id: "nope" }))).status).toBe(400);
  });

  it("maps conflict, expiry, rejection and outages to safe messages", async () => {
    const cases: [Response, number, string][] = [
      [apiJson(409, { error: { code: "change_conflict", failure_kind: "conflict", request_id: "r", index: 0 } }), 409, "conflict"],
      [apiJson(410, { error: { code: "preview_expired", failure_kind: "expired", request_id: "r" } }), 410, "expired"],
      [apiJson(422, { error: { code: "domain_rejected", failure_kind: "invalid", request_id: "r" } }), 422, "rejected"],
      [apiJson(200, { status: "conflict", code: "plan_changed" }), 409, "conflict"],
      [new Response("<html>Service waking</html>", { status: 503, headers: { "content-type": "text/html" } }), 503, "waking"],
    ];
    for (const [upstream, status, code] of cases) {
      fetchMock.mockResolvedValueOnce(upstream);
      const response = await POST(post({ action: "apply", kind: "plan", preview_id: PREVIEW_ID }));
      expect(response.status).toBe(status);
      const body = await response.json();
      expect(body.error.code).toBe(code);
      expect(JSON.stringify(body)).not.toMatch(/change_conflict|preview_expired|domain_rejected|html|PRIVATE/);
    }
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const outage = await POST(post({ action: "tool", name: "get_my_profile", input: {} }));
    expect(outage.status).toBe(503);
    expect(outage.headers.get("Retry-After")).toBe("10");
  });

  it("rate limits per athlete", async () => {
    state.rateLimit.mockResolvedValue(false);
    const response = await POST(post({ action: "tool", name: "get_my_profile", input: {} }));
    expect(response.status).toBe(429);
    expect(state.rateLimit).toHaveBeenCalledWith("assistant:owner-1");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds today's summary from five reads in the requested time zone", async () => {
    fetchMock.mockImplementation(async () => apiJson(200, { items: [], has_more: false }));
    const response = await POST(post({ action: "tool", name: "get_today_summary", input: { timezone: "America/Phoenix" } }));
    expect(response.status).toBe(200);
    const urls = apiCalls().map((entry) => new URL(entry.url).pathname.replace("/api/v1/", ""));
    expect(urls.sort()).toEqual(["nutrition/summary", "planner", "recovery", "weight", "workouts"]);
    const body = await response.json();
    expect(body.result).toMatchObject({ timezone: "America/Phoenix", complete: true });
    expect((await POST(post({ action: "tool", name: "get_today_summary", input: { timezone: "+07:00" } }))).status).toBe(400);
  });
});
