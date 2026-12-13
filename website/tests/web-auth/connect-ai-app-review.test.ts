import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  owner: "01996600-0000-7000-8000-000000000001",
  other: "01996600-0000-7000-8000-000000000002",
  connectionId: "c24c3475-e53e-4f88-8408-63ab33a0ef97",
  previewId: "d24c3475-e53e-4f88-8408-63ab33a0ef97",
  getUser: vi.fn(),
  rpc: vi.fn(),
  accessAllowed: true as boolean,
  clientOptions: [] as unknown[],
  connection: vi.fn(),
  preview: vi.fn(),
  approve: vi.fn(),
  approved: vi.fn(),
  me: vi.fn(),
  applyPlan: vi.fn(),
  rateLimit: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseUrl: () => "https://db.saker.test", getSupabaseAnonKey: () => "sb_publishable_test" }));
vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/supabase-js")>()),
  createClient: (_url: string, _key: string, options: unknown) => {
    state.clientOptions.push(options);
    return {
      auth: { getUser: state.getUser },
      rpc: (name: string, ...args: unknown[]) =>
        name === "saker_account_access_allowed"
          ? Promise.resolve({ data: state.accessAllowed, error: null })
          : state.rpc(name, ...args),
    };
  },
}));
vi.mock("@/lib/connect-ai/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connect-ai/identity")>()),
  signDelegation: async (_c: unknown, connectionId: string, previewId?: string) =>
    previewId ? "approved-delegation:" + connectionId + ":" + previewId : "delegation:" + connectionId,
}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  apiOptions: () => ({}),
  getRuntime: () => ({
    config: { origin: "https://saker.fit", apiBase: "https://api.saker.fit/api/v1", clients: [{ id: "chatgpt", name: "ChatGPT" }] },
    store: {
      connection: state.connection,
      preview: state.preview,
      approve: state.approve,
      approved: state.approved,
      rateLimit: state.rateLimit,
    },
  }),
}));
vi.mock("@saker/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@saker/api-client")>()),
  SakerClient: class {
    me = state.me;
    applyPlanChanges = state.applyPlan;
  },
}));
import { GET, POST } from "@/app/api/connect-ai/app-review/route";

function jwt(claims: Record<string, unknown>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return part({ alg: "ES256", typ: "JWT" }) + "." + part(claims) + "." + "c2lnbmF0dXJl";
}
const appToken = jwt({ sub: "01996600-0000-7000-8000-000000000001", role: "authenticated", aud: "authenticated" });
const reviewUrl = (q = `preview=${state.previewId}&connection=${state.connectionId}`) =>
  "https://saker.fit/api/connect-ai/app-review?" + q;
const get = (token: string | null = appToken, q?: string) =>
  GET(new Request(reviewUrl(q), { headers: token ? { Authorization: "Bearer " + token } : {} }));
const post = (body: unknown = { connectionId: state.connectionId, previewId: state.previewId }, token: string | null = appToken, type = "application/json") =>
  POST(new Request("https://saker.fit/api/connect-ai/app-review", {
    method: "POST",
    headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": type },
    body: JSON.stringify(body),
  }));
const recipePreview = (expiresIn = 60000) => ({
  kind: "changeset", status: "preview", preview_id: state.previewId, expires_at: new Date(Date.now() + expiresIn).toISOString(),
  summary: "Add a recipe",
  changes: [{ index: 0, domain: "nutrition", command: "create_recipe", entity_type: "recipe", entity_id: "01a1d1c3-e33b-7c3c-a193-2face6a7ead9",
    expected_version: 0, before: null, after: { name: "Overnight oats", servings: 2 } }],
});

describe("Saker app review of a Connect AI preview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    state.clientOptions.length = 0;
    state.accessAllowed = true;
    state.getUser.mockResolvedValue({ data: { user: { id: state.owner, app_metadata: { provider: "email" } } }, error: null });
    state.rpc.mockResolvedValue({ data: { verified: true, enforcement_required: true }, error: null });
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, clientId: "chatgpt", revoked: false, permissions: ["nutrition:read", "nutrition:write"] });
    state.preview.mockResolvedValue(recipePreview());
    state.me.mockResolvedValue({ id: state.owner, permissions: ["nutrition:read", "nutrition:write"] });
    state.approve.mockResolvedValue(true);
    state.approved.mockResolvedValue(false);
    state.rateLimit.mockResolvedValue(true);
    state.applyPlan.mockResolvedValue({ status: "applied" });
  });

  it("shows the owner the saved preview with the assistant name and no credentials", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ assistant: "ChatGPT", kind: "changeset", approved: false, domains: ["nutrition"] });
    expect(body.preview).toMatchObject({ status: "preview", preview_id: state.previewId });
    expect(JSON.stringify(body)).not.toContain(appToken);
    expect(JSON.stringify(body)).not.toContain("delegation");
    // The app token is checked with Supabase Auth, never trusted from its claims.
    expect(state.getUser).toHaveBeenCalledWith(appToken);
    expect(state.clientOptions[0]).toMatchObject({ auth: { persistSession: false }, global: { headers: { Authorization: "Bearer " + appToken } } });
  });

  it("requires the app's own Saker session", async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get("not-a-jwt")).status).toBe(401);
    // Tokens minted for third parties are refused before Supabase is asked.
    expect((await get(jwt({ sub: state.owner, client_id: "chatgpt" }))).status).toBe(401);
    expect((await get(jwt({ sub: state.owner, saker_scopes: "nutrition:write" }))).status).toBe(401);
    expect(state.getUser).not.toHaveBeenCalled();
    state.getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthApiError", status: 403, code: "bad_jwt" } });
    expect((await get()).status).toBe(401);
    state.getUser.mockResolvedValueOnce({ data: { user: { id: state.owner, is_anonymous: true, app_metadata: {} } }, error: null });
    expect((await get()).status).toBe(401);
    expect(state.connection).not.toHaveBeenCalled();
  });

  it("rejects malformed identifiers and extra parameters", async () => {
    expect((await get(appToken, "preview=x&connection=" + state.connectionId)).status).toBe(400);
    expect((await get(appToken, `preview=${state.previewId}&connection=${state.connectionId}&x=1`)).status).toBe(400);
    expect(state.getUser).not.toHaveBeenCalled();
  });

  it("hides another account's preview and one whose grant no longer covers the writes", async () => {
    state.getUser.mockResolvedValueOnce({ data: { user: { id: state.other, app_metadata: {} } }, error: null });
    const other = await get();
    expect(other.status).toBe(403);
    expect(state.preview).not.toHaveBeenCalled();
    state.me.mockResolvedValueOnce({ id: state.owner, permissions: ["nutrition:read"] });
    expect((await get()).status).toBe(403);
    state.connection.mockResolvedValueOnce({ id: state.connectionId, owner: state.owner, clientId: "chatgpt", revoked: false, permissions: ["nutrition:read"] });
    expect((await get()).status).toBe(403);
    state.connection.mockResolvedValueOnce({ id: state.connectionId, owner: state.owner, clientId: "chatgpt", revoked: true, permissions: ["nutrition:read", "nutrition:write"] });
    expect((await get()).status).toBe(403);
  });

  it("reports an expired or missing preview as gone", async () => {
    state.preview.mockResolvedValueOnce(recipePreview(-1000));
    expect((await get()).status).toBe(410);
    state.preview.mockResolvedValueOnce(null);
    const missing = await get();
    expect(missing.status).toBe(410);
    expect((await missing.json()).code).toBe("preview_expired");
  });

  it("approving saves the change with the approval-bound delegation", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: "applied", preview_id: state.previewId, duplicate: false,
      effects: [{ domain: "nutrition", entity_type: "recipe", id: "01a1d1c3-e33b-7c3c-a193-2face6a7ead9", version: 1, deleted: false }] }));
    vi.stubGlobal("fetch", fetch);
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ approved: true, applied: true, duplicate: false, domains: ["nutrition"], previewId: state.previewId });
    expect(state.approve).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://api.saker.fit/api/v1/changes/apply");
    expect(init.headers.authorization).toBe(`Bearer approved-delegation:${state.connectionId}:${state.previewId}`);
    expect(JSON.parse(init.body)).toEqual({ preview_id: state.previewId });
    expect(state.approve.mock.invocationCallOrder[0]).toBeLessThan(fetch.mock.invocationCallOrder[0]);
  });

  it("a repeated approve returns the existing receipt", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "applied", preview_id: state.previewId, duplicate: true, effects: [] })));
    const response = await post();
    expect(response.status).toBe(200);
    expect((await response.json()).duplicate).toBe(true);
  });

  it("approving a planner preview applies it through the plan endpoint", async () => {
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, clientId: "chatgpt", revoked: false, permissions: ["planner:write"] });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["planner:write"] });
    state.preview.mockResolvedValue({ preview_id: state.previewId, expires_at: new Date(Date.now() + 60000).toISOString() });
    const response = await post();
    expect(response.status).toBe(200);
    expect((await response.json()).domains).toEqual(["planner"]);
    expect(state.applyPlan).toHaveBeenCalledWith({ preview_id: state.previewId }, expect.anything());
  });

  it("a changed record keeps the approval and saves nothing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(
      { error: { code: "change_conflict", failure_kind: "permanent_request", request_id: "r", index: 0 } }, { status: 409 })));
    const response = await post();
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("change_conflict");
    expect(state.approve).toHaveBeenCalledOnce();
  });

  it("never approves for another account, an expired preview, or an unproven email", async () => {
    state.getUser.mockResolvedValueOnce({ data: { user: { id: state.other, app_metadata: {} } }, error: null });
    state.rpc.mockResolvedValueOnce({ data: { verified: true, enforcement_required: false }, error: null });
    expect((await post()).status).toBe(403);
    state.preview.mockResolvedValueOnce(recipePreview(-1000));
    expect((await post()).status).toBe(410);
    state.rpc.mockResolvedValueOnce({ data: { verified: false, enforcement_required: true }, error: null });
    const unproven = await post();
    expect(unproven.status).toBe(403);
    expect((await unproven.json()).code).toBe("email_verification_required");
    expect(state.approve).not.toHaveBeenCalled();
  });

  it("refuses a bearer whose session was signed out everywhere or whose account is being deleted", async () => {
    state.accessAllowed = false;
    expect((await post()).status).toBe(401);
    expect((await get()).status).toBe(401);
    expect(state.approve).not.toHaveBeenCalled();
    expect(state.preview).not.toHaveBeenCalled();
  });

  it("refuses malformed or unauthenticated approvals before any Saker call", async () => {
    expect((await post(undefined, null)).status).toBe(401);
    expect((await post(undefined, appToken, "text/plain")).status).toBe(415);
    expect((await post({ connectionId: state.connectionId })).status).toBe(400);
    expect((await post({ connectionId: state.connectionId, previewId: state.previewId, extra: 1 })).status).toBe(400);
    expect(state.approve).not.toHaveBeenCalled();
    expect(state.me).not.toHaveBeenCalled();
  });

  it("an unavailable apply is retryable and leaks nothing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("PRIVATE upstream")));
    const response = await post();
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("15");
    expect(await response.text()).not.toContain("PRIVATE");
  });

  it("rate limits per account", async () => {
    state.rateLimit.mockResolvedValueOnce(false);
    expect((await get()).status).toBe(429);
    state.rateLimit.mockResolvedValueOnce(false);
    expect((await post()).status).toBe(429);
  });
});
