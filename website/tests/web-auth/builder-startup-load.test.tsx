import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BuilderPage from "@/builder/BuilderPage";
import { useBuilderStore } from "@/builder/store";

const authState = vi.hoisted(() => ({
  user: { id: "user-1", email: "user@example.com" } as null | { id: string; email: string },
  loading: false,
}));
const loadDevicePlanIntoBuilderMock = vi.hoisted(() => vi.fn());

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: React.ReactNode }) => children,
  DragOverlay: ({ children }: { children: React.ReactNode }) => children,
  PointerSensor: vi.fn(),
  MouseSensor: vi.fn(),
  TouchSensor: vi.fn(),
  KeyboardSensor: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn(() => []),
}));

vi.mock("@/builder/BuilderHeader", () => ({
  default: () => null,
}));

vi.mock("@/builder/BuilderSidebar", () => ({
  default: () => null,
}));

vi.mock("@/builder/BuilderCanvas", () => ({
  default: () => null,
}));

vi.mock("@/builder/SessionEditor", () => ({
  SessionEditor: () => null,
  AIModal: () => null,
}));

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: authState.user,
    loading: authState.loading,
    signOut: vi.fn(),
    authError: "",
    isConfigured: true,
    signInWithEmail: vi.fn(),
  }),
}));

vi.mock("@/builder/devicePlanImport", () => ({
  loadDevicePlanIntoBuilder: (...args: any[]) => loadDevicePlanIntoBuilderMock(...args),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("builder signed-in startup plan load", () => {
  beforeEach(() => {
    authState.user = { id: "user-1", email: "user@example.com" };
    authState.loading = false;
    loadDevicePlanIntoBuilderMock.mockReset();
    useBuilderStore.getState().reset();
  });

  it("attempts to load the active device plan and hides the baseline menu while loading", async () => {
    const pending = deferred<any>();
    loadDevicePlanIntoBuilderMock.mockReturnValue(pending.promise);

    render(<BuilderPage />);

    await waitFor(() => expect(loadDevicePlanIntoBuilderMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Loading your current Saker plan")).toBeInTheDocument();
    expect(screen.queryByText("Load a Saker Baseline Protocol")).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve({
        loadedPlan: {},
        importResult: { status: "success" },
      });
      await pending.promise;
    });
  });

  it("falls back to the baseline menu when startup load fails", async () => {
    loadDevicePlanIntoBuilderMock.mockRejectedValue(new Error("No active training plan found on your account."));

    render(<BuilderPage />);

    expect(await screen.findByText("Load a Saker Baseline Protocol")).toBeInTheDocument();
    expect(screen.getByText(/No active training plan found on your account/i)).toBeInTheDocument();
  });

  it("does not auto-load over an existing local plan", async () => {
    useBuilderStore.setState({
      name: "Local Plan",
      sessions: [
        {
          id: "session-1",
          date: "1",
          week: 1,
          phase: "Base",
          type: "run",
          duration: 30,
          exercise: "Run",
          protocol: "",
          notes: "",
        },
      ],
    });

    render(<BuilderPage />);

    expect(loadDevicePlanIntoBuilderMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Loading your current Saker plan")).not.toBeInTheDocument();
  });
});
