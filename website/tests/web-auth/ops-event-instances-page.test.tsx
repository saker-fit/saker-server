import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminPage: vi.fn(async () => ({ id: "admin-1" })) }));
vi.mock("@/app/ops/instances/actions", () => ({
  archiveDuplicateInstanceAction: vi.fn(),
  createEventInstanceAction: vi.fn(),
  updateEventInstanceAction: vi.fn(),
}));
vi.mock("@/app/ops/_components/form-state", () => ({
  default: ({ idleLabel }: { idleLabel: string }) => <button type="submit">{idleLabel}</button>,
}));
vi.mock("@/lib/admin/queries", () => ({
  getSportTypes: vi.fn(async () => [
    { key: "run_10k", display_name: "10K Run" },
    { key: "hyrox_open", display_name: "Hyrox Open" },
  ]),
  getOfficialEventOptions: vi.fn(async () => [{ id: EVENT_ID, name: "City Hyrox", sport_key: "hyrox_open" }]),
  getOfficialEventById: vi.fn(async (id: string | null) => (id ? { id, name: "City Hyrox", sport_key: "hyrox_open" } : null)),
  getEventInstances: vi.fn(async () => [
    { id: "22222222-2222-4222-8222-222222222222", official_event_id: null, name: "Spring 10K", sport_key: "run_10k", date: "2027-04-10", location_string: null, visibility: "unlisted", status: "draft", duplicate_of_event_instance_id: null },
  ]),
}));

import AdminInstancesPage from "@/app/ops/instances/page";

it("asks for a sport when creating an instance, prefilled from the chosen official event", async () => {
  render(await AdminInstancesPage({ searchParams: Promise.resolve({ official_event_id: EVENT_ID }) }));

  const createForm = screen.getByRole("button", { name: "Create instance" }).closest("form") as HTMLFormElement;
  const sport = within(createForm).getByLabelText("Sport") as HTMLSelectElement;
  expect(sport).toBeRequired();
  expect(sport.value).toBe("hyrox_open");
  expect(within(sport).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose a sport", "10K Run", "Hyrox Open"]);

  // An existing instance shows its sport and keeps it when saved.
  const editForm = screen.getByRole("button", { name: "Save changes" }).closest("form") as HTMLFormElement;
  expect((within(editForm).getByLabelText("Sport") as HTMLSelectElement).value).toBe("run_10k");
  expect(screen.getByText("draft · unlisted · 2027-04-10 · 10K Run")).toBeInTheDocument();
});

it("leaves the sport empty when no official event is chosen, so one must be picked", async () => {
  render(await AdminInstancesPage({ searchParams: Promise.resolve({}) }));
  const createForm = screen.getByRole("button", { name: "Create instance" }).closest("form") as HTMLFormElement;
  expect((within(createForm).getByLabelText("Sport") as HTMLSelectElement).value).toBe("");
});

it("keeps a switched-off sport selectable on an existing instance, but does not offer it for new ones", async () => {
  const { getEventInstances } = await import("@/lib/admin/queries");
  vi.mocked(getEventInstances).mockResolvedValueOnce([
    { id: "33333333-3333-4333-8333-333333333333", official_event_id: null, name: "Old race", sport_key: "retired_sport", date: "2025-04-10", location_string: null, visibility: "unlisted", status: "published", duplicate_of_event_instance_id: null },
  ] as never);
  render(await AdminInstancesPage({ searchParams: Promise.resolve({}) }));
  const editForm = screen.getByRole("button", { name: "Save changes" }).closest("form") as HTMLFormElement;
  const sport = within(editForm).getByLabelText("Sport") as HTMLSelectElement;
  // Its own sport is still the selected value, so saving another field does not force a new sport.
  expect(sport.value).toBe("retired_sport");
  expect(within(sport).getByRole("option", { name: "retired_sport (no longer offered)" })).toBeInTheDocument();
  const createForm = screen.getByRole("button", { name: "Create instance" }).closest("form") as HTMLFormElement;
  expect(within(within(createForm).getByLabelText("Sport")).queryByRole("option", { name: /retired_sport/ })).toBeNull();
});
