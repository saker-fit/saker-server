import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  enabled: true,
  config: {
    apiOrigin: "https://saker.fit",
    apiBase: "https://api.saker.fit/api/v1",
    instanceId: "c24c3475-e53e-4f88-8408-63ab33a0ef97",
    primaryIssuer: "https://primary.example/auth/v1",
  },
}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  getRuntime: () => state.enabled ? { config: state.config } : null,
  apiOptions: (c: typeof state.config) => ({
    origin: c.apiOrigin, expectedApiBaseUri: c.apiBase,
    expectedInstanceId: c.instanceId, expectedAuthIssuer: c.primaryIssuer,
    timeoutMilliseconds: 5000,
  }),
}));
import { GET } from "@/app/.well-known/saker/route";
const document = () => ({
  discovery_version: 1, instance_id: state.config.instanceId,
  canonical_origin: state.config.apiOrigin, api_base_uri: state.config.apiBase,
  supported_api_versions: [1], auth_issuer: state.config.primaryIssuer,
  capabilities: ["profile_read_v1", "planner_changes_v1"], minimum_client_version: 1,
});
const request = () => new Request("https://saker.fit/.well-known/saker?url=https://attacker.example", {
  headers: { Authorization: "Bearer PRIVATE", Cookie: "PRIVATE" },
});
beforeEach(() => { state.enabled = true; });
afterEach(() => vi.unstubAllGlobals());
describe("canonical Saker API discovery", () => {
  it("serves pinned live metadata without redirecting, credentials, or unknown upstream fields", async () => {
    const fetch = vi.fn().mockImplementation(async () =>
      Response.json({ ...document(), private_internal: "PRIVATE" }));
    vi.stubGlobal("fetch", fetch);
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(document());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.saker.fit/.well-known/saker", "https://api.saker.fit/api/v1/instance",
    ]);
    for (const [, init] of fetch.mock.calls) {
      expect(init.headers).toEqual({ Accept: "application/json" });
      expect(init.redirect).toBe("error");
      expect(init.credentials).toBe("omit");
    }
  });
  it("fails closed without configuration and makes no upstream call", async () => {
    state.enabled = false;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect((await GET(request())).status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["instance_id", "d24c3475-e53e-4f88-8408-63ab33a0ef97"],
    ["canonical_origin", "https://attacker.example"],
    ["api_base_uri", "https://attacker.example/api/v1"],
    ["auth_issuer", "https://attacker.example/auth/v1"],
  ])("rejects a mismatched %s without publishing untrusted metadata", async (key, value) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      Response.json({ ...document(), [key]: value })));
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("attacker");
  });
  it("verifies the API instance independently of canonical discovery", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json(document()))
      .mockResolvedValueOnce(Response.json({ ...document(), capabilities: [] })));
    expect((await GET(request())).status).toBe(503);
  });
  it("bounds metadata and suppresses private upstream failures", async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error("PRIVATE upstream failure"))
      .mockResolvedValueOnce(Response.json({ ...document(), internal: "PRIVATE".repeat(5000) }));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 2; i++) {
      const response = await GET(request());
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("PRIVATE");
    }
  });
});
