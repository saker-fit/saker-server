import { readAllRows } from "../data/pagination.ts";
import { getBrowserTimeZone, getDateStringInTimeZone, normalizeTimeZone } from "../plans/planDates.ts";
import { rpcNotInSnapshot } from "../supabase/typed.ts";
import { importBatches, nutritionImportRows, type NutritionHistoryRow, type WeightHistoryRow } from "./nutrition-history.ts";
import { planWeightInserts, weightWindow } from "./weight-history.ts";

export type HistorySource = "cronometer" | "myfitnesspal";

export type SaveOutcome = { added: number; skipped: number; failed: number };

/** What the server says when it does not have the food history function yet. */
export const FOOD_IMPORT_UNAVAILABLE =
  "This Saker server can't import food from this app yet. Nothing from the food log was saved; try again after the next update.";

type SaveOptions = {
  // The page's typed browser client; only the calls below are made on it.
  client: any;
  owner: string;
  source: HistorySource;
  /** Throws when the signed-in account changed; called around every request. */
  requireCurrent: () => void;
  onBatch: (outcome: SaveOutcome) => void;
};

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Sends food in batches; each is saved completely or not at all, and never twice. */
export async function saveNutritionHistory(rows: NutritionHistoryRow[], options: SaveOptions): Promise<void> {
  for (const batch of importBatches(nutritionImportRows(rows))) {
    options.requireCurrent();
    const { data, error } = await rpcNotInSnapshot(options.client, "import_nutrition_logs", {
      p_expected_user_id: options.owner,
      p_source: options.source,
      p_rows: batch,
    });
    options.requireCurrent();
    if (error?.code === "PGRST202") throw new Error(FOOD_IMPORT_UNAVAILABLE);
    const counts = data as { inserted?: unknown; duplicates?: unknown } | null;
    const saved =
      !error && isCount(counts?.inserted) && isCount(counts?.duplicates) && counts.inserted + counts.duplicates === batch.length;
    options.onBatch(
      saved
        ? { added: counts.inserted as number, skipped: counts.duplicates as number, failed: 0 }
        : { added: 0, skipped: 0, failed: batch.length },
    );
  }
}

/** Adds weigh-ins for days that have none. */
export async function saveWeightHistory(rows: WeightHistoryRow[], options: SaveOptions): Promise<void> {
  const { client, owner } = options;
  options.requireCurrent();
  const profile = await client.from("user_profiles").select("timezone").eq("id", owner).limit(1);
  if (profile.error) throw profile.error;
  const timeZone = normalizeTimeZone(profile.data?.[0]?.timezone) ?? getBrowserTimeZone() ?? "UTC";
  const range = weightWindow(rows, timeZone);
  if (!range) return;
  const existing = await readAllRows<{ logged_at: string }>(() =>
    client.from("weight_logs").select("id, logged_at").eq("user_id", owner)
      .gte("logged_at", range.from).lt("logged_at", range.to)
      .order("logged_at", { ascending: true }).order("id", { ascending: true }));
  const { inserts, skipped } = planWeightInserts({
    rows,
    existing: existing.map((row) => row.logged_at),
    userId: owner,
    timeZone,
    source: `${options.source}_import`,
    today: getDateStringInTimeZone(new Date(), timeZone),
  });
  if (skipped) options.onBatch({ added: 0, skipped, failed: 0 });
  for (const batch of importBatches(inserts)) {
    options.requireCurrent();
    const { error } = await client.from("weight_logs").insert(batch);
    options.requireCurrent();
    options.onBatch(error ? { added: 0, skipped: 0, failed: batch.length } : { added: batch.length, skipped: 0, failed: 0 });
  }
}
