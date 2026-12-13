import { describe, expect, it, vi } from "vitest";

import snapshot from "@/lib/supabase/schema-snapshot.json";
import { EXPORT_SOURCES } from "@/lib/data-export/manifest";
import { buildFullDataExport, serializeFullDataExport } from "@/lib/data-export/service";

const columnsOf = (table: string): Set<string> => {
  const spec = (snapshot.tables as Record<string, string>)[table];
  return new Set((spec ?? "").split(",").map((column) => column.split(":")[0]));
};

/** A fake client that serves rows per table, filtered the way the export asks. */
function fakeClient(rows: Record<string, Array<Record<string, unknown>>>, failing: string[] = []) {
  const calls: Array<{ table: string; filter: [string, string, unknown] }> = [];
  const from = vi.fn((table: string) => {
    let filter: [string, string, unknown] = ["", "", null];
    const chain: any = {
      select: () => chain,
      eq: (column: string, value: unknown) => ((filter = ["eq", column, value]), chain),
      in: (column: string, values: unknown[]) => ((filter = ["in", column, values]), chain),
      order: () => chain,
      then: (resolve: (value: unknown) => void) => {
        calls.push({ table, filter });
        if (failing.includes(table)) return resolve({ data: null, error: { message: "boom" } });
        const [kind, column, value] = filter;
        const data = (rows[table] ?? []).filter((row) =>
          kind === "eq" ? row[column] === value : (value as unknown[]).map(String).includes(String(row[column])),
        );
        resolve({ data, error: null });
      },
    };
    return chain;
  });
  return { client: { from }, calls };
}

describe("full data export", () => {
  it("names only tables and columns that exist in production", () => {
    const tables = new Set(EXPORT_SOURCES.map((source) => source.table));
    expect(tables.size).toBe(EXPORT_SOURCES.length);
    for (const source of EXPORT_SOURCES) {
      const columns = columnsOf(source.table);
      expect(columns.size, source.table).toBeGreaterThan(1);
      expect(columns.has(source.order), `${source.table}.${source.order}`).toBe(true);
      if ("owner" in source) expect(columns.has(source.owner), `${source.table}.${source.owner}`).toBe(true);
      else {
        expect(columns.has(source.key), `${source.table}.${source.key}`).toBe(true);
        expect(tables.has(source.parent), `${source.table} parent ${source.parent}`).toBe(true);
      }
      for (const column of (source.columns ?? "").split(",").map((part) => part.trim()).filter(Boolean)) {
        expect(columns.has(column), `${source.table}.${column}`).toBe(true);
      }
    }
  });

  it("includes plan sessions through their owned programs, and owned arena events", () => {
    expect(EXPORT_SOURCES).toContainEqual(expect.objectContaining({ table: "plan_sessions", parent: "training_programs", key: "plan_id" }));
    expect(EXPORT_SOURCES).toContainEqual(expect.objectContaining({ table: "arena_events", owner: "owner_user_id" }));
  });

  it("never exports another person's content from a report", () => {
    const reports = EXPORT_SOURCES.find((source) => source.table === "content_reports");
    expect(reports?.columns).toBeDefined();
    expect(reports?.columns).not.toMatch(/target_preview_snapshot|target_owner_user_id|reviewer/);
  });

  it("reads owned rows by the account id, and child rows through their owned parents", async () => {
    const { client, calls } = fakeClient({
      workouts: [{ id: 1, user_id: "me" }, { id: 2, user_id: "someone-else" }],
      workout_exercises: [{ id: 10, user_id: "me" }],
      exercise_sets: [{ id: 100, workout_exercise_id: 10 }, { id: 101, workout_exercise_id: 99 }],
    });
    const document = await buildFullDataExport({
      client,
      userId: "me",
      now: new Date("2026-11-15T00:00:00Z"),
      sources: [
        { table: "workouts", owner: "user_id", order: "id" },
        { table: "workout_exercises", owner: "user_id", order: "id" },
        { table: "exercise_sets", parent: "workout_exercises", key: "workout_exercise_id", order: "id" },
      ],
    });

    expect(document.complete).toBe(true);
    expect(document.tables.map((table) => [table.table, table.rows.map((row) => row.id)])).toEqual([
      ["workouts", [1]],
      ["workout_exercises", [10]],
      ["exercise_sets", [100]],
    ]);
    expect(calls.find((call) => call.table === "exercise_sets")?.filter).toEqual(["in", "workout_exercise_id", [10]]);
  });

  it("marks a failed table, and the tables read through it, as failed instead of empty", async () => {
    const { client } = fakeClient({ workout_exercises: [{ id: 10, user_id: "me" }] }, ["workout_exercises"]);
    const document = await buildFullDataExport({
      client,
      userId: "me",
      sources: [
        { table: "workout_exercises", owner: "user_id", order: "id" },
        { table: "exercise_sets", parent: "workout_exercises", key: "workout_exercise_id", order: "id" },
      ],
    });

    expect(document.complete).toBe(false);
    expect(document.tables.map((table) => table.status)).toEqual(["failed", "failed"]);
    expect(document.tables[1].note).toMatch(/workout_exercises could not be read/);
    expect(JSON.stringify(document)).not.toContain("boom");
  });

  it("reads posts, comments, likes, reports and moderation through the social export function", () => {
    const social = EXPORT_SOURCES.filter((source) => "via" in source).map((source) => source.table).sort();
    expect(social).toEqual(["comment_likes", "content_reports", "post_comments", "post_likes", "social_account_moderation", "user_posts"]);
  });

  it("exports the caller's social rows from one function call, keeping only the listed report columns", async () => {
    const { client, calls } = fakeClient({ workouts: [{ id: 1, user_id: "me" }] });
    const rpc = vi.fn(async () => ({
      data: {
        user_posts: [{ id: "p1", user_id: "me", caption: "hi" }],
        content_reports: [{ id: "r1", reason: "spam", target_preview_snapshot: { text: "someone else" } }],
      },
      error: null,
    }));
    const document = await buildFullDataExport({
      client: { ...client, rpc },
      userId: "me",
      sources: [
        { table: "workouts", owner: "user_id", order: "id" },
        { table: "user_posts", via: "export_my_social_data", owner: "user_id", order: "id" },
        { table: "content_reports", via: "export_my_social_data", owner: "reporter_user_id", order: "id", columns: "id, reason" },
      ],
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("export_my_social_data", {});
    expect(calls.map((call) => call.table)).toEqual(["workouts"]);
    expect(document.tables[1]).toEqual({ table: "user_posts", status: "complete", rows: [{ id: "p1", user_id: "me", caption: "hi" }] });
    // The reported item's snapshot is someone else's content and is dropped.
    expect(document.tables[2]).toEqual({ table: "content_reports", status: "complete", rows: [{ id: "r1", reason: "spam" }] });
  });

  it("marks social sections unavailable, not empty, while the function does not exist yet", async () => {
    const error = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const rpc = vi.fn(async () => ({ data: null, error: { code: "PGRST202", message: "PRIVATE not found" } }));
    const document = await buildFullDataExport({
      client: { rpc },
      userId: "me",
      sources: [
        { table: "user_posts", via: "export_my_social_data", owner: "user_id", order: "id" },
        { table: "post_likes", via: "export_my_social_data", owner: "user_id", order: "id" },
      ],
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(document.complete).toBe(false);
    expect(document.tables.map((table) => table.status)).toEqual(["unavailable", "unavailable"]);
    expect(document.tables[0].note).toMatch(/Not available/);
    expect(JSON.stringify(document)).not.toContain("PRIVATE");
    expect(error).toHaveBeenCalledWith("[saker-diagnostic]", expect.objectContaining({ operation: "account.data_export_social", outcome: "rpc_missing" }));
    error.mockRestore();
  });

  it("fails a social section that names another account or is malformed, and classifies the failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rpc = vi.fn(async () => ({
      data: { user_posts: [{ id: "p1", user_id: "someone-else" }], post_likes: "nope", comment_likes: [] },
      error: null,
    }));
    const document = await buildFullDataExport({
      client: { rpc },
      userId: "me",
      sources: [
        { table: "user_posts", via: "export_my_social_data", owner: "user_id", order: "id" },
        { table: "post_likes", via: "export_my_social_data", owner: "user_id", order: "id" },
        { table: "comment_likes", via: "export_my_social_data", owner: "user_id", order: "id" },
      ],
    });
    expect(document.tables.map((table) => table.status)).toEqual(["failed", "failed", "complete"]);
    expect(JSON.stringify(document)).not.toContain("someone-else");
    expect(error).toHaveBeenCalledWith("[saker-diagnostic]", expect.objectContaining({ operation: "account.data_export_social", outcome: "invalid_response" }));
    error.mockRestore();
  });

  it("classifies a failed table read under its own diagnostic operation", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { client } = fakeClient({}, ["weight_logs"]);
    await buildFullDataExport({ client, userId: "me", sources: [{ table: "weight_logs", owner: "user_id", order: "id" }] });
    expect(error).toHaveBeenCalledWith("[saker-diagnostic]", expect.objectContaining({ operation: "account.data_export_table" }));
    error.mockRestore();
  });

  it("streams valid JSON that matches the document", async () => {
    const { client } = fakeClient({ weight_logs: [{ id: 1, user_id: "me", weight_kg: 80.5, note: "quote \" and \n newline" }] });
    const document = await buildFullDataExport({
      client,
      userId: "me",
      now: new Date("2026-11-15T00:00:00Z"),
      sources: [
        { table: "weight_logs", owner: "user_id", order: "id" },
        { table: "water_logs", owner: "user_id", order: "id" },
      ],
    });
    const text = [...serializeFullDataExport(document)].join("");
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(document)));
    expect(JSON.parse(text).tables[1]).toEqual({ table: "water_logs", status: "complete", rows: [] });
  });
});
