import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
}));

const { redirectMock } = vi.hoisted(() => ({
  redirectMock: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: redirectMock,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: getUserMock,
    },
  }),
}));

import { getSessionUser, requireUser } from "@/lib/auth/session";

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    email: "athlete@saker.fit",
    app_metadata: { provider: "email" },
    user_metadata: {},
    aud: "authenticated",
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("getSessionUser", () => {
  beforeEach(() => {
    getUserMock.mockReset();
    redirectMock.mockClear();
  });

  it("returns a normal Saker account user", async () => {
    const user = makeUser();
    getUserMock.mockResolvedValue({ data: { user } });

    await expect(getSessionUser()).resolves.toEqual(user);
  });

  it("treats anonymous Supabase users as signed out", async () => {
    getUserMock.mockResolvedValue({
      data: {
        user: makeUser({
          email: undefined,
          is_anonymous: true,
          app_metadata: { provider: "anonymous" },
        }),
      },
    });

    await expect(getSessionUser()).resolves.toBeNull();
  });

  it("redirects signed-out platform users to login with the current path", async () => {
    getUserMock.mockResolvedValue({ data: { user: null } });

    await expect(requireUser("/settings")).rejects.toThrow("redirect:/login?next=%2Fsettings");
    expect(redirectMock).toHaveBeenCalledWith("/login?next=%2Fsettings");
  });
});

describe("session authentication failures", () => {
  beforeEach(() => {
    getUserMock.mockReset();
    redirectMock.mockClear();
  });

  it.each([
    { name: "AuthSessionMissingError", status: 400 },
    { code: "bad_jwt", status: 403 },
    { code: "session_not_found", status: 401 },
    { code: "user_not_found", status: 404 },
  ])("treats missing or invalid sessions as guests", async (error) => {
    getUserMock.mockResolvedValue({ data: { user: null }, error });
    await expect(getSessionUser()).resolves.toBeNull();
  });

  it.each([
    { status: 503, message: "private provider details" },
    { status: 429, message: "private provider details" },
    { status: 0, name: "AuthRetryableFetchError", message: "private provider details" },
    { status: 400, code: "unknown_failure", message: "private provider details" },
  ])("does not treat a provider outage as a guest or trust its returned user", async (error) => {
    getUserMock.mockResolvedValue({ data: { user: makeUser() }, error });
    await expect(getSessionUser()).rejects.toMatchObject({
      code: "auth_dependency_unavailable",
      retryable: true,
      message: "Sign-in is temporarily unavailable. Try again shortly.",
    });
    await expect(requireUser("/settings")).rejects.toThrow("temporarily unavailable");
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it("sanitizes rejected getUser calls instead of redirecting to login", async () => {
    getUserMock.mockRejectedValue(new Error("private token in failure"));
    await expect(getSessionUser()).rejects.toMatchObject({
      retryable: true,
      message: "Sign-in is temporarily unavailable. Try again shortly.",
    });
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
