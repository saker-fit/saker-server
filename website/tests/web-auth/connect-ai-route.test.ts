import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  owner: "01996600-0000-7000-8000-000000000001",
  connectionId: "c24c3475-e53e-4f88-8408-63ab33a0ef97",
  previewId: "d24c3475-e53e-4f88-8408-63ab33a0ef97",
  firstParty: vi.fn(),
  emailStatus: vi.fn(),
  begin: vi.fn(),
  manage: vi.fn(),
  connection: vi.fn(),
  preview: vi.fn(),
  approve: vi.fn(),
  revoke: vi.fn(),
  me: vi.fn(),
  verified: vi.fn(),
  binding: vi.fn(),
  discover: vi.fn(),
  applyPlan: vi.fn(),
  connectionOrigin: undefined as string | undefined,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/connect-ai/first-party", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/connect-ai/first-party")>();
  return {
    ...actual,
    firstParty: state.firstParty,
    firstPartyEmailOwnership: state.emailStatus,
    manageConnection: state.manage,
  };
});
vi.mock("@/lib/connect-ai/identity", async(importOriginal)=>({...await importOriginal<typeof import("@/lib/connect-ai/identity")>(),beginLink:state.begin,signDelegation:async()=>"delegation-token"}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  apiOptions: () => ({}),
  getRuntime: () => ({
    config: { origin: "https://saker.fit", apiBase: "https://api.saker.fit/api/v1", connectionOrigin: state.connectionOrigin, clients: [{ id: "chatgpt", name: "ChatGPT" }] },
    store: {
      connection: state.connection,
      preview: state.preview,
      approve: state.approve,
      revoke: state.revoke,
      rateLimit: async () => true,
      verifiedAt: state.verified,
      bindingMatches: state.binding,
    },
  }),
}));
vi.mock("@saker/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@saker/api-client")>()),
  SakerClient: class {
    me = state.me;
    discover = state.discover;
    applyPlanChanges = state.applyPlan;
  },
}));
import { POST, GET } from "@/app/api/connect-ai/route";
const READS = ["profile:read", "weight:read", "nutrition:read", "workouts:read", "planner:read", "recovery:read"];
function request(body: unknown, origin = "https://saker.fit") {
  return new Request("https://saker.fit/api/connect-ai", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
describe("first-party approval/revocation boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.connectionOrigin = undefined;
    state.emailStatus.mockResolvedValue({verified:true,enforcement_required:true});
    state.begin.mockResolvedValue({state:"a".repeat(43),url:"https://identity.example/authorize"});
    state.firstParty.mockResolvedValue({
      owner: state.owner,
      token: "PRIVATE-primary-token",
    });
    state.connection.mockResolvedValue({
      id: state.connectionId,
      owner: state.owner,
      revoked: false,
      permissions: ["planner:write"],
    });
    state.preview.mockResolvedValue({
      preview_id: state.previewId,
      expires_at: new Date(Date.now() + 60000).toISOString(),
    });
    state.me.mockResolvedValue({
      id: state.owner,
      permissions: ["planner:write"],
    });
    state.approve.mockResolvedValue(true);
    state.manage.mockResolvedValue({ revoked: true });
    state.verified.mockResolvedValue(null);
    state.binding.mockResolvedValue(true);
    state.discover.mockResolvedValue({ capabilities: ["planner_changes_v1"] });
    state.applyPlan.mockResolvedValue({ status: "applied" });
    vi.unstubAllGlobals();
  });
  const approve = () => ({
    action: "approve",
    connectionId: state.connectionId,
    previewId: state.previewId,
  });
  it("separates active backend grants from live linked and read-verified bindings", async () => {
    state.manage.mockResolvedValue({ items: [{ id: state.connectionId, permissions: ["planner:write"], created_at: "2026-10-04", revoked_at: null }] });
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, clientId: "chatgpt", revoked: false });
    expect((await (await GET()).json()).connections[0].status).toBe("linked");
    state.verified.mockResolvedValue("2026-10-04T12:00:00Z");
    expect((await (await GET()).json()).connections[0].status).toBe("verified");
    state.binding.mockResolvedValue(false);
    expect((await (await GET()).json()).connections[0].status).toBe("repair_required");
    state.connection.mockResolvedValue(null);
    expect((await (await GET()).json()).connections[0].status).toBe("repair_required");
  });
  it("rejects cross-site POST before using the primary session", async () => {
    expect(
      (await POST(request(approve(), "https://attacker.example"))).status,
    ).toBe(403);
    expect(state.firstParty).not.toHaveBeenCalled();
    expect(state.approve).not.toHaveBeenCalled();
  });
  it("accepts first-party mutations only at the configured app origin and keeps the public MCP origin separate", async () => {
    state.connectionOrigin = "https://app.saker.fit";
    expect((await GET(new Request("https://saker.fit/api/connect-ai"))).status).toBe(403);
    expect((await POST(request(approve()))).status).toBe(403);
    expect(state.firstParty).not.toHaveBeenCalled();
    const appRequest = new Request("https://app.saker.fit/api/connect-ai", { method: "POST", headers: { Origin: "https://app.saker.fit", "Content-Type": "application/json" }, body: JSON.stringify(approve()) });
    expect((await POST(appRequest)).status).toBe(200);
    expect(state.firstParty).toHaveBeenCalledOnce();
  });
  it("classifies malformed, empty and oversized bodies as bad requests instead of upstream outages", async () => {
    for (const [body, expected] of [["{", 400], ["x".repeat(4097), 413], [null, 400]] as const) {
      const response = await POST(new Request("https://saker.fit/api/connect-ai", { method: "POST", headers: { Origin: "https://saker.fit", "Content-Type": "application/json" }, body }));
      expect(response.status).toBe(expected);
    }
    expect(state.approve).not.toHaveBeenCalled(); expect(state.manage).not.toHaveBeenCalled();
  });
  it("never accepts browser-supplied approval payloads or owner identities", async () => {
    expect(
      (await POST(request({ ...approve(), owner: "foreign", approved: true })))
        .status,
    ).toBe(400);
    expect(state.approve).not.toHaveBeenCalled();
  });
  it("denies a different user, read-only grant, revoked connection and expired preview", async () => {
    state.connection.mockResolvedValueOnce({
      id: state.connectionId,
      owner: "foreign",
      revoked: false,
      permissions: ["planner:write"],
    });
    expect((await POST(request(approve()))).status).toBe(403);
    state.connection.mockResolvedValueOnce({
      id: state.connectionId,
      owner: state.owner,
      revoked: false,
      permissions: ["planner:read"],
    });
    expect((await POST(request(approve()))).status).toBe(403);
    state.connection.mockResolvedValueOnce({
      id: state.connectionId,
      owner: state.owner,
      revoked: true,
      permissions: ["planner:write"],
    });
    expect((await POST(request(approve()))).status).toBe(403);
    state.preview.mockResolvedValueOnce({
      preview_id: state.previewId,
      expires_at: "2020-01-01T00:00:00Z",
    });
    expect((await POST(request(approve()))).status).toBe(410);
    expect(state.approve).not.toHaveBeenCalled();
  });
  it("records approval only after backend live owner/write checks and returns no credential", async () => {
    const response = await POST(request(approve()));
    expect(response.status).toBe(200);
    expect(state.me).toHaveBeenCalledOnce();
    expect(state.approve).toHaveBeenCalledOnce();
    expect(await response.text()).not.toContain("PRIVATE-primary-token");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("approving a plan preview applies it at once", async () => {
    const response = await POST(request(approve()));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ approved: true, applied: true });
    expect(state.applyPlan).toHaveBeenCalledWith({ preview_id: state.previewId }, expect.anything());
    expect(state.approve.mock.invocationCallOrder[0]).toBeLessThan(state.applyPlan.mock.invocationCallOrder[0]);
  });
  it("approving a changeset applies it with the approval-bound delegation", async () => {
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, revoked: false, permissions: ["nutrition:write", "nutrition:read"] });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["nutrition:write", "nutrition:read"] });
    state.preview.mockResolvedValue({
      kind: "changeset", status: "preview", preview_id: state.previewId, expires_at: new Date(Date.now() + 60000).toISOString(), summary: null,
      changes: [{ index: 0, domain: "nutrition", command: "create_recipe", entity_type: "recipe", entity_id: "01a1d1c3-e33b-7c3c-a193-2face6a7ead9", expected_version: 0, before: null, after: { name: "Bowl" } }],
    });
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: "applied", preview_id: state.previewId, duplicate: false,
      effects: [{ domain: "nutrition", entity_type: "recipe", id: "01a1d1c3-e33b-7c3c-a193-2face6a7ead9", version: 1, deleted: false }] }));
    vi.stubGlobal("fetch", fetch);
    const response = await POST(request(approve()));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ approved: true, applied: true, duplicate: false });
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe("https://api.saker.fit/api/v1/changes/apply");
    expect(init.headers.authorization).toBe("Bearer delegation-token");
    expect(JSON.parse(init.body)).toEqual({ preview_id: state.previewId });
    expect(state.applyPlan).not.toHaveBeenCalled();
  });
  it("a changed record keeps the approval but reports nothing was saved", async () => {
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, revoked: false, permissions: ["nutrition:write", "nutrition:read"] });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["nutrition:write", "nutrition:read"] });
    state.preview.mockResolvedValue({
      kind: "changeset", status: "preview", preview_id: state.previewId, expires_at: new Date(Date.now() + 60000).toISOString(), summary: null,
      changes: [{ index: 0, domain: "nutrition", command: "create_recipe", entity_type: "recipe", entity_id: "e", expected_version: 0, before: null, after: {} }],
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(
      { error: { code: "change_conflict", failure_kind: "permanent_request", request_id: "r", index: 0 } }, { status: 409 })));
    const response = await POST(request(approve()));
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/nothing was saved/);
    expect(state.approve).toHaveBeenCalledOnce();
  });
  it("an unavailable apply is a retryable failure", async () => {
    state.applyPlan.mockRejectedValueOnce(new Error("PRIVATE upstream"));
    const response = await POST(request(approve()));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("PRIVATE");
  });
  it("does not claim successful revoke when the backend has not confirmed it", async () => {
    state.manage.mockRejectedValueOnce(new Error("PRIVATE payload"));
    const response = await POST(
      request({ action: "disconnect", id: state.connectionId }),
    );
    expect(response.status).toBe(503);
    expect(state.revoke).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain("PRIVATE");
  });
  it("treats malformed backend/store data as a retryable service failure rather than blaming request validation", async () => {
    state.manage.mockRejectedValue(new Error("PRIVATE upstream malformed response"));
    const response = await GET();
    expect(response.status).toBe(503); expect(response.headers.get("Retry-After")).toBe("15");
    expect(await response.text()).not.toContain("PRIVATE");
  });
  it("blocks outbound linking with explicit recoverable403 while keeping list/disconnect accessible",async()=>{
    state.emailStatus.mockResolvedValue({verified:false,enforcement_required:true});
    const denied=await POST(request({action:"connect",clientId:"chatgpt",permissions:READS}));
    expect(denied.status).toBe(403);expect(await denied.json()).toMatchObject({code:"email_verification_required",verification_url:"/auth/verify-email"});
    expect(state.begin).not.toHaveBeenCalled();
    state.manage.mockResolvedValueOnce({items:[]});
    expect(await (await GET()).json()).toMatchObject({email_ownership:{verified:false,enforcement_required:true},connections:[]});
    expect((await POST(request({action:"disconnect",id:state.connectionId}))).status).toBe(200);
  });
  it("classifies proof dependency failures as503 before outbound identity work",async()=>{
    state.emailStatus.mockRejectedValue(new Error("PRIVATE proof dependency"));
    const denied=await POST(request({action:"connect",clientId:"chatgpt",permissions:READS}));
    expect(denied.status).toBe(503);expect(state.begin).not.toHaveBeenCalled();expect(await denied.text()).not.toContain("PRIVATE");
    expect((await GET()).status).toBe(503);
  });
  it("allows the stagedOFF gate without inferring a legacy proof",async()=>{
    state.emailStatus.mockResolvedValue({verified:false,enforcement_required:false});
    expect((await POST(request({action:"connect",clientId:"chatgpt",permissions:READS}))).status).toBe(200);expect(state.begin).toHaveBeenCalledOnce();
  });
  it("offers only permissions that live discovery supports and rejects others before linking", async () => {
    state.manage.mockResolvedValue({ items: [] });
    expect((await (await GET()).json()).available_permissions).toEqual([...READS, "planner:write"]);
    state.discover.mockResolvedValue({ capabilities: ["planner_changes_v1", "health_read_v1", "changes_v1"] });
    expect((await (await GET()).json()).available_permissions).toEqual([...READS, "health:read", "planner:write", "workouts:write", "nutrition:write", "weight:write", "recovery:write"]);
    state.discover.mockResolvedValue({ capabilities: ["planner_changes_v1"] });
    const early = await POST(request({ action: "connect", clientId: "chatgpt", permissions: [...READS, "weight:write"] }));
    expect(early.status).toBe(409);
    expect(state.begin).not.toHaveBeenCalled();
    expect((await POST(request({ action: "connect", clientId: "chatgpt", permissions: [...READS, "planner:write"] }))).status).toBe(200);
    expect(state.begin).toHaveBeenCalledWith(expect.anything(), expect.anything(), state.owner, "chatgpt", [...READS, "planner:write"]);
  });
  it("requires every changeset domain scope, in consent and the live grant, before approval", async () => {
    const changeset = { kind: "changeset", status: "preview", preview_id: state.previewId, expires_at: new Date(Date.now() + 60000).toISOString(), changes: [{ index: 0, domain: "weight", command: "log", entity_type: "weight_entry", entity_id: null, expected_version: 0, before: null, after: { weight_kg: 80 } }] };
    state.preview.mockResolvedValue(changeset);
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, revoked: false, permissions: ["planner:write", "weight:read"] });
    expect((await POST(request(approve()))).status).toBe(403);
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, revoked: false, permissions: ["weight:write", "weight:read"] });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["weight:read"] });
    expect((await POST(request(approve()))).status).toBe(403);
    expect(state.approve).not.toHaveBeenCalled();
    state.me.mockResolvedValue({ id: state.owner, permissions: ["weight:write", "weight:read"] });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status: "applied", preview_id: state.previewId, duplicate: false, effects: [] })));
    expect((await POST(request(approve()))).status).toBe(200);
    expect(state.approve).toHaveBeenCalledOnce();
  });
  it("describes waiting, claimed and expired family links and retires expired grants", async () => {
    const now = Math.floor(Date.now() / 1000);
    state.manage.mockImplementation(async (_c: unknown, _t: unknown, method: string) => method === "GET"
      ? { items: [{ id: state.connectionId, permissions: READS, created_at: "2026-11-06", revoked_at: null }] }
      : { revoked: true });
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, clientId: "pending:claude", pendingUntil: now + 600, revoked: false });
    expect((await (await GET()).json()).connections[0]).toMatchObject({ status: "waiting", family: "claude", name: "Claude", client_id: null });
    state.connection.mockResolvedValue({ id: state.connectionId, owner: state.owner, clientId: "pending:claude", pendingUntil: now - 1, revoked: false });
    expect((await (await GET()).json()).connections).toEqual([]);
    expect(state.manage).toHaveBeenCalledWith(expect.anything(), "PRIVATE-primary-token", "DELETE", state.connectionId);
    expect(state.revoke).toHaveBeenCalledWith(state.connectionId, state.owner);
  });
});
