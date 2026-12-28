import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSupabaseBrowserClient, createSupabaseRecoveryClient, forgetRecoverySession } from "@/lib/supabase/browser";

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseUrl: () => "https://project.example.invalid",
  getSupabaseAnonKey: () => "anon",
}));

const user = { id: "owner-a", email: "me@example.invalid", aud: "authenticated" };
const claims = Buffer.from(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
const tokens = { access_token: `${Buffer.from("{}").toString("base64url")}.${claims}.c2ln`, refresh_token: "r" };

describe("the session of a password reset", () => {
  const requests: { url: string; body: string }[] = [];

  beforeEach(() => {
    requests.length = 0;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      requests.push({ url: String(url), body: String(init?.body ?? "") });
      const session = { ...tokens, token_type: "bearer", expires_in: 3600, user };
      return Response.json(String(url).includes("/token") ? session : String(url).includes("/recover") ? {} : user);
    });
  });
  afterEach(() => {
    forgetRecoverySession();
    vi.unstubAllGlobals();
  });

  it("stays out of the website's cookies and ends when forgotten", async () => {
    const recovery = createSupabaseRecoveryClient();
    expect((await recovery.auth.setSession(tokens)).data.session?.user.id).toBe("owner-a");
    expect((await recovery.auth.getSession()).data.session?.access_token).toBe(tokens.access_token);
    expect(document.cookie).toBe("");
    expect((await createSupabaseBrowserClient({ isSingleton: false }).auth.getSession()).data.session).toBeNull();

    // Another page view in this tab goes on with it.
    expect((await createSupabaseRecoveryClient().auth.getSession()).data.session?.user.id).toBe("owner-a");
    forgetRecoverySession();
    expect((await createSupabaseRecoveryClient().auth.getSession()).data.session).toBeNull();
  });

  it("redeems a `code` link in the browser that asked for it", async () => {
    await createSupabaseBrowserClient({ isSingleton: false }).auth.resetPasswordForEmail("me@example.invalid");
    expect(document.cookie).toContain("-auth-token-code-verifier=");
    const { data } = await createSupabaseRecoveryClient().auth.exchangeCodeForSession("link-code");
    expect(data.session?.user.id).toBe("owner-a");
    const exchange = requests.find(({ url }) => url.includes("grant_type=pkce"));
    expect(JSON.parse(exchange!.body).code_verifier).toMatch(/^[0-9a-f]{100,}$/);
    expect(document.cookie).not.toMatch(/-auth-token=/);
  });
});
