import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BuilderPage from "@/builder/BuilderPage";
import { useBuilderStore } from "@/builder/store";
import type { Session } from "@/builder/types";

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
  default: ({ onPlanSaved }: { onPlanSaved?: () => void }) => (
    <button type="button" onClick={onPlanSaved}>
      Mark plan saved
    </button>
  ),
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

vi.mock("@/builder/PremadeTemplatesSection", () => ({
  default: () => null,
}));

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    signOut: vi.fn(),
    authError: "",
    isConfigured: true,
    signInWithEmail: vi.fn(),
  }),
}));

vi.mock("@/builder/devicePlanImport", () => ({
  loadDevicePlanIntoBuilder: vi.fn(),
}));

function dispatchBeforeUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

const buildSession = (overrides?: Partial<Session>): Session => ({
  id: "session-1",
  date: "1",
  week: 1,
  phase: "Base",
  type: "run",
  duration: 30,
  exercise: "Easy Run",
  protocol: "Work: 30:00 @ Z2",
  notes: "",
  ...overrides,
});

describe("builder unsaved close warning", () => {
  beforeEach(() => {
    useBuilderStore.getState().reset();
  });

  it("does not warn before closing an unchanged empty builder", () => {
    render(<BuilderPage />);

    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("does not warn before closing an unchanged loaded builder", () => {
    useBuilderStore.setState({
      name: "Loaded Plan",
      sessions: [buildSession()],
    });

    render(<BuilderPage />);

    expect(dispatchBeforeUnload()).toBe(false);
  });

  it("warns after edits and clears the warning when the plan is saved", async () => {
    render(<BuilderPage />);

    act(() => {
      useBuilderStore.getState().setName("Edited Plan");
    });

    await waitFor(() => expect(dispatchBeforeUnload()).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "Mark plan saved" }));

    await waitFor(() => expect(dispatchBeforeUnload()).toBe(false));
  });
});
