import { render, screen } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  owner: "01996600-0000-7000-8000-000000000001",
  connectionId: "c24c3475-e53e-4f88-8408-63ab33a0ef97",
  previewId: "d24c3475-e53e-4f88-8408-63ab33a0ef97",
  connection: vi.fn(), preview: vi.fn(), me: vi.fn(),
}));
vi.mock("@/lib/connect-ai/first-party", () => ({
  firstParty: async () => ({ owner: state.owner, token: "PRIVATE-primary-token" }),
}));
vi.mock("@/lib/connect-ai/runtime", () => ({
  apiOptions: () => ({}),
  getRuntime: () => ({
    config: { clients: [] },
    store: { connection: state.connection, preview: state.preview },
  }),
}));
vi.mock("@saker/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@saker/api-client")>()),
  SakerClient: class { me = state.me; },
}));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: () => { throw new Error("REDIRECT"); },
}));
import Page from "@/app/connect-ai/review/[id]/page";
const page = () => Page({
  params: Promise.resolve({ id: state.previewId }),
  searchParams: Promise.resolve({ connection: state.connectionId }),
});
describe("private plan-review failures", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.connection.mockResolvedValue({
      id: state.connectionId, owner: state.owner, revoked: false, permissions: ["planner:write", "weight:write", "weight:read"],
    });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["planner:write"] });
  });
  afterEach(() => vi.restoreAllMocks());
  it.each(["connection", "me", "preview"] as const)(
    "contains %s failures without forwarding private exceptions to framework logging",
    async (source) => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      state[source].mockRejectedValueOnce(Object.assign(
        new Error("PRIVATE upstream failure"),
        { payload: { credential: "PRIVATE-token", workout: "PRIVATE-workout" } },
      ));
      render(await page());
      expect(screen.getByText("This preview is temporarily unavailable")).toBeInTheDocument();
      expect(document.body.textContent).not.toContain("PRIVATE");
      expect(screen.queryByRole("button")).not.toBeInTheDocument();
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    },
  );
  it("denies another owner before requesting any backend data or preview", async () => {
    state.connection.mockResolvedValueOnce({
      id: state.connectionId, owner: "foreign-owner", revoked: false,
    });
    await expect(page()).rejects.toThrow("NOT_FOUND");
    expect(state.me).not.toHaveBeenCalled();
    expect(state.preview).not.toHaveBeenCalled();
  });
  it("renders a changeset preview only when consent and the live grant cover every domain", async () => {
    const changeset = {
      kind: "changeset", status: "preview", preview_id: state.previewId,
      expires_at: new Date(Date.now() + 600000).toISOString(), summary: "Log this morning's weigh-in",
      changes: [{ index: 0, domain: "weight", command: "log_weight", entity_type: "weight_entry", entity_id: null, expected_version: 0, before: null, after: { weight_kg: 80.4 } }],
    };
    state.preview.mockResolvedValue(changeset);
    state.me.mockResolvedValue({ id: state.owner, permissions: ["weight:write", "weight:read"] });
    render(await page());
    expect(screen.getByRole("heading", { name: "Review proposed changes" })).toBeInTheDocument();
    expect(screen.getByText("Log this morning's weigh-in")).toBeInTheDocument();
    expect(screen.getByText("80.4")).toBeInTheDocument();
    state.me.mockResolvedValue({ id: state.owner, permissions: ["weight:read"] });
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
  it("shows a proposed recipe as servings, ingredients and steps", async () => {
    state.connection.mockResolvedValue({
      id: state.connectionId, owner: state.owner, revoked: false, permissions: ["nutrition:write", "nutrition:read"],
    });
    state.me.mockResolvedValue({ id: state.owner, permissions: ["nutrition:write", "nutrition:read"] });
    state.preview.mockResolvedValue({
      kind: "changeset", status: "preview", preview_id: state.previewId,
      expires_at: new Date(Date.now() + 600000).toISOString(), summary: "Overnight oats",
      changes: [{
        index: 0, domain: "nutrition", command: "create_recipe", entity_type: "recipe",
        entity_id: "0199e200-0000-7000-8000-000000000301", expected_version: 0, before: null,
        after: {
          id: "0199e200-0000-7000-8000-000000000301", name: "Overnight oats", servings: 2,
          description: null, prep_time_minutes: 5, cook_time_minutes: null,
          instructions: "1. Mix oats and milk.\n\n2. Refrigerate overnight.",
          ingredients: [
            { food_name: "Rolled oats", calories: 3.8, protein_g: 0.13, carbs_g: 0.68, fat_g: 0.07, quantity: 100, quantity_unit: "g", brand: null },
            { food_name: "Milk", calories: 0.42, protein_g: 0.034, carbs_g: 0.05, fat_g: 0.01, quantity: 300, quantity_unit: "ml", brand: "Fairlife" },
          ],
        },
      }],
    });
    render(await page());
    expect(screen.getByTestId("recipe-review")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Overnight oats" })).toBeInTheDocument();
    // (380 + 126) kcal over 2 servings.
    expect(screen.getByText(/2 servings · 253 kcal per serving/)).toBeInTheDocument();
    expect(screen.getByText("Prep 5 min")).toBeInTheDocument();
    expect(screen.getByText("Ingredients (2)")).toBeInTheDocument();
    expect(screen.getByText("100 g Rolled oats · 380 kcal")).toBeInTheDocument();
    expect(screen.getByText("300 ml Milk (Fairlife) · 126 kcal")).toBeInTheDocument();
    expect(screen.getByText("2. Refrigerate overnight.")).toBeInTheDocument();
    expect(screen.queryByText("Current")).not.toBeInTheDocument();
  });
});
