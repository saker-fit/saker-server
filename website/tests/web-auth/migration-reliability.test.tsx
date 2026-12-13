import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ owner: null as { id: string } | null, rpc: vi.fn(), parse: vi.fn() }));
vi.mock("@/builder/useAuth", () => ({ useAuth: () => ({ user: state.owner, loading: false, isConfigured: true, signOut: vi.fn(), signInWithEmail: vi.fn() }) }));
vi.mock("@/builder/supabaseClient", () => ({ supabase: { rpc: state.rpc } }));
vi.mock("@/lib/imports/parse-migration-file", () => ({ parseMigrationFile: state.parse }));
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
vi.mock("@/components/auth/SignedOutFlash", () => ({ default: () => null }));
vi.mock("@/components/auth/SignOutButton", () => ({ default: () => null }));
import MigratePage from "@/site-pages/MigratePage";

const rows = (count: number) => Array.from({ length: count }, (_, index) => ({
  log_date: "2026-04-20", meal_name: "Lunch", food_name: `Fixture meal ${index}`,
  calories: 400, protein_g: 20, carbs_g: 40, fat_g: 10, serving_size: "serving",
}));
const parsed = (count = 1) => ({ source: "macrofactor", rowCount: count, warnings: [], foodLogs: rows(count) });

function chooseFile(container: HTMLElement) {
  fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files: [new File(["fixture"], "fixture.csv", { type: "text/csv" })] } });
}

describe("migration account isolation and honest results", () => {
  beforeEach(() => {
    state.owner = null;
    state.parse.mockReset().mockResolvedValue(parsed());
    state.rpc.mockReset().mockImplementation(async (_name: string, args: any) => ({ data: { inserted: args.p_rows.length, duplicates: 0 }, error: null }));
  });

  it("preserves a guest preview for first sign-in and clears it on a later account switch", async () => {
    const view = render(<MigratePage />);
    chooseFile(view.container);
    await screen.findByText("1 rows detected");
    state.owner = { id: "owner-a" };
    view.rerender(<MigratePage />);
    expect(screen.getByText("fixture.csv")).toBeVisible();
    state.owner = { id: "owner-b" };
    view.rerender(<MigratePage />);
    await waitFor(() => expect(screen.queryByText("fixture.csv")).not.toBeInTheDocument());
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it("does not report complete success when a later atomic chunk fails", async () => {
    state.owner = { id: "owner-a" };
    state.parse.mockResolvedValue(parsed(501));
    state.rpc.mockResolvedValueOnce({ data: { inserted: 500, duplicates: 0 }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "dependency_unavailable" } });
    const view = render(<MigratePage />);
    chooseFile(view.container);
    await screen.findByText("501 rows detected");
    fireEvent.click(screen.getByRole("button", { name: /Import 1 file to Saker/ }));
    await screen.findByText(/Retry this file safely/);
    expect(screen.queryByText("All data imported successfully!")).not.toBeInTheDocument();
    expect(state.rpc).toHaveBeenCalledTimes(2);
    expect(state.rpc.mock.calls.every(([, args]) => args.p_expected_user_id === "owner-a")).toBe(true);
  });

  it("stops before the next write and ignores stale results after the owner changes", async () => {
    state.owner = { id: "owner-a" };
    state.parse.mockResolvedValue(parsed(501));
    let resolveRpc!: (value: unknown) => void;
    state.rpc.mockImplementationOnce(() => new Promise(resolve => { resolveRpc = resolve; }));
    const view = render(<MigratePage />);
    chooseFile(view.container);
    await screen.findByText("501 rows detected");
    fireEvent.click(screen.getByRole("button", { name: /Import 1 file to Saker/ }));
    await waitFor(() => expect(state.rpc).toHaveBeenCalledTimes(1));
    state.owner = { id: "owner-b" };
    view.rerender(<MigratePage />);
    resolveRpc({ data: { inserted: 500, duplicates: 0 }, error: null });
    await waitFor(() => expect(screen.queryByText("fixture.csv")).not.toBeInTheDocument());
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("All data imported successfully!")).not.toBeInTheDocument();
  });
});
