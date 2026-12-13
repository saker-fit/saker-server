import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  checkRateLimit: vi.fn(),
  build: vi.fn(),
  password: vi.fn(),
}));
vi.mock("@/lib/auth/password-check", () => ({ checkPasswordWithoutSession: mocks.password }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/lib/auth/saker-account", () => ({ getSakerAccountUser: (user: unknown) => user ?? null }));
vi.mock("@/lib/security/rate-limit", () => ({
  RATE_LIMITS: { dataExport: { name: "data-export", limit: 2, windowSeconds: 60 } },
  checkRateLimit: mocks.checkRateLimit,
}));
vi.mock("@/lib/data-export/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data-export/service")>()),
  buildFullDataExport: mocks.build,
}));

import { POST } from "@/app/api/account/data-export/route";

const sameSite = { origin: "https://app.saker.fit", "sec-fetch-site": "same-origin", "content-type": "application/json" };
const request = (headers: Record<string, string> = sameSite, body: unknown = { password: "current", captchaToken: "t" }) =>
  new Request("https://app.saker.fit/api/account/data-export", { method: "POST", headers, body: JSON.stringify(body) });

const document = (complete: boolean) => ({
  format: "saker-data-export",
  format_version: 1,
  exported_at: "2026-11-15T00:00:00.000Z",
  account_id: "me",
  complete,
  tables: [{ table: "weight_logs", status: complete ? "complete" : "failed", rows: [] }],
  not_included: [],
});

describe("POST /api/account/data-export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUser.mockResolvedValue({ data: { user: { id: "me", email: "me@example.invalid" } } });
    mocks.password.mockResolvedValue("ok");
    mocks.checkRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
    mocks.build.mockResolvedValue(document(true));
  });

  it("refuses a request from another site before reading anything", async () => {
    const response = await POST(request({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    expect(response.status).toBe(403);
    expect(mocks.build).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(request())).status).toBe(401);
    expect(mocks.build).not.toHaveBeenCalled();
  });

  it("exports only the signed-in account, as a private download", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.build).toHaveBeenCalledWith(expect.objectContaining({ userId: "me" }));
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Disposition")).toMatch(/attachment; filename="saker-data-\d{4}-\d{2}-\d{2}\.json"/);
    expect(response.headers.get("X-Saker-Export-Status")).toBe("complete");
    expect(JSON.parse(await response.text()).account_id).toBe("me");
  });

  it("says when the export is partial", async () => {
    mocks.build.mockResolvedValue(document(false));
    expect((await POST(request())).headers.get("X-Saker-Export-Status")).toBe("partial");
  });

  it("limits how often the export runs", async () => {
    mocks.checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("30");
    expect(mocks.build).not.toHaveBeenCalled();
  });

  it("needs the current password for every export", async () => {
    expect((await POST(request(sameSite, {}))).status).toBe(400);
    mocks.password.mockResolvedValue("wrong");
    expect((await POST(request())).status).toBe(403);
    mocks.password.mockResolvedValue("captcha");
    expect((await POST(request())).status).toBe(400);
    expect(mocks.build).not.toHaveBeenCalled();
    mocks.password.mockResolvedValue("ok");
    expect((await POST(request())).status).toBe(200);
    expect(mocks.password).toHaveBeenLastCalledWith({ userId: "me", email: "me@example.invalid", password: "current", captchaToken: "t" });
  });
  it("refuses an oversized body without reading all of it or checking the password", async () => {
    mocks.password.mockResolvedValue("ok");
    const big = new Request("https://app.saker.fit/api/account/data-export", {
      method: "POST",
      headers: sameSite,
      body: JSON.stringify({ password: "current", padding: "x".repeat(9000) }),
    });
    expect((await POST(big)).status).toBe(400);
    expect(mocks.password).not.toHaveBeenCalled();
    expect(mocks.build).not.toHaveBeenCalled();
  });
});
