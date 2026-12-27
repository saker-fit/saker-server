import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ApprovalCard, { flatten } from "@/app/(platform)/assistant/_components/approval-card";
import { AssistantRouteError, applyApprovedPreview, fetchAvailableTools } from "@/lib/assistant/tools-client";
import type { ApprovalCard as Card } from "@/lib/assistant/types";

const PREVIEW_ID = "0195f000-0000-7000-8000-000000000123";
const card: Card = {
  kind: "plan",
  preview_id: PREVIEW_ID,
  expires_at: "2026-11-07T00:15:00Z",
  summary: "1 training plan change",
  changes: [
    {
      title: "Move workout: Easy run",
      before: { id: "x", name: "Easy run", scheduled_date: "2026-11-08", duration_minutes: 40 },
      after: { id: "x", name: "Easy run", scheduled_date: "2026-11-09", duration_minutes: 40 },
    },
  ],
};
const receipt = { status: "applied" as const, preview_id: PREVIEW_ID, duplicate: false, change_count: 1 };
const beforeExpiry = () => Date.parse("2026-11-07T00:00:00Z");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("approval cards", () => {
  it("shows the summary and before/after per change", () => {
    render(<ApprovalCard card={card} onApply={vi.fn()} now={beforeExpiry} />);
    const region = screen.getByRole("region", { name: "1 training plan change" });
    expect(within(region).getByRole("heading", { name: "Move workout: Easy run" })).toBeInTheDocument();
    const dateRow = within(region).getByText("scheduled date").closest("li")!;
    expect(dateRow).toHaveTextContent("Changed");
    expect(dateRow).toHaveTextContent("Before: 2026-11-08");
    expect(dateRow).toHaveTextContent("After: 2026-11-09");
    expect(within(region).getByText("duration minutes").closest("li")).not.toHaveTextContent("Changed");
    // Internal IDs are not shown.
    expect(within(region).queryByText(/^id$/)).toBeNull();
  });

  it("applies only when Approve is tapped and shows the result", async () => {
    const onApply = vi.fn(async () => receipt);
    const onResolved = vi.fn();
    render(<ApprovalCard card={card} onApply={onApply} onResolved={onResolved} now={beforeExpiry} />);
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Applied. Your Saker data is updated."));
    expect(onApply).toHaveBeenCalledExactlyOnceWith("plan", PREVIEW_ID);
    expect(onResolved).toHaveBeenCalledWith(card, { status: "applied", receipt });
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  });

  it("declines without calling apply", () => {
    const onApply = vi.fn();
    const onResolved = vi.fn();
    render(<ApprovalCard card={card} onApply={onApply} onResolved={onResolved} now={beforeExpiry} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onResolved).toHaveBeenCalledWith(card, { status: "declined" });
    expect(screen.getByRole("status")).toHaveTextContent("Declined. Nothing was changed.");
  });

  it("explains a conflict and allows another try", async () => {
    const onApply = vi
      .fn()
      .mockRejectedValueOnce(new AssistantRouteError("conflict", "This changed since the preview. Nothing was overwritten."))
      .mockResolvedValueOnce(receipt);
    render(<ApprovalCard card={card} onApply={onApply} now={beforeExpiry} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Nothing was overwritten."));
    fireEvent.click(screen.getByRole("button", { name: "Try approving again" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Applied."));
  });

  it("disables approval once the preview expires", () => {
    const onApply = vi.fn();
    render(<ApprovalCard card={card} onApply={onApply} now={() => Date.parse("2026-11-07T01:00:00Z")} />);
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("This preview expired.");
  });

  it("marks created and removed records", () => {
    render(
      <ApprovalCard
        card={{ ...card, changes: [{ title: "Water: create entry", before: null, after: { ml: 500 } }, { title: "Remove workout", before: { name: "Old" }, after: null }] }}
        onApply={vi.fn()}
        now={beforeExpiry}
      />,
    );
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Removed")).toBeInTheDocument();
  });

  it("puts changed fields first and can show every field and long value", () => {
    const before = Object.fromEntries(Array.from({ length: 200 }, (_, index) => ["field " + index, "old"]));
    const note = "x".repeat(5000) + " end of note";
    const after = { ...before, "field 150": note, "field 199": "new" };
    const { rerender } = render(<ApprovalCard card={{ ...card, changes: [{ title: "Edit", before, after }] }} onApply={vi.fn()} now={beforeExpiry} />);
    const rows = screen.getAllByText(/^field /);
    expect(rows).toHaveLength(80);
    expect(rows[0]).toHaveTextContent("field 150");
    expect(rows[1]).toHaveTextContent("field 199");
    expect(rows[0].closest("li")).toHaveTextContent("end of note");
    fireEvent.click(screen.getByRole("button", { name: "Show all 200 fields" }));
    expect(screen.getAllByText(/^field /)).toHaveLength(200);

    // More changes than fit: the button says how many are waiting.
    rerender(<ApprovalCard key="new" card={{ ...card, changes: [{ title: "Add", before: null, after }] }} onApply={vi.fn()} now={beforeExpiry} />);
    expect(screen.getByRole("button", { name: "Show all 200 fields (120 more changes)" })).toBeInTheDocument();
  });

  it("shows values nested deeper than the rows go", () => {
    expect([...flatten({ a: { b: { c: { d: { e: { note: "deep" } } } } } }).values()]).toEqual(['{"note":"deep"}']);
  });

  it("flattens nested records into readable paths", () => {
    expect([...flatten({ exercises: [{ name: "Squat", sets: [{ target_reps: 5 }] }], notes: null })]).toEqual([
      ["exercises › #1 › name", "Squat"],
      ["exercises › #1 › sets › #1 › target reps", "5"],
      ["notes", "—"],
    ]);
  });
});

describe("tools client", () => {
  it("retries while Saker is waking, then succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: "waking", message: "waking" } }), { status: 503 }))
      .mockResolvedValueOnce(new Response("<html>", { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, receipt }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const onWaking = vi.fn();
    const sleep = vi.fn(async () => {});
    await expect(applyApprovedPreview("plan", PREVIEW_ID, { onWaking, sleep })).resolves.toEqual(receipt);
    expect(onWaking.mock.calls).toEqual([[1], [2]]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/assistant/tools");
    expect(JSON.parse(String(init.body))).toEqual({ action: "apply", kind: "plan", preview_id: PREVIEW_ID });
  });

  it("gives up after the retry budget and does not retry other errors", async () => {
    const waking = () => new Response(JSON.stringify({ ok: false, error: { code: "waking", message: "Still waking" } }), { status: 503 });
    vi.stubGlobal("fetch", vi.fn(async () => waking()));
    await expect(fetchAvailableTools({ sleep: async () => {}, delays: [1, 1] })).rejects.toMatchObject({ code: "waking" });
    const conflict = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { code: "conflict", message: "changed" } }), { status: 409 }));
    vi.stubGlobal("fetch", conflict);
    await expect(applyApprovedPreview("changes", PREVIEW_ID, { sleep: async () => {} })).rejects.toMatchObject({ code: "conflict" });
    expect(conflict).toHaveBeenCalledTimes(1);
  });
});
