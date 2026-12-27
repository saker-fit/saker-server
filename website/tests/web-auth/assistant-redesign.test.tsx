import React from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import Markdown from "@/app/(platform)/assistant/_components/markdown";
import {
  clearThreads,
  deleteThread,
  listThreads,
  loadThread,
  saveThread,
  setThreadPersistence,
  threadTitle,
  type AssistantThread,
} from "@/lib/assistant/thread-store";
import { builderContextPrompt } from "@/builder/BuilderAssistantDrawer";
import { useBuilderStore } from "@/builder/store";

describe("assistant Markdown replies", () => {
  it("renders headings, emphasis, lists, tables and code as elements", () => {
    render(
      <Markdown
        text={[
          "## This week",
          "You did **4 sessions** and *one* rest day. Use `RPE 7`.",
          "",
          "- Squat 5x5",
          "- Bench 3x8",
          "",
          "1. Warm up",
          "2. Lift",
          "",
          "| Day | Load |",
          "| --- | --- |",
          "| Mon | High |",
        ].join("\n")}
      />,
    );

    expect(screen.getByRole("heading", { name: "This week" })).toBeInTheDocument();
    expect(screen.getByText("4 sessions").tagName).toBe("STRONG");
    expect(screen.getByText("one").tagName).toBe("EM");
    expect(screen.getByText("RPE 7").tagName).toBe("CODE");
    expect(screen.getAllByRole("list")).toHaveLength(2);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "High" })).toBeInTheDocument();
  });

  it("never renders model HTML and links only to https", () => {
    const { container } = render(
      <Markdown text={'<img src=x onerror=alert(1)> <script>alert(1)</script> [safe](https://saker.fit/help) [bad](javascript:alert(1))'} />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("https://saker.fit/help");
    expect(links[0].getAttribute("rel")).toContain("noopener");
  });

  it("shows where a link to another site goes", () => {
    const { container } = render(
      <Markdown text="[Help](https://saker.fit/help) [saker.fit](https://saker.fit@evil.example/?d=1) [x](https://saker.fit.evil.example/) [bad](https://[/)" />,
    );
    expect([...container.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Help",
      "saker.fit (evil.example)",
      "x (saker.fit.evil.example)",
    ]);
    expect(container.textContent).toContain("[bad](https://[/)");
  });

  it("keeps spaced asterisks as text instead of italics", () => {
    const { container } = render(<Markdown text="Do 3 * 10 reps * 2 sets, then *rest*." />);
    expect(container.textContent).toBe("Do 3 * 10 reps * 2 sets, then rest.");
    expect(container.querySelectorAll("em")).toHaveLength(1);
  });
});

describe("saved assistant chats", () => {
  const owner = "user-1";
  const thread = (id: string, updatedAt: string, text = "How was my week?"): AssistantThread => ({
    id,
    title: threadTitle([{ id: 1, kind: "user", text }]),
    updatedAt,
    entries: [
      { id: 1, kind: "user", text },
      { id: 2, kind: "tool", label: "Reading workouts", state: "running" },
    ],
    history: [{ role: "user", text }],
    domains: ["training"],
  });

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    setThreadPersistence(true);
  });
  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("keeps chats for this tab only unless the key is remembered on this device", () => {
    setThreadPersistence(false);
    saveThread(owner, thread("tab", "2026-11-01T10:00:00.000Z"));
    expect(window.localStorage.length).toBe(0);
    expect(listThreads(owner).map((summary) => summary.id)).toEqual(["tab"]);
  });

  it("removes chats kept on this device when remember is turned off", () => {
    saveThread(owner, thread("kept", "2026-11-01T10:00:00.000Z"));
    saveThread("someone-else", thread("other", "2026-11-01T10:00:00.000Z"));
    expect(window.localStorage.length).toBe(2);

    setThreadPersistence(false, owner);
    expect(listThreads(owner)).toEqual([]);
    setThreadPersistence(true);
    expect(listThreads(owner)).toEqual([]);
    expect(listThreads("someone-else")).toHaveLength(1);
  });

  it("deletes all chats under either storage choice", () => {
    saveThread(owner, thread("device", "2026-11-01T10:00:00.000Z"));
    setThreadPersistence(false);
    saveThread(owner, thread("tab", "2026-11-01T10:00:00.000Z"));
    clearThreads(owner);
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it("keeps chats per account, newest first, and never resumes a running tool", () => {
    saveThread(owner, thread("a", "2026-11-01T10:00:00.000Z"));
    saveThread(owner, thread("b", "2026-11-02T10:00:00.000Z", "Plan my deload week please"));
    saveThread("someone-else", thread("c", "2026-11-03T10:00:00.000Z"));

    expect(listThreads(owner).map((summary) => summary.id)).toEqual(["b", "a"]);
    expect(listThreads(owner)[0].title).toBe("Plan my deload week please");
    const loaded = loadThread(owner, "a");
    expect(loaded?.entries[1]).toMatchObject({ kind: "tool", state: "error" });

    deleteThread(owner, "a");
    expect(listThreads(owner).map((summary) => summary.id)).toEqual(["b"]);
    clearThreads(owner);
    expect(listThreads(owner)).toEqual([]);
    expect(listThreads("someone-else")).toHaveLength(1);
  });

  it("caps the number of saved chats", () => {
    for (let index = 0; index < 25; index += 1) {
      saveThread(owner, thread("t" + index, new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString()));
    }
    const ids = listThreads(owner).map((summary) => summary.id);
    expect(ids).toHaveLength(20);
    expect(ids[0]).toBe("t24");
  });

  it("titles a chat from its first message", () => {
    expect(threadTitle([])).toBe("New chat");
    expect(threadTitle([{ id: 1, kind: "user", text: "x".repeat(80) }])).toHaveLength(58);
  });
});

describe("Builder assistant context", () => {
  it("tells the model about the saved plan, selection and unsaved edits", () => {
    useBuilderStore.setState({
      name: "Spring Build",
      weekCount: 4,
      loadedDeviceProgramId: 42,
      planStartDate: "2026-11-02",
      selectedDays: ["9", "3"],
      selectedSessionId: null,
    } as never);

    const clean = builderContextPrompt(false);
    expect(clean).toContain('"Spring Build" (program 42), 4 week(s)');
    expect(clean).toContain("Selected plan days: 3, 9");
    expect(clean).toContain("matches the plan saved in Saker");

    const dirty = builderContextPrompt(true);
    expect(dirty).toContain("unsaved local edits");
  });
});
