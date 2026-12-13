import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BuilderSidebar from "@/builder/BuilderSidebar";
import { useBuilderStore } from "@/builder/store";

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: () => {},
    isDragging: false,
  }),
}));

vi.mock("@/builder/useAuth", () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    signInWithEmail: vi.fn(),
    signOut: vi.fn(),
    authError: null,
    isConfigured: false,
  }),
}));

vi.mock("@/builder/useTemplateLibrary", () => ({
  useTemplateLibrary: () => ({
    templates: [
      {
        id: "template:recovery.mobility",
        label: "Mobility Reset",
        icon: "Waves",
        color: "#8B5CF6",
        description: "10-20 min hips, ankles, t-spine, and shoulders.",
        templateKind: "recovery",
        genericWorkoutType: "mobility",
        templateType: "mobility",
        origin: "system",
        lifecycleState: "active",
        visibilityState: "visible",
        canEditDefaults: true,
        contentType: "protocol_v1",
        contentSubtype: "mobility",
        defaults: {
          genericWorkoutType: "mobility",
          type: "Recovery: Mobility",
          phase: "Recovery",
          duration: 15,
          exercise: "Mobility Reset",
          protocol: "Warmup: 5 min easy movement\nWork: 10 min mobility flow",
          notes: "10-20 min hips, ankles, t-spine, and shoulders.",
          sessionTypeKey: "recovery.mobility",
          sessionTypeLabel: "Recovery: Mobility",
        },
      },
    ],
    loading: false,
    refresh: vi.fn(),
  }),
}));

describe("builder sidebar template type editor", () => {
  afterEach(() => {
    useBuilderStore.getState().reset();
  });

  it("uses generic type options and keeps the recovery template type selected", () => {
    render(<BuilderSidebar />);

    expect(screen.getByText("Mobility Reset")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("Edit defaults"));

    const typeSelect = screen.getByRole("combobox");
    expect(typeSelect).toHaveValue("mobility");
    expect(screen.getByRole("option", { name: "Mobility" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Strength" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Recovery: Mobility" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Strength: Full Body" })).not.toBeInTheDocument();
  });

  it("keeps templates available as icon-only controls when collapsed", () => {
    render(<BuilderSidebar />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse builder toolbox" }));

    expect(screen.getByRole("button", { name: "Expand builder toolbox" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add or drag Mobility Reset template to selected day or Day 1" })).toBeInTheDocument();
    expect(screen.queryByText("Mobility Reset")).not.toBeInTheDocument();
    expect(screen.queryByText("Recovery Templates")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Add or drag Mobility Reset template to selected day or Day 1"}));
    expect(useBuilderStore.getState().sessions).toHaveLength(1);
  });

  it("keeps saved routines available as icon-only controls when collapsed", () => {
    useBuilderStore.setState({
      savedRoutines: [
        {
          id: "routine-1",
          name: "Push Day",
          color: "#EF4444",
          type: "strength",
          duration: 45,
          exercises: [],
          notes: "",
        },
      ],
    });

    render(<BuilderSidebar />);

    fireEvent.click(screen.getByRole("button", { name: "Collapse builder toolbox" }));

    expect(screen.getByRole("button", { name: "Add or drag Push Day routine to selected day or Day 1" })).toBeInTheDocument();
    expect(screen.queryByText("Push Day")).not.toBeInTheDocument();
    expect(screen.queryByText("My Routines")).not.toBeInTheDocument();
  });
});
