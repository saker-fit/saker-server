import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  signOutMock,
  signInWithPasswordMock,
  getUserMock,
  onAuthStateChangeMock,
  setWorkspaceOwnerMock,
  unsubscribeMock,
} = vi.hoisted(() => ({
  signOutMock: vi.fn(),
  signInWithPasswordMock: vi.fn(),
  getUserMock: vi.fn(),
  onAuthStateChangeMock: vi.fn(),
  setWorkspaceOwnerMock: vi.fn(),
  unsubscribeMock: vi.fn(),
}));

vi.mock("@/lib/supabase/env", () => ({
  getSupabaseBrowserEnvError: () => null,
  hasSupabaseBrowserEnv: () => true,
}));

vi.mock("@/builder/store", () => ({
  useBuilderStore: {
    getState: () => ({
      setWorkspaceOwner: setWorkspaceOwnerMock,
    }),
  },
}));

vi.mock("@/builder/supabaseClient", () => ({
  supabase: {
    auth: {
      getUser: getUserMock,
      onAuthStateChange: onAuthStateChangeMock,
      signInWithPassword: signInWithPasswordMock,
      signOut: signOutMock,
    },
  },
}));

import { useAuth } from "@/builder/useAuth";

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

describe("useAuth", () => {
  beforeEach(() => {
    signOutMock.mockReset();
    signOutMock.mockResolvedValue({ error: null });
    signInWithPasswordMock.mockReset();
    getUserMock.mockReset();
    getUserMock.mockResolvedValue({
      data: { user: null },
    });
    onAuthStateChangeMock.mockReset();
    onAuthStateChangeMock.mockReturnValue({
      data: {
        subscription: {
          unsubscribe: unsubscribeMock,
        },
      },
    });
    setWorkspaceOwnerMock.mockReset();
    unsubscribeMock.mockReset();
  });

  it("uses a normal Supabase user as the Builder account user", async () => {
    const user = makeUser();
    getUserMock.mockResolvedValue({
      data: { user },
    });

    const { result } = renderHook(() => useAuth());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.user).toEqual(user);
  });

  it("ignores anonymous Supabase users for Builder account auth", async () => {
    getUserMock.mockResolvedValue({
      data: {
        user: makeUser({
            email: undefined,
            is_anonymous: true,
            app_metadata: { provider: "anonymous" },
          }),
      },
    });

    const { result } = renderHook(() => useAuth());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.user).toBeNull();
  });

  it('keeps the workspace on a transient session verification failure',async()=>{
    getUserMock.mockResolvedValue({data:{user:null},error:new Error('offline')});
    const {result}=renderHook(()=>useAuth());
    await waitFor(()=>expect(result.current.loading).toBe(false));
    expect(setWorkspaceOwnerMock).not.toHaveBeenCalled();
    expect(result.current.authError).toMatch(/could not be verified/);
  });
  it("uses local scope when signing out from the website", async () => {
    const { result } = renderHook(() => useAuth());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    const response = await result.current.signOut();

    expect(signOutMock).toHaveBeenCalledWith({ scope: "local" });
    expect(setWorkspaceOwnerMock).toHaveBeenLastCalledWith(null);
    expect(response).toEqual({ error: null });
  });
  it('treats the actual SDK missing-session error as an authoritative guest',async()=>{
    getUserMock.mockResolvedValue({data:{user:null},error:{name:'AuthSessionMissingError',status:400}});
    const {result}=renderHook(()=>useAuth());await waitFor(()=>expect(result.current.loading).toBe(false));
    expect(result.current.authError).toBeNull();expect(result.current.user).toBeNull();expect(setWorkspaceOwnerMock).toHaveBeenLastCalledWith(null);
  });
  it('reports rejected network verification without clearing the workspace',async()=>{
    getUserMock.mockRejectedValue(new Error('network failed'));
    const {result}=renderHook(()=>useAuth());await waitFor(()=>expect(result.current.loading).toBe(false));
    expect(result.current.authError).toMatch(/could not be verified/);expect(setWorkspaceOwnerMock).not.toHaveBeenCalled();
  });
  it('returns a safe retry result when password sign-in rejects',async()=>{
    signInWithPasswordMock.mockRejectedValue(new Error('private provider details'));
    const {result}=renderHook(()=>useAuth());await waitFor(()=>expect(result.current.loading).toBe(false));
    await expect(result.current.signInWithEmail('athlete@saker.fit','secret')).resolves.toEqual({error:'Sign in could not be completed. Check your connection and try again.'});
  });

});
