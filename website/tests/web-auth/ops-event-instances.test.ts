import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  updated: [] as Array<{ row: Record<string, unknown>; id: unknown }>,
  officialEvent: null as null | { sport_key: string },
  mutations: 0,
}));

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const INSTANCE_ID = "22222222-2222-4222-8222-222222222222";

vi.mock("@/lib/admin/mutate", () => ({
  // The real helper journals the mutation; here only the callback matters.
  runAdminMutation: async (options: { mutate: (input: { supabase: unknown; adminUserId: string }) => Promise<{ result: unknown }> }) => {
    state.mutations += 1;
    const supabase = {
      from(table: string) {
        if (table === "official_events") {
          const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: state.officialEvent, error: null }) };
          return query;
        }
        if (table !== "event_instances") throw new Error("Unexpected table " + table);
        return {
          insert(row: Record<string, unknown>) {
            state.inserted.push(row);
            return { select: () => ({ single: async () => ({ data: { id: INSTANCE_ID }, error: null }) }) };
          },
          update(row: Record<string, unknown>) {
            return {
              eq(_column: string, id: unknown) {
                state.updated.push({ row, id });
                return { select: () => ({ single: async () => ({ data: { id }, error: null }) }) };
              },
            };
          },
        };
      },
    };
    return (await options.mutate({ supabase, adminUserId: "admin-1" })).result;
  },
}));

import { createEventInstanceAction, updateEventInstanceAction } from "@/app/ops/instances/actions";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ name: "Spring 10K", date: "2027-04-10", visibility: "unlisted", status: "draft", ...values })) {
    data.set(key, value);
  }
  return data;
}

describe("/ops event instances", () => {
  beforeEach(() => {
    state.inserted = [];
    state.updated = [];
    state.officialEvent = null;
    state.mutations = 0;
  });

  it("creates an instance with the sport and the creating admin, which the database requires", async () => {
    await createEventInstanceAction(form({ sport_key: "run_10k", location_string: "  " }));
    expect(state.inserted).toEqual([
      {
        official_event_id: null,
        name: "Spring 10K",
        sport_key: "run_10k",
        date: "2027-04-10",
        location_string: null,
        visibility: "unlisted",
        status: "draft",
        duplicate_of_event_instance_id: null,
        created_by_user_id: "admin-1",
      },
    ]);
  });

  it("takes the sport from a linked official event, whatever the form said", async () => {
    state.officialEvent = { sport_key: "hyrox_open" };
    await createEventInstanceAction(form({ sport_key: "run_10k", official_event_id: EVENT_ID }));
    expect(state.inserted[0]).toMatchObject({ official_event_id: EVENT_ID, sport_key: "hyrox_open", created_by_user_id: "admin-1" });
  });

  it("refuses to start without a sport, and when the linked event does not exist", async () => {
    await expect(createEventInstanceAction(form({}))).rejects.toThrow();
    await expect(createEventInstanceAction(form({ sport_key: "Not A Key!" }))).rejects.toThrow();
    // Validation fails before any audited mutation begins.
    expect(state.mutations).toBe(0);

    await expect(createEventInstanceAction(form({ sport_key: "run_10k", official_event_id: EVENT_ID }))).rejects.toThrow(
      "The linked official event was not found.",
    );
    expect(state.inserted).toEqual([]);
  });

  it("keeps the sport on an update and does not change who created the instance", async () => {
    await updateEventInstanceAction(form({ id: INSTANCE_ID, sport_key: "cycling", status: "published" }));
    expect(state.updated).toHaveLength(1);
    expect(state.updated[0].id).toBe(INSTANCE_ID);
    expect(state.updated[0].row).toMatchObject({ sport_key: "cycling", status: "published" });
    expect(state.updated[0].row).not.toHaveProperty("created_by_user_id");
  });
});
