import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const state = vi.hoisted(() => ({
  firstParty: vi.fn(), finish: vi.fn(), manage: vi.fn(), bind: vi.fn(), revoke: vi.fn(),
  connectionOrigin: undefined as string | undefined,
}));
vi.mock("@/lib/auth/email-ownership", () => ({ getEmailOwnershipStatus: async () => ({ verified: true, enforcement_required: true }) }));
vi.mock("@/lib/connect-ai/first-party", () => ({
  firstParty: state.firstParty, firstPartyEmailOwnership: async () => ({ verified: true, enforcement_required: true }), manageConnection: state.manage,
}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  getRuntime: () => ({
    config: { origin: "https://saker.fit", ...(state.connectionOrigin ? { connectionOrigin: state.connectionOrigin } : {}) },
    store: { bind: state.bind, revoke: state.revoke }, keys: vi.fn(),
  }),
}));
vi.mock("@/lib/connect-ai/identity", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/connect-ai/identity")>(),
  finishLinkIdentity: state.finish,
}));
import { LinkStateUnavailable, IdentityEmailVerificationRequired } from "@/lib/connect-ai/identity";
import { linkCookieName } from "@/lib/connect-ai/link-cookie";
import { GET } from "@/app/connect-ai/callback/route";
const linkState = "a".repeat(43);
const request = () => new NextRequest("https://saker.fit/connect-ai/callback?state=" + linkState + "&code=PRIVATE-code", {
  headers: { Cookie: linkCookieName(linkState) + "=" + linkState },
});
beforeEach(() => {
  vi.clearAllMocks();
  state.connectionOrigin = undefined;
  state.firstParty.mockResolvedValue({ owner: "owner", token: "PRIVATE-primary" });
  state.finish.mockResolvedValue({ identity: "PRIVATE-external", clientId: "client", permissions: ["profile:read"] });
  state.manage.mockResolvedValue({ id: "c24c3475-e53e-4f88-8408-63ab33a0ef97", permissions: ["profile:read"] });
  state.bind.mockResolvedValue(true);
});
describe("account-link callback recovery", () => {
  it("requires verified external email before creating or binding a connection", async () => {
    state.finish.mockRejectedValueOnce(new IdentityEmailVerificationRequired());
    const response = await GET(request());
    expect(response.headers.get("location")).toContain("status=identity_email_unverified");
    expect(state.manage).not.toHaveBeenCalled();
    expect(state.bind).not.toHaveBeenCalled();
  });
  it("finishes an app-host callback with host-only cookies and no primary session transfer", async () => {
    state.connectionOrigin = "https://app.saker.fit";
    const response = await GET(new NextRequest("https://app.saker.fit/connect-ai/callback?state=" + linkState + "&code=test", { headers: { Cookie: `${linkCookieName(linkState)}=${linkState}` } }));
    expect(state.finish.mock.calls[0][2]).toMatchObject({ owner: "owner", cookieState: linkState, callbackOrigin: "https://app.saker.fit" });
    expect(response.headers.get("location")).toBe("https://app.saker.fit/connect-ai?status=connected&client=client");
    expect(response.cookies.get(linkCookieName(linkState)!)?.domain).toBeUndefined();
  });
  it("accepts the matching legacy site cookie during rollout but never clears a different legacy attempt", async () => {
    state.connectionOrigin = "https://app.saker.fit";
    const response = await GET(new NextRequest("https://saker.fit/connect-ai/callback?state=" + linkState + "&code=test", { headers: { Cookie: `__Host-saker-ai-link=${linkState}` } }));
    expect(state.finish.mock.calls[0][2]).toMatchObject({ cookieState: linkState, callbackOrigin: "https://saker.fit" });
    expect(response.cookies.get("__Host-saker-ai-link")?.value).toBe("");
    expect(response.headers.get("location")).toContain("https://app.saker.fit/connect-ai?");
  });
  it("keeps parallel flow cookies independent and clears only the returned flow", async () => {
    const second = "b".repeat(43);
    const response = await GET(new NextRequest("https://saker.fit/connect-ai/callback?state=" + linkState + "&code=test", {
      headers: { Cookie: `${linkCookieName(linkState)}=${linkState}; ${linkCookieName(second)}=${second}` },
    }));
    expect(state.finish.mock.calls[0][2].cookieState).toBe(linkState);
    expect(response.cookies.get(linkCookieName(linkState)!)?.value).toBe("");
    expect(response.cookies.get(linkCookieName(second)!)).toBeUndefined();
    const later = await GET(new NextRequest("https://saker.fit/connect-ai/callback?state=" + second + "&code=test", { headers: { Cookie: `${linkCookieName(second)}=${second}` } }));
    expect(state.finish.mock.calls[1][2].cookieState).toBe(second);
    expect(later.headers.get("location")).toContain("status=connected");
  });
  it("explains a sign-in service refusal with a fixed reason and never forwards its text", async () => {
    const refused = (error: string, description: string) => GET(new NextRequest(
      "https://saker.fit/connect-ai/callback?state=" + linkState + "&error=" + error + "&error_description=" + encodeURIComponent(description),
      { headers: { Cookie: linkCookieName(linkState) + "=" + linkState } },
    ));
    const api = await refused("access_denied", 'Client "PRIVATE-client" is not authorized to access resource server "https://saker.fit/mcp".');
    expect(api.headers.get("location")).toBe("https://saker.fit/connect-ai?status=provider_refused&reason=api_access");
    expect(api.cookies.get(linkCookieName(linkState)!)?.value).toBe("");
    const cancelled = await refused("access_denied", "User did not authorize the request");
    expect(cancelled.headers.get("location")).toContain("reason=access_denied");
    const odd = await refused("PRIVATE<script>", "PRIVATE detail");
    expect(odd.headers.get("location")).toBe("https://saker.fit/connect-ai?status=provider_refused&reason=other");
    expect(state.finish).not.toHaveBeenCalled();
    expect(state.manage).not.toHaveBeenCalled();
    expect(state.bind).not.toHaveBeenCalled();
  });
  it("sends expired or consumed link state to a restart message without creating a grant", async () => {
    state.finish.mockRejectedValueOnce(new LinkStateUnavailable());
    const response = await GET(request());
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://saker.fit/connect-ai?status=link_expired");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.cookies.get(linkCookieName(linkState)!)?.value).toBe("");
    expect(state.manage).not.toHaveBeenCalled();
    expect(state.bind).not.toHaveBeenCalled();
  });
  it("keeps other provider failures private and denies the grant", async () => {
    state.finish.mockRejectedValueOnce(new Error("PRIVATE-provider-payload"));
    const response = await GET(request());
    expect(response.headers.get("location")).toBe("https://saker.fit/connect-ai?status=link_unavailable");
    expect(JSON.stringify([...response.headers])).not.toContain("PRIVATE");
    expect(await response.text()).not.toContain("PRIVATE");
    expect(state.manage).not.toHaveBeenCalled();
  });
  it("still creates and binds a valid owner-authorized connection", async () => {
    const response = await GET(request());
    expect(response.headers.get("location")).toBe("https://saker.fit/connect-ai?status=connected&client=client");
    expect(state.manage).toHaveBeenCalledWith({ origin: "https://saker.fit" }, "PRIVATE-primary", "POST", ["profile:read"]);
    expect(state.bind).toHaveBeenCalledOnce();
    expect(state.revoke).not.toHaveBeenCalled();
    expect(JSON.stringify([...response.headers])).not.toContain("PRIVATE");
  });
});
