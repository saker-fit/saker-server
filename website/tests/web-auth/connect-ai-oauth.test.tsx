import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  owner: "01996600-0000-7000-8000-000000000001",
  firstParty: vi.fn(),
  emailStatus: vi.fn(),
  manage: vi.fn(),
  approve: vi.fn(),
  deny: vi.fn(),
  available: vi.fn(),
  mode: "saker" as "saker" | "auth0",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/env", () => ({ hasSupabaseBrowserEnv: () => false }));
vi.mock("@/lib/connect-ai/first-party", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connect-ai/first-party")>()),
  firstParty: state.firstParty,
  firstPartyEmailOwnership: state.emailStatus,
  manageConnection: state.manage,
}));
vi.mock("@/lib/connect-ai/available", () => ({ availablePermissions: state.available }));
vi.mock("@/lib/connect-ai/oauth-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connect-ai/oauth-server")>()),
  approve: state.approve,
  deny: state.deny,
}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  apiOptions: () => ({}),
  getRuntime: () => ({
    config: { origin: "https://saker.fit", authorizationServer: state.mode, clients: [] },
    store: { rateLimit: async () => true },
  }),
}));
import { POST } from "@/app/oauth/decision/route";
import { RequestExpired, requestBindingCookie } from "@/lib/connect-ai/oauth-server";
import type { ConnectConfig } from "@/lib/connect-ai/config";
import { AccessDenied } from "@/lib/mcp/access";
import ConnectAISaker from "@/app/connect-ai/connect-ai-saker";
import { consentPreset } from "@/lib/connect-ai/permission-labels";
const READS = ["profile:read", "weight:read", "nutrition:read", "workouts:read", "planner:read", "recovery:read"];
const requestId = "r".repeat(43);
function decision(fields: [string, string][], origin = "https://saker.fit", accept?: string, cookie?: string) {
  return new Request("https://saker.fit/oauth/decision", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded", ...(accept ? { Accept: accept } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: new URLSearchParams(fields).toString(),
  });
}
describe("OAuth consent decision", () => {
  it("answers the consent page's fetch with JSON, so CSP form-action never blocks the return to the assistant", async () => {
    vi.clearAllMocks();
    state.mode = "saker";
    state.firstParty.mockResolvedValue({ owner: state.owner, token: "PRIVATE-primary-token" });
    state.emailStatus.mockResolvedValue({ verified: true, enforcement_required: false });
    state.available.mockResolvedValue([...READS]);
    state.approve.mockResolvedValue(new Response(null, { status: 303, headers: { Location: "https://chatgpt.com/cb?code=x" } }));
    const approved = await POST(decision([["request", requestId], ["decision", "approve"]], "https://saker.fit", "application/json"));
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ location: "https://chatgpt.com/cb?code=x" });
    state.approve.mockRejectedValueOnce(new RequestExpired());
    const expired = await POST(decision([["request", requestId], ["decision", "approve"]], "https://saker.fit", "application/json"));
    expect(expired.status).toBe(410);
    expect((await expired.json()).error).toMatch(/expired/);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    state.mode = "saker";
    state.firstParty.mockResolvedValue({ owner: state.owner, token: "PRIVATE-primary-token" });
    state.emailStatus.mockResolvedValue({ verified: true, enforcement_required: true });
    state.available.mockResolvedValue([...READS, "health:read", "planner:write"]);
    state.approve.mockResolvedValue(new Response(null, { status: 303, headers: { Location: "https://chatgpt.com/cb?code=x" } }));
    state.deny.mockResolvedValue(new Response(null, { status: 303, headers: { Location: "https://chatgpt.com/cb?error=access_denied" } }));
  });
  it("reads at most 4 KiB of the form, even when no Content-Length is sent (OP-AU-04)", async () => {
    const chunk = new TextEncoder().encode("permission=" + "x".repeat(1000) + "&");
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 64) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const chunked = new Request("https://saker.fit/oauth/decision", {
      method: "POST",
      headers: { Origin: "https://saker.fit", "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect(chunked.headers.get("content-length")).toBeNull();
    const response = await POST(chunked);
    expect(response.status).toBe(403);
    expect(pulled).toBeLessThan(10);
    expect(state.firstParty).not.toHaveBeenCalled();
    expect(state.approve).not.toHaveBeenCalled();
    // A small chunked form is still read.
    const small = new Request("https://saker.fit/oauth/decision", {
      method: "POST",
      headers: { Origin: "https://saker.fit", "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(new URLSearchParams([["request", requestId], ["decision", "approve"]]).toString()));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    expect((await POST(small)).status).toBe(200);
    expect(state.approve).toHaveBeenCalledTimes(1);
  });
  it("approves with the training reads plus only the offered opt-ins, creating the grant with the athlete's own session", async () => {
    const binding = "b".repeat(43);
    const cookie = requestBindingCookie({ origin: "https://saker.fit" } as ConnectConfig, requestId)!.name + "=" + binding;
    const response = await POST(decision([["request", requestId], ["decision", "approve"], ["permission", "planner:write"], ["permission", "workouts:write"], ["permission", "admin"]], undefined, undefined, "other=1; " + cookie));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://chatgpt.com/cb?code=x");
    const [, , grants, input] = state.approve.mock.calls[0];
    // The browser-binding cookie set by /oauth/authorize is passed through for the check.
    expect(input).toEqual({ requestId, owner: state.owner, permissions: [...READS, "planner:write"], binding });
    expect(response.headers.get("set-cookie")).toMatch(/^__Host-saker-oauth-[a-f0-9]{24}=; Path=\/; Max-Age=0/);
    state.manage.mockResolvedValueOnce({ id: "c24c3475-e53e-4f88-8408-63ab33a0ef97", permissions: READS, created_at: "now" });
    await grants.create(READS);
    expect(state.manage).toHaveBeenCalledWith(expect.anything(), "PRIVATE-primary-token", "POST", READS);
  });
  it("refuses cross-site posts and never creates a grant", async () => {
    const response = await POST(decision([["request", requestId], ["decision", "approve"]], "https://evil.example"));
    expect(response.status).toBe(403);
    expect(state.approve).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain("PRIVATE");
  });
  it("sends a signed-out athlete to Saker sign-in and back to the same consent request", async () => {
    state.firstParty.mockRejectedValueOnce(new AccessDenied(401));
    const response = await POST(decision([["request", requestId], ["decision", "approve"]]));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login?next=" + encodeURIComponent("/oauth/consent?request=" + requestId));
    expect(state.approve).not.toHaveBeenCalled();
  });
  it("denies, waits for email proof, and explains expired requests", async () => {
    expect((await POST(decision([["request", requestId], ["decision", "deny"]]))).headers.get("location")).toContain("error=access_denied");
    expect(state.deny).toHaveBeenCalled();
    state.emailStatus.mockResolvedValueOnce({ verified: false, enforcement_required: true });
    const gated = await POST(decision([["request", requestId], ["decision", "approve"]]));
    expect(gated.headers.get("location")).toBe("https://saker.fit/oauth/consent?request=" + requestId);
    expect(state.approve).not.toHaveBeenCalled();
    state.approve.mockRejectedValueOnce(new RequestExpired());
    expect((await POST(decision([["request", requestId], ["decision", "approve"]]))).status).toBe(410);
    state.approve.mockRejectedValueOnce(new Error("backend asleep"));
    expect((await POST(decision([["request", requestId], ["decision", "approve"]]))).headers.get("location")).toContain("error=unavailable");
  });
  it("is unavailable while Auth0 is still the advertised server", async () => {
    state.mode = "auth0";
    expect((await POST(decision([["request", requestId], ["decision", "approve"]]))).status).toBe(404);
    expect(state.approve).not.toHaveBeenCalled();
  });
});
describe("consent presets", () => {
  it("never pre-checks a write the assistant requested; read opt-ins follow the request", () => {
    const requested = ["profile:read", "health:read", "planner:write", "workouts:write", "nutrition:write"];
    for (const write of ["planner:write", "workouts:write", "nutrition:write", "weight:write", "recovery:write"])
      expect(consentPreset(write, requested)).toBe(false);
    expect(consentPreset("health:read", requested)).toBe(true);
    expect(consentPreset("health:read", ["profile:read"])).toBe(false);
    expect(consentPreset("health:read", [])).toBe(true);
    expect(consentPreset("planner:write", [])).toBe(false);
    expect(consentPreset("unknown:scope", ["unknown:scope"])).toBe(false);
  });
});
describe("Connect AI with a Saker sign-in", () => {
  afterEach(() => vi.unstubAllGlobals());
  const id = "c24c3475-e53e-4f88-8408-63ab33a0ef97";
  it("explains adding the URL in the assistant, with no separate login or link step", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ connections: [] })));
    render(<ConnectAISaker enabled endpoint="https://saker.fit/mcp" />);
    expect(screen.getByText("https://saker.fit/mcp")).toBeInTheDocument();
    expect(screen.getByText(/Sign in with your normal Saker account/)).toBeInTheDocument();
    expect(screen.queryByText(/AI connection identity/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Connect / })).not.toBeInTheDocument();
    await screen.findByText("No active AI connections.");
    fireEvent.click(screen.getByRole("radio", { name: /^Claude/ }));
    expect(screen.getByText(/Add custom connector/)).toBeInTheDocument();
  });
  it("lists connections and disconnects them", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ connections: [{ id, name: "ChatGPT", host: "chatgpt.com", status: "linked", permissions: READS, created_at: "2026-11-07" }] }))
      .mockResolvedValueOnce(Response.json({ revoked: true }))
      .mockResolvedValueOnce(Response.json({ connections: [] }));
    vi.stubGlobal("fetch", fetch);
    render(<ConnectAISaker enabled endpoint="https://saker.fit/mcp" />);
    await screen.findByText("chatgpt.com");
    expect(screen.getByText("Connected")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    await screen.findByText(/Disconnected. Further reads and changes are blocked./);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "disconnect", id });
    await waitFor(() => expect(screen.getByText("No active AI connections.")).toBeInTheDocument());
  });
  it("asks a signed-out visitor to sign in to see connections", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 401 })));
    render(<ConnectAISaker enabled endpoint="https://saker.fit/mcp" />);
    expect(await screen.findByRole("link", { name: "Sign in to Saker" })).toHaveAttribute("href", "/login?next=%2Fconnect-ai");
  });
});
