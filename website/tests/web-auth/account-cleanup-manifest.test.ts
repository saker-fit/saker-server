import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const cleanup = vi.hoisted(() => vi.fn());
const available = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/lib/connect-ai/account-cleanup", () => ({ cleanupConnectAiAccount: cleanup, connectAiCleanupAvailable: available }));
import { cleanupAccountAi } from "@/lib/account-deletion/cleanup-ai";

const page = (values: Record<string, unknown> = {}) => ({
  data: { user_id: "owner-a", request_id: "request-a", connection_ids: ["connection-a"],
    preview_connections: [{ connection_id: "connection-a", preview_id: "preview-a" }], next_cursor: null, ...values },
  error: null,
});
describe("durable deletion manifest boundary", () => {
  beforeEach(() => cleanup.mockReset().mockResolvedValue(undefined));
  it("requires every manifest page to match the exact owner and durable request before touching Redis", async () => {
    const rpc = vi.fn().mockResolvedValueOnce(page({ next_cursor: "cursor-1" }))
      .mockResolvedValueOnce(page({ user_id: "owner-b" }));
    await expect(cleanupAccountAi({ rpc } as any, "owner-a", "request-a")).rejects.toThrow("manifest unavailable");
    expect(cleanup).not.toHaveBeenCalled();
  });
  it("rejects a repeated cursor rather than silently truncating cleanup", async () => {
    const rpc = vi.fn().mockResolvedValue(page({ next_cursor: "cursor-1" }));
    await expect(cleanupAccountAi({ rpc } as any, "owner-a", "request-a")).rejects.toThrow("could not be completed");
    expect(cleanup).not.toHaveBeenCalled();
  });
  it("deduplicates all pages, scopes exact keys and propagates Redis failures", async () => {
    const rpc = vi.fn().mockResolvedValueOnce(page({ next_cursor: "cursor-1" }))
      .mockResolvedValueOnce(page({ preview_connections: [{ connection_id: "connection-a", preview_id: "preview-b" }] }));
    cleanup.mockRejectedValueOnce(new Error("Redis unavailable"));
    await expect(cleanupAccountAi({ rpc } as any, "owner-a", "request-a")).rejects.toThrow("Redis unavailable");
    expect(cleanup).toHaveBeenCalledWith({ owner: "owner-a", deletionRequestId: "request-a", connections: [{ id: "connection-a", previewIds: ["preview-a", "preview-b"] }] });
    expect(rpc.mock.calls[1][1].p_after).toBe("cursor-1");
  });
  it("refuses before retiring anything when connections exist but the store is not configured", async () => {
    available.mockReturnValueOnce(false);
    const rpc = vi.fn().mockResolvedValue(page());
    await expect(cleanupAccountAi({ rpc } as any, "owner-a", "request-a")).rejects.toThrow("store not configured");
    expect(cleanup).not.toHaveBeenCalled();
  });
});
