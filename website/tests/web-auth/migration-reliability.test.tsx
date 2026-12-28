import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ owner: null as { id: string } | null, rpc: vi.fn(), parse: vi.fn(), from: vi.fn(), signIn: vi.fn() }));
vi.mock("@/builder/useAuth", () => ({ useAuth: () => ({ user: state.owner, loading: false, isConfigured: true, signOut: vi.fn(), signInWithEmail: state.signIn }) }));
vi.mock("@/builder/supabaseClient", () => ({ supabase: { rpc: state.rpc, from: state.from } }));
vi.mock("@/lib/imports/parse-migration-file", () => ({ parseMigrationFile: state.parse }));
vi.mock("next/link", () => ({ default: ({ href, children, ...props }: any) => <a href={href} {...props}>{children}</a> }));
vi.mock("@/components/auth/SignedOutFlash", () => ({ default: () => null }));
vi.mock("@/components/auth/TurnstileWidget", () => ({ default: ({ onToken }: any) => <button type="button" onClick={() => onToken("security-token")}>security check</button> }));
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

  it("signs in with the security check, as the Builder does", async () => {
    state.signIn.mockReset().mockResolvedValue({});
    render(<MigratePage />);
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Email"), { target: { value: "athlete@saker.fit" } });
    fireEvent.change(dialog.getByLabelText("Password"), { target: { value: "secret" } });
    fireEvent.click(dialog.getByRole("button", { name: "security check" }));
    fireEvent.click(dialog.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(state.signIn).toHaveBeenCalledWith("athlete@saker.fit", "secret", "security-token"));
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

  it("waits for the weight unit, then adds weigh-ins only for days without one", async () => {
    state.owner = { id: "owner-a" };
    state.parse.mockResolvedValue({
      source: "myfitnesspal", rowCount: 2, warnings: [], needsWeightUnit: true,
      weights: [{ date: "2026-03-01", time: null, value: 100, unit: "lb" }, { date: "2026-03-02", time: null, value: 100, unit: "lb" }],
    });
    const insert = vi.fn(async (_rows: any[]) => ({ error: null }));
    state.from.mockImplementation((table: string) => {
      const chain: any = { insert };
      for (const name of ["select", "eq", "gte", "lt", "order", "limit"]) chain[name] = () => chain;
      chain.then = (resolve: any) => resolve({ data: table === "user_profiles" ? [{ timezone: "America/New_York" }] : [{ id: 1, logged_at: "2026-03-01T15:00:00Z" }], error: null });
      return chain;
    });
    const view = render(<MigratePage />);
    chooseFile(view.container);
    expect(await screen.findByRole("button", { name: /Choose the weight unit/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Kilograms" }));
    fireEvent.click(screen.getByRole("button", { name: /Import 1 file to Saker/ }));
    await screen.findByText("All data imported successfully!");
    expect(insert.mock.calls).toEqual([[[
      { user_id: "owner-a", weight_kg: 100, logged_at: "2026-03-02T13:00:00.000Z", log_source: "myfitnesspal_import" },
    ]]]);
    expect(screen.getByText(/1 entry was already in Saker/)).toBeVisible();
  });

  it("says plainly when the server cannot import food yet", async () => {
    state.owner = { id: "owner-a" };
    state.parse.mockResolvedValue({
      source: "cronometer", rowCount: 1, warnings: [], weights: [],
      nutrition: [{ log_date: "2026-03-01", log_time: "12:00", food_name: "Egg", calories: 70, protein_g: 6, carbs_g: 0, fat_g: 5 }],
    });
    state.from.mockImplementation(() => {
      const chain: any = {};
      for (const name of ["select", "eq", "limit"]) chain[name] = () => chain;
      chain.then = (resolve: any) => resolve({ data: [{ timezone: "UTC" }], error: null });
      return chain;
    });
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    const view = render(<MigratePage />);
    chooseFile(view.container);
    await screen.findByText("1 rows detected");
    fireEvent.click(screen.getByRole("button", { name: /Import 1 file to Saker/ }));
    await screen.findByText(/can't import food from this app yet/);
    expect(state.rpc).toHaveBeenCalledWith("import_nutrition_logs", expect.objectContaining({ p_expected_user_id: "owner-a", p_source: "cronometer" }));
    expect(screen.queryByText("All data imported successfully!")).not.toBeInTheDocument();
  });
});
