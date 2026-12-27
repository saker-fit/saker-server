import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const { update, forget, codeSignOut, verify, exchange, record, readPending, clearPending, getUser, setSession, verifierSignOut } = vi.hoisted(() => ({ update: vi.fn(), forget: vi.fn(), codeSignOut: vi.fn(), verify: vi.fn(), exchange: vi.fn(), record: vi.fn(), readPending: vi.fn(), clearPending: vi.fn(), getUser: vi.fn(), setSession: vi.fn(), verifierSignOut: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/pending-signup", () => ({ readPendingSignup: readPending, clearPendingSignup: clearPending }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getUser, setSession, exchangeCodeForSession: exchange, updateUser: update, signOut: codeSignOut } }), forgetSessionCookies: forget }));
vi.mock("@/lib/supabase/stateless", () => ({ createSupabaseStatelessClient: () => ({ auth: { verifyOtp: verify, updateUser: update, signOut: verifierSignOut } }) }));
vi.mock("@/lib/auth/email-ownership", () => ({ recordVerifiedEmailOwnership: record }));
import { GET, POST } from "@/app/auth/confirm/route";
const PASSWORD = "TypedPass12";
function confirmation(body: string, origin = "https://saker.fit") {
  return POST(new NextRequest("https://saker.fit/auth/confirm", { method: "POST", headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded", "Sec-Fetch-Site": "same-origin" }, body: body.includes("type=signup") && !body.includes("password=") ? `${body}&password=${PASSWORD}` : body }));
}
describe("mail confirmation", () => {
  const providerUser = { id: "provider-owner", email: "verified@example.invalid" };
  beforeEach(() => { update.mockReset().mockResolvedValue({ error: null }); forget.mockReset().mockResolvedValue(undefined); codeSignOut.mockReset().mockResolvedValue({ error: null }); verify.mockReset().mockResolvedValue({ data: {user:providerUser}, error: null }); exchange.mockReset().mockResolvedValue({ data: {user:providerUser}, error: null }); record.mockReset().mockResolvedValue(true); readPending.mockReset().mockResolvedValue(null); clearPending.mockReset().mockResolvedValue(undefined); getUser.mockReset().mockResolvedValue({ data: { user: null }, error: null }); setSession.mockReset().mockResolvedValue({ data: {}, error: null }); verifierSignOut.mockReset().mockResolvedValue({ error: null }); });
  const session = { access_token: "access", refresh_token: "refresh", user: providerUser };
  it("never switches a signed-in browser to the account a link was sent for", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "someone-else" } }, error: null });
    verify.mockResolvedValue({ data: { user: providerUser, session }, error: null });
    const response = await confirmation("token_hash=attacker&type=magiclink&next=%2Fdashboard");
    expect(setSession).not.toHaveBeenCalled();
    expect(verifierSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=other_account");
  });
  it("keeps the same account signed in when its own link is confirmed", async () => {
    getUser.mockResolvedValue({ data: { user: { id: providerUser.id } }, error: null });
    verify.mockResolvedValue({ data: { user: providerUser, session }, error: null });
    const response = await confirmation("token_hash=own&type=email&next=%2Fauth%2Fverify-email");
    expect(setSession).toHaveBeenCalledWith({ access_token: "access", refresh_token: "refresh" });
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/verify-email");
  });
  it("names the account before continuing when a link signs in a signed-out browser", async () => {
    verify.mockResolvedValue({ data: { user: providerUser, session }, error: null });
    const response = await confirmation("token_hash=link&type=magiclink&next=%2Fcalendar");
    expect(setSession).toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=signed_in&next=%2Fcalendar");
  });
  it("sets the typed password before a sign-up link signs anyone in", async () => {
    const order: string[] = [];
    verify.mockResolvedValue({ data: { user: providerUser, session }, error: null });
    update.mockImplementation(async (value: unknown) => { order.push("password"); expect(value).toEqual({ password: PASSWORD }); return { error: null }; });
    setSession.mockImplementation(async () => { order.push("session"); return { error: null }; });
    const response = await confirmation("token_hash=link&type=signup&next=%2Fdashboard");
    expect(order).toEqual(["password", "session"]);
    expect(response.headers.get("location")).not.toContain(PASSWORD);
  });
  it("does not spend a sign-up link without a usable password", async () => {
    const response = await confirmation("token_hash=link&type=signup&next=%2Fcalendar&password=short");
    expect(verify).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?token_hash=link&type=signup&next=%2Fcalendar&status=password");
  });
  it.each(["type=signup", "type=email"])("signs nobody in when a new account's password was not saved (%s)", async (type) => {
    verify.mockResolvedValue({ data: { user: { ...providerUser, email_confirmed_at: new Date().toISOString() }, session }, error: null });
    update.mockResolvedValue({ error: { status: 422, code: "weak_password" } });
    const response = await confirmation(`token_hash=link&${type}&next=%2Fdashboard`);
    expect(setSession).not.toHaveBeenCalled(); expect(record).not.toHaveBeenCalled();
    expect(verifierSignOut).toHaveBeenCalledWith({ scope: "local" });
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=password_failed");
  });
  it("applies the same to a code link for a sign-up from this browser", async () => {
    const user = { ...providerUser, email_confirmed_at: new Date().toISOString() };
    exchange.mockResolvedValue({ data: { user }, error: null });
    readPending.mockResolvedValue({ email: providerUser.email, sentAt: 1 });
    expect((await confirmation("code=single-use&next=%2Fdashboard")).headers.get("location")).toContain("status=password_failed");
    expect(codeSignOut).toHaveBeenCalled(); expect(forget).toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
    expect((await confirmation(`code=single-use&next=%2Fdashboard&password=${PASSWORD}`)).headers.get("location")).toBe("https://saker.fit/dashboard");
    expect(update).toHaveBeenCalledWith({ password: PASSWORD });
  });
  it("asks nothing of an account that was confirmed before", async () => {
    verify.mockResolvedValue({ data: { user: { ...providerUser, email_confirmed_at: "2026-01-01T00:00:00Z" }, session }, error: null });
    await confirmation("token_hash=link&type=magiclink");
    expect(update).not.toHaveBeenCalled(); expect(setSession).toHaveBeenCalled();
  });
  it("does not accept invite tokens", async () => {
    await confirmation("token_hash=opaque&type=invite");
    expect(verify).not.toHaveBeenCalled();
  });
  it("does not consume a one-use token when an email scanner or prefetch opens the link", async () => {
    const response = await GET(new NextRequest("https://saker.fit/auth/confirm?token_hash=opaque&type=signup"));
    expect(response.headers.get("location")).toContain("/auth/confirm-email?");
    expect(verify).not.toHaveBeenCalled(); expect(exchange).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
  it("verifies a token hash across devices and strips tokens from the resulting safe redirect", async () => {
    const response = await confirmation("token_hash=opaque&type=signup&next=%2Fconnect-ai");
    expect(verify).toHaveBeenCalledWith({ token_hash: "opaque", type: "signup" });
    expect(record).toHaveBeenCalledWith(providerUser);
    expect(response.headers.get("location")).toBe("https://saker.fit/connect-ai");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  });
  it("rejects recovery substitution and mixed credentials, and offers resend after expiry", async () => {
    await confirmation("token_hash=opaque&type=recovery");
    await confirmation("token_hash=opaque&type=signup&code=mixed");
    expect(verify).not.toHaveBeenCalled(); expect(exchange).not.toHaveBeenCalled();
    verify.mockResolvedValue({ error: { message: "expired" } });
    const response = await confirmation("token_hash=opaque&type=signup");
    expect(response.headers.get("location")).toContain("/auth/confirm-email?status=expired");
  });
  it("cannot redirect confirmation to an external URL", async () => {
    const response = await confirmation("token_hash=opaque&type=signup&next=%2F%2Fevil.example");
    expect(response.headers.get("location")).toBe("https://saker.fit/dashboard");
  });
  it("rejects cross-origin and oversized confirmation posts before verification", async () => {
    expect((await confirmation("token_hash=opaque&type=signup", "https://evil.example")).status).toBe(400);
    expect((await confirmation(`token_hash=${"x".repeat(17000)}&type=signup`)).status).toBe(400);
    expect(verify).not.toHaveBeenCalled(); expect(exchange).not.toHaveBeenCalled();
  });
  it("records ownership for the authoritative magic-link and code-exchange users only", async () => {
    await confirmation("token_hash=opaque&type=magiclink&next=%2Fauth%2Fverify-email");
    expect(record).toHaveBeenLastCalledWith(providerUser);
    const codeUser={id:"code-owner",email:"code@example.invalid"};
    exchange.mockResolvedValue({data:{user:codeUser},error:null});
    await confirmation("code=single-use&next=%2Fauth%2Fverify-email");
    expect(record).toHaveBeenLastCalledWith(codeUser);
  });
  it("keeps verification visibly incomplete and retryable after transient proof persistence failure", async () => {
    record.mockResolvedValue(false);
    const response=await confirmation("token_hash=opaque&type=email");
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/verify-email?status=retry");
  });
  it("does not issue a second proof when a one-use provider token is replayed",async()=>{
    verify.mockResolvedValueOnce({data:{user:providerUser},error:null}).mockResolvedValueOnce({data:{user:null},error:{message:"used"}});
    await confirmation("token_hash=one-use&type=email");
    const replay=await confirmation("token_hash=one-use&type=email");
    expect(record).toHaveBeenCalledTimes(1);expect(replay.headers.get("location")).toContain("status=expired");
  });
  it("tells someone who signed up in the app and used the email's fallback link that the email is confirmed", async () => {
    // The Confirm-signup template links to /auth/confirm?token_hash=...&type=signup with no next.
    const response = await confirmation("token_hash=app-signup&type=signup");
    expect(verify).toHaveBeenCalledWith({ token_hash: "app-signup", type: "signup" });
    expect(record).toHaveBeenCalledWith(providerUser);
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=confirmed");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(clearPending).not.toHaveBeenCalled();
  });
  it("shows the confirmed page for an app sign-up even when the ownership record could not be saved", async () => {
    record.mockResolvedValue(false);
    const response = await confirmation("token_hash=app-signup&type=signup");
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=confirmed");
  });
  it("continues a web sign-up from this browser to the site instead of the app message", async () => {
    readPending.mockResolvedValue({ email: "Verified@example.invalid", sentAt: 1 });
    const response = await confirmation("token_hash=web-signup&type=signup");
    expect(clearPending).toHaveBeenCalledOnce();
    expect(response.headers.get("location")).toBe("https://saker.fit/dashboard");
  });
  it("does not treat a different pending address as this sign-up", async () => {
    readPending.mockResolvedValue({ email: "someone-else@example.invalid", sentAt: 1 });
    const response = await confirmation("token_hash=app-signup&type=signup");
    expect(clearPending).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("status=confirmed");
  });
  it("accepts the Confirm email form post a no-referrer page sends with Origin: null, only when same-origin", async () => {
    const post = (headers: Record<string, string>) =>
      POST(new NextRequest("https://saker.fit/auth/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
        body: `token_hash=opaque&type=signup&next=%2Fdashboard&password=${PASSWORD}`,
      }));
    const accepted = await post({ Origin: "null", "Sec-Fetch-Site": "same-origin" });
    expect(accepted.headers.get("location")).toBe("https://saker.fit/dashboard");
    expect(verify).toHaveBeenCalledTimes(1);
    expect((await post({ Origin: "null", "Sec-Fetch-Site": "cross-site" })).status).toBe(400);
    expect((await post({ Origin: "null", "Sec-Fetch-Site": "same-site" })).status).toBe(400);
    expect((await post({ Origin: "null" })).status).toBe(400);
    expect((await post({ "Sec-Fetch-Site": "same-origin" })).status).toBe(400);
    expect(verify).toHaveBeenCalledTimes(1);
  });
  it("keeps an expired fallback link on the resend page", async () => {
    verify.mockResolvedValue({ data: { user: null }, error: { message: "expired" } });
    const response = await confirmation("token_hash=app-signup&type=signup");
    expect(response.headers.get("location")).toBe("https://saker.fit/auth/confirm-email?status=expired");
  });
});
