import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
const { createClient } = vi.hoisted(() => ({ createClient: vi.fn() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: createClient }));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseUrl: () => "https://project.supabase.co", getSupabaseAnonKey: () => "public-test-key" }));
import { updateSession } from "@/lib/supabase/server";

describe("same-request session refresh", () => {
  beforeEach(() => createClient.mockReset());
  it("forwards refreshed cookies through a rewrite without losing security headers or earlier cookie batches", async () => {
    createClient.mockImplementation((_url, _key, options) => ({ auth: { getUser: async () => {
      options.cookies.setAll([{ name: "sb-session", value: "fresh", options: { path: "/", secure: true } }]);
      options.cookies.setAll([{ name: "sb-extra", value: "rotated", options: { path: "/" } }]);
      return { data: { user: { id: "owner" } }, error: null };
    } } }));
    const request = new NextRequest("https://app.saker.fit/", { headers: { cookie: "sb-session=old; preference=dark" } });
    const forwarded = new Headers(request.headers);
    forwarded.set("x-nonce", "nonce"); forwarded.set("x-saker-current-path", "/");
    const response = await updateSession(request, forwarded, (headers) => NextResponse.rewrite(new URL("/dashboard", request.url), { request: { headers } }));
    expect(response.headers.get("x-middleware-request-cookie")).toContain("sb-session=fresh");
    expect(response.headers.get("x-middleware-request-cookie")).toContain("preference=dark");
    expect(response.headers.get("x-middleware-request-x-nonce")).toBe("nonce");
    expect(response.cookies.get("sb-session")?.value).toBe("fresh");
    expect(response.cookies.get("sb-extra")?.value).toBe("rotated");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });
});
