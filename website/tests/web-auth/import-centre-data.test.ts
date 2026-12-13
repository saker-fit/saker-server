import { describe, expect, it, vi } from "vitest";

import snapshot from "@/lib/supabase/schema-snapshot.json";
import { IMPORT_COUNTS, loadImportCounts } from "@/lib/imports/import-centre-data";

describe("import centre counts", () => {
  it("counts columns that exist in production, per account", () => {
    for (const { table, column } of Object.values(IMPORT_COUNTS)) {
      const columns = (snapshot.tables as Record<string, string>)[table].split(",").map((spec) => spec.split(":")[0]);
      expect(columns, table).toContain(column);
      expect(columns, table).toContain("user_id");
    }
  });

  it("reports a failed count as unknown, never as zero", async () => {
    const filters: unknown[] = [];
    const client = {
      from: vi.fn((table: string) => {
        const chain: any = {
          select: () => chain,
          eq: (column: string, value: unknown) => (filters.push([table, column, value]), chain),
          in: () =>
            Promise.resolve(table === "food_logs" ? { count: null, error: { message: "down" } } : { count: table === "workouts" ? 12 : 0, error: null }),
        };
        return chain;
      }),
    };

    const counts = await loadImportCounts(client, "me");
    expect(counts).toEqual({ strength: 12, nutrition: null, fit: 0, strava: 0, phone: 0 });
    expect(filters.every((filter) => (filter as unknown[])[1] === "user_id" && (filter as unknown[])[2] === "me")).toBe(true);
  });
});
