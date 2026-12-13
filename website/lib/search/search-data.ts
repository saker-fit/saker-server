import { activityHref, activityId } from "../activities/activity-model.ts";
import { reportDiagnostic } from "../security/diagnostics.ts";

/**
 * Search the signed-in person's own records by name: activities, exercises
 * they have logged, and planned sessions. Every query is filtered by the
 * account id and runs with the person's own session, so nothing from another
 * account can match.
 */

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 60;
const PER_KIND = 6;

export interface SearchResult {
  kind: "activity" | "exercise" | "planned";
  title: string;
  detail: string;
  href: string;
}

export interface SearchResponse {
  results: SearchResult[];
  /** Kinds that could not be searched; the palette says so instead of implying "no match". */
  failed: SearchResult["kind"][];
}

type Client = { from: (table: string) => any };

export function normalizeSearchQuery(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const query = raw.replace(/\s+/g, " ").trim();
  return query.length >= SEARCH_MIN_LENGTH && query.length <= SEARCH_MAX_LENGTH ? query : null;
}

/** An ILIKE pattern that matches the text literally anywhere: `%` and `_` are escaped. */
export function containsPattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

const day = (value: unknown) => (typeof value === "string" ? value.slice(0, 10) : "");

function sessionTitle(row: Record<string, unknown>): string {
  const snapshot = row.start_snapshot as { display?: { name?: unknown } } | null;
  const name = typeof snapshot?.display?.name === "string" ? snapshot.display.name.trim() : "";
  const label = typeof row.session_type_label === "string" ? row.session_type_label.trim() : "";
  return name || label || "Workout";
}

async function attempt<T>(kind: SearchResult["kind"], failed: SearchResult["kind"][], run: () => Promise<T[]>): Promise<T[]> {
  try {
    return await run();
  } catch (error) {
    reportDiagnostic("search.read", "failed", error);
    failed.push(kind);
    return [];
  }
}

async function rowsOf(query: PromiseLike<{ data: unknown[] | null; error: unknown }>): Promise<Record<string, unknown>[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as Record<string, unknown>[];
}

export async function searchMyData(client: Client, userId: string, query: string): Promise<SearchResponse> {
  const pattern = containsPattern(query);
  const failed: SearchResult["kind"][] = [];

  const [activities, exercises, planned] = await Promise.all([
    attempt("activity", failed, async () => {
      // Completed sessions recorded in the app are named by their snapshot (as on Activities), else by their type.
      const sessions = (column: string) =>
        rowsOf(client.from("workout_sessions").select("id, completed_at, session_type_label, start_snapshot").eq("user_id", userId).eq("status", "completed")
          .ilike(column, pattern).order("completed_at", { ascending: false }).limit(PER_KIND));
      const [logged, health, byName, byType] = await Promise.all([
        rowsOf(client.from("workouts").select("id, name, logged_at").eq("user_id", userId).ilike("name", pattern).order("logged_at", { ascending: false }).limit(PER_KIND)),
        rowsOf(client.from("health_activities").select("id, name, activity_type, start_time").eq("user_id", userId).ilike("name", pattern).order("start_time", { ascending: false }).limit(PER_KIND)),
        sessions("start_snapshot->display->>name"),
        sessions("session_type_label"),
      ]);
      const recorded = [...new Map([...byName, ...byType].map((row) => [String(row.id), row])).values()];
      const items = [
        ...recorded.map((row) => ({ when: day(row.completed_at), id: activityId("saker_workout", row.id as number), title: sessionTitle(row), detail: "Recorded workout" })),
        ...logged.map((row) => ({ when: day(row.logged_at), id: activityId("logged_workout", row.id as number), title: String(row.name ?? "Workout"), detail: "Strength workout" })),
        ...health.map((row) => ({ when: day(row.start_time), id: activityId("health_activity", row.id as number), title: String(row.name ?? row.activity_type ?? "Activity"), detail: "Activity" })),
      ];
      return items
        .sort((a, b) => b.when.localeCompare(a.when))
        .slice(0, PER_KIND)
        .flatMap((item): SearchResult[] => {
          const href = activityHref(item.id);
          return href ? [{ kind: "activity", title: item.title, detail: [item.detail, item.when].filter(Boolean).join(" · "), href }] : [];
        });
    }),
    attempt("exercise", failed, async () => {
      // Catalogue and custom exercises whose name matches, then only those this person has logged.
      const [catalogue, custom] = await Promise.all([
        rowsOf(client.from("exercises").select("id, canonical_name").ilike("canonical_name", pattern).order("canonical_name", { ascending: true }).limit(50)),
        rowsOf(client.from("user_exercises").select("id, canonical_name").eq("user_id", userId).ilike("canonical_name", pattern).order("canonical_name", { ascending: true }).limit(50)),
      ]);
      const ids = (rows: Record<string, unknown>[]) => rows.map((row) => String(row.id));
      const [loggedCatalogue, loggedCustom] = await Promise.all([
        catalogue.length
          ? rowsOf(client.from("workout_exercises").select("exercise_id").eq("user_id", userId).in("exercise_id", ids(catalogue)).limit(500))
          : Promise.resolve([]),
        custom.length
          ? rowsOf(client.from("workout_exercises").select("user_exercise_id").eq("user_id", userId).in("user_exercise_id", ids(custom)).limit(500))
          : Promise.resolve([]),
      ]);
      const usedCatalogue = new Set(loggedCatalogue.map((row) => String(row.exercise_id)));
      const usedCustom = new Set(loggedCustom.map((row) => String(row.user_exercise_id)));
      return [
        ...catalogue.filter((row) => usedCatalogue.has(String(row.id))).map((row): SearchResult => ({
          kind: "exercise",
          title: String(row.canonical_name),
          detail: "Exercise progress",
          href: `/strength/ex-${String(row.id).toLowerCase()}`,
        })),
        ...custom.filter((row) => usedCustom.has(String(row.id))).map((row): SearchResult => ({
          kind: "exercise",
          title: String(row.canonical_name),
          detail: "Your exercise · progress",
          href: `/strength/my-${String(row.id).toLowerCase()}`,
        })),
      ].slice(0, PER_KIND);
    }),
    attempt("planned", failed, async () => {
      const rows = await rowsOf(
        client.from("planned_workouts").select("id, name, scheduled_date").eq("user_id", userId).eq("is_current", true)
          .not("scheduled_date", "is", null).ilike("name", pattern).order("scheduled_date", { ascending: false }).limit(PER_KIND),
      );
      return rows.map((row): SearchResult => {
        const date = day(row.scheduled_date);
        return {
          kind: "planned",
          title: String(row.name ?? "Planned session"),
          detail: `Planned · ${date}`,
          href: `/calendar?view=week&date=${date}&selected=${date}`,
        };
      });
    }),
  ]);

  return { results: [...activities, ...exercises, ...planned], failed };
}
