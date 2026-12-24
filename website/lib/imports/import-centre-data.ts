import { reportDiagnostic } from "../security/diagnostics.ts";
import { fromTableByName, type TableName } from "../supabase/typed.ts";

/**
 * How many records each import path has brought into this account. The source
 * values are the ones the importers write (checked against production on
 * 2026-11-15): the history importer marks workouts `hevy` (Hevy, Strong
 * and FitNotes
 * files all go through it), the MacroFactor importer marks food logs
 * `macrofactor` or `macrofactor_import`, the Cronometer and MyFitnessPal
 * importers mark them `cronometer_import` and `myfitnesspal_import`, and FIT uploads mark activities
 * `fit_upload` (older ones `fit_file`), and the Strava export importer marks
 * them `strava_import`.
 */
export const IMPORT_COUNTS = {
  strength: { table: "workouts", column: "external_source", values: ["hevy", "hevy_unresolved"] },
  nutrition: { table: "food_logs", column: "log_source", values: ["macrofactor", "macrofactor_import", "cronometer_import", "myfitnesspal_import"] },
  fit: { table: "health_activities", column: "source", values: ["fit_upload", "fit_file"] },
  strava: { table: "health_activities", column: "source", values: ["strava_import"] },
  phone: { table: "health_activities", column: "source", values: ["health_connect", "apple_health"] },
} as const satisfies Record<string, { table: TableName; column: string; values: readonly string[] }>;

export type ImportCountKey = keyof typeof IMPORT_COUNTS;
/** null means the count could not be read, which is not the same as zero. */
export type ImportCounts = Record<ImportCountKey, number | null>;

export async function loadImportCounts(client: unknown, userId: string): Promise<ImportCounts> {
  const entries = await Promise.all(
    (Object.keys(IMPORT_COUNTS) as ImportCountKey[]).map(async (key): Promise<[ImportCountKey, number | null]> => {
      const { table, column, values } = IMPORT_COUNTS[key];
      try {
        const { count, error } = await fromTableByName(client, table)
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .in(column, [...values]);
        if (error) throw error;
        return [key, count ?? 0];
      } catch (error) {
        reportDiagnostic("imports.count", "failed", error);
        return [key, null];
      }
    }),
  );
  return Object.fromEntries(entries) as ImportCounts;
}
