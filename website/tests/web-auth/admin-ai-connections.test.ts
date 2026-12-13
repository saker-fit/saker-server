import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/connect-ai/runtime", () => ({ getRuntime: () => null }));

import { loadAccountAiConnections } from "@/lib/admin/ai-connections";

const ADA = "11111111-1111-4111-8111-111111111111";

const admin = (answer: { data: unknown; error: unknown }) => {
  const calls: Array<[string, unknown]> = [];
  return { calls, client: { rpc: async (name: string, args: unknown) => (calls.push([name, args]), answer) } };
};

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  permissions: ["profile:read", "planner:read"],
  created_at: "2026-11-01T00:00:00Z",
  revoked_at: null,
  ...extra,
});

describe("AI connections on the account page", () => {
  it("says the read is not available yet when the database lacks the function", async () => {
    const { client } = admin({ data: null, error: { code: "PGRST202", message: "not found" } });
    expect(await loadAccountAiConnections(client, ADA, null)).toEqual({ state: "missing" });
  });

  it("calls a failed or malformed read unavailable, not empty", async () => {
    expect(await loadAccountAiConnections(admin({ data: null, error: { message: "boom" } }).client, ADA, null)).toEqual({ state: "unavailable" });
    expect(await loadAccountAiConnections(admin({ data: { rows: [] }, error: null }).client, ADA, null)).toEqual({ state: "unavailable" });
  });

  it("looks up only the listed ids, and takes a name only from this account's own record", async () => {
    const { client, calls } = admin({
      data: { items: [row("c1"), row("c2"), row("c3", { revoked_at: "2026-11-10T00:00:00Z" }), row("c4")] },
      error: null,
    });
    const lookedUp: string[] = [];
    const store = {
      connection: async (id: string) => {
        lookedUp.push(id);
        if (id === "c1") return { owner: ADA, revoked: false, clientName: "Claude", clientHost: "claude.ai" };
        if (id === "c2") return { owner: "someone-else", revoked: false, clientName: "Not theirs", clientHost: "evil.example" };
        if (id === "c4") return { owner: ADA, revoked: false, pendingUntil: 1_900_000_000 };
        return null;
      },
      verifiedAt: async (id: string) => (id === "c1" ? "2026-11-15T10:00:00.000Z" : null),
    };

    const result = await loadAccountAiConnections(client, ADA, store);

    expect(calls).toEqual([["admin_account_ai_connections", { p_user: ADA }]]);
    // The revoked one is not looked up at all.
    expect(lookedUp.sort()).toEqual(["c1", "c2", "c4"]);
    expect(result).toMatchObject({
      state: "ready",
      storeReadable: true,
      items: [
        { id: "c1", clientName: "Claude", clientHost: "claude.ai", status: "connected", usedInLastHour: true },
        { id: "c2", clientName: null, clientHost: null, status: "connected", usedInLastHour: false },
        { id: "c3", status: "revoked", usedInLastHour: null },
        { id: "c4", clientName: null, status: "waiting" },
      ],
    });
  });

  it("still lists connections when the store cannot be read, and says so", async () => {
    const { client } = admin({ data: { items: [row("c1")] }, error: null });
    const store = { connection: async () => { throw new Error("redis down"); }, verifiedAt: async () => null };
    expect(await loadAccountAiConnections(client, ADA, store)).toMatchObject({
      state: "ready",
      storeReadable: false,
      items: [{ id: "c1", clientName: null, usedInLastHour: null, status: "connected" }],
    });
  });
});
