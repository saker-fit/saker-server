import { afterEach, describe, expect, it, vi } from "vitest";

import { selfHostedForwardedFor, selfHostedVisitor } from "@/lib/security/self-hosted-visitor";

const chain = (value: string) => new Headers({ "x-forwarded-for": value });

describe("visitor address on a self-hosted server", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });

  it("ignores the header everywhere else", () => {
    expect(selfHostedVisitor(chain("203.0.113.9"), false)).toBeNull();
    expect(selfHostedForwardedFor(chain("203.0.113.9"), false)).toBeNull();
  });

  it("takes the nearest address that is not one of the server's own hops", () => {
    expect(selfHostedVisitor(chain("198.51.100.1, 203.0.113.9, 172.18.0.5, 127.0.0.1"), true)).toBe("203.0.113.9");
    expect(selfHostedVisitor(chain("192.168.1.4, 127.0.0.1"), true)).toBeNull();
    expect(selfHostedVisitor(chain("192.168.1.4"), true)).toBe("192.168.1.4");
    expect(selfHostedVisitor(chain("not-an-address"), true)).toBeNull();
    expect(selfHostedVisitor(new Headers(), true)).toBeNull();
  });

  it("counts an IPv6 network, not each of its addresses", () => {
    const one = selfHostedVisitor(chain("2001:db8:1:2::1"), true);
    expect(one).toBe("2001:db8:1:2::/64");
    expect(selfHostedVisitor(chain("2001:DB8:1:2:ffff:1:2:3"), true)).toBe(one);
    expect(selfHostedVisitor(chain("2001:db8:1:3::1"), true)).not.toBe(one);
  });

  it.each([["true", "203.0.113.9, 127.0.0.1"], ["", null]])("passes it to the sign-in service only there (%s)", async (flag, expected) => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_SELF_HOSTED", flag);
    vi.resetModules();
    const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", sent);
    const { createAuthFetch } = await import("@/lib/supabase/auth-fetch");
    await createAuthFetch(() => chain("203.0.113.9, 127.0.0.1")).fetch("https://fit.example.com/auth/v1/token?grant_type=password", { headers: { apikey: "k" } });
    const headers = new Headers(sent.mock.calls[0][1].headers);
    expect(headers.get("x-forwarded-for")).toBe(expected);
    expect(headers.get("apikey")).toBe("k");
  });

  it.each([
    ["true", "http://127.0.0.1:8000", "http://127.0.0.1:8000/auth/v1/user?a=b"],
    ["true", "", "https://fit.example.com/auth/v1/user?a=b"],
    ["", "http://127.0.0.1:8000", "https://fit.example.com/auth/v1/user?a=b"],
  ])("calls the server's own gateway when it is told where it is (%s, %s)", async (flag, internal, expected) => {
    vi.stubEnv("NEXT_PUBLIC_SAKER_SELF_HOSTED", flag);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fit.example.com");
    vi.stubEnv("SAKER_INTERNAL_ORIGIN", internal);
    vi.resetModules();
    const sent = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", sent);
    const { createAuthFetch } = await import("@/lib/supabase/auth-fetch");
    const authFetch = createAuthFetch(() => chain("203.0.113.9")).fetch;
    await authFetch("https://fit.example.com/auth/v1/user?a=b");
    await authFetch("https://elsewhere.example/auth/v1/user");
    expect(sent.mock.calls.map(([url]) => url)).toEqual([expected, "https://elsewhere.example/auth/v1/user"]);
  });
});
