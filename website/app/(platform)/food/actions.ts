"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getSessionUser } from "@/lib/auth/session";
import { loadBodyPreferences } from "@/lib/body/body-data";
import {
  ENTRY_COLUMNS,
  MAX_CALORIES,
  MAX_MACRO_GRAMS,
  MAX_QUANTITY,
  catalogOption,
  customOption,
  entryFromCatalog,
  entryFromCustom,
  entryFromEntry,
  type CustomFood,
  type FoodEntryRow,
  type FoodOption,
  type NewEntry,
} from "@/lib/food/entry";
import { readDayEntries, readLoggedFoods } from "@/lib/food/food-data";
import { catalogFood, queryWords, searchCatalog } from "@/lib/food/search";
import { getDateStringInTimeZone, getZonedInstantIso, isValidPlanDateString } from "@/lib/plans/planDates";
import { reportDiagnostic } from "@/lib/security/diagnostics";
import { RATE_LIMITS, checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient } from "@/lib/supabase/server";

type Client = { from: (table: string) => any; rpc: (name: string, args: Record<string, unknown>) => any };

export type FoodActionResult = {
  ok: boolean;
  message: string;
  /** The person is fasting: nothing was logged, and logging has to end the fast. */
  endsFast?: boolean;
  /** The entries this action created, for Undo. */
  created?: number[];
};
export type FoodSearchResult = { ok: boolean; message: string; options: FoodOption[]; catalogMissing: boolean };

const FAILED = "That could not be saved just now. Please try again.";
const FASTING: FoodActionResult = { ok: false, message: "You are fasting. Logging this ends your fast.", endsFast: true };
const refuse = (message: string): FoodActionResult => ({ ok: false, message });

const CUSTOM_COLUMNS =
  "id, food_name, brand, barcode, serving_size_g, serving_description, calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, added_sugar_g, iron_g, vitamin_d_g, calcium_g, magnesium_g, potassium_g, vitamin_b12_g, fat_saturated_g, fat_trans_monoenoic_g, cholesterol_g, sodium_g";

const day = z.string().refine(isValidPlanDateString);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const id = z.number().int().positive();
const quantity = z.number().positive().max(MAX_QUANTITY);
const macro = z.number().min(0).max(MAX_MACRO_GRAMS);

const logInput = z.object({
  requestId: z.uuid(),
  date: day,
  time,
  endFast: z.boolean(),
  food: z.union([
    z.object({
      ref: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("catalog"), id: z.string().regex(/^[a-z]{3,8}:[0-9A-Za-z_-]{1,40}$/) }),
        z.object({ kind: z.literal("custom"), id }),
        z.object({ kind: z.literal("entry"), id }),
      ]),
      unit: z.string().max(40),
      quantity,
    }),
    z.object({
      name: z.string().trim().max(200),
      calories: z.number().min(0).max(MAX_CALORIES),
      protein_g: macro,
      carbs_g: macro,
      fat_g: macro,
    }),
  ]),
});
const copyInput = z.object({ requestId: z.uuid(), from: day, to: day, endFast: z.boolean() });

type Begun = { client: Client; userId: string; timeZone: string; today: string; fasting: boolean };

/** Signed in, under the write limit, with food logging on; the message to show otherwise. */
async function begin(): Promise<Begun | string> {
  const user = await getSessionUser();
  if (!user) return "Sign in again to change your food log.";
  const limit = await checkRateLimit(RATE_LIMITS.journalWrite, user.id);
  if (!limit.allowed) return `Too many changes in a short time. Wait ${limit.retryAfterSeconds} seconds and try again.`;
  const client = (await createSupabaseServerClient()) as unknown as Client;
  const [preferences, settings] = await Promise.all([
    loadBodyPreferences(client as unknown as Parameters<typeof loadBodyPreferences>[0], user.id),
    client.from("user_settings").select("fasting_enabled").eq("user_id", user.id).limit(1),
  ]);
  if (!preferences.nutritionEnabled) return "Food logging is turned off in your Saker app settings.";
  return {
    client,
    userId: user.id,
    timeZone: preferences.timeZone,
    today: getDateStringInTimeZone(new Date(), preferences.timeZone),
    fasting: settings.data?.[0]?.fasting_enabled !== false,
  };
}

function refresh() {
  revalidatePath("/food");
  revalidatePath("/body");
  revalidatePath("/dashboard");
}

/**
 * Saves one entry. The request id makes a retry after a lost answer return the
 * first result instead of logging twice. With fasting turned off there is no
 * fast to end, so the entry is stored directly, as the app does.
 */
async function save(begun: Begun, entry: NewEntry, loggedAt: string, requestId: string, endFast: boolean): Promise<number | "fasting"> {
  if (!begun.fasting) {
    const response = await begun.client.from("food_logs")
      .insert({ ...entry, user_id: begun.userId, logged_at: loggedAt, sync_id: requestId }).select("id").single();
    if (!response.error) return response.data.id;
    if (response.error.code !== "23505") throw response.error;
    const earlier = await begun.client.from("food_logs").select("id").eq("user_id", begun.userId).eq("sync_id", requestId).single();
    if (earlier.error) throw earlier.error;
    return earlier.data.id;
  }
  const { data, error } = await begun.client.rpc("log_food_with_fast_handling", {
    p_entry: { ...entry, logged_at: loggedAt },
    p_confirm_end_fast: endFast,
    p_client_request_id: requestId,
  });
  if (error) throw error;
  if (data?.status === "confirmation_required") return "fasting";
  if (typeof data?.food_log?.id !== "number") throw new Error("unexpected answer");
  return data.food_log.id;
}

function saveFailure(section: string, error: unknown): string {
  const message = (error as { message?: string } | null)?.message ?? "";
  if (message.includes("Daily logging limit")) return "You have reached the limit of 500 entries in a day.";
  if (message.includes("ended a fast")) return "This entry ended a fast. Change the fast in the Saker app first.";
  reportDiagnostic(section, "failed", error);
  return FAILED;
}

async function buildEntry(begun: Begun, food: z.infer<typeof logInput>["food"]): Promise<NewEntry | null> {
  if ("name" in food) {
    const { name, ...macros } = food;
    return { ...macros, food_name: name || "Quick add", log_source: "manual", quantity: 1, quantity_unit: "serving", serving_basis: "serving" };
  }
  const { ref, unit } = food;
  if (ref.kind === "catalog") {
    const stored = await catalogFood(begun.client, ref.id);
    return stored && entryFromCatalog(stored, unit, food.quantity);
  }
  const columns = ref.kind === "custom" ? CUSTOM_COLUMNS : ENTRY_COLUMNS;
  const response = await begun.client.from(ref.kind === "custom" ? "custom_foods" : "food_logs").select(columns)
    .eq("user_id", begun.userId).eq("id", ref.id).limit(1);
  if (response.error) throw response.error;
  const row = response.data?.[0];
  if (!row) return null;
  return ref.kind === "custom" ? entryFromCustom(row as CustomFood, unit, food.quantity) : entryFromEntry(row as FoodEntryRow, food.quantity);
}

export async function logFoodAction(input: unknown): Promise<FoodActionResult> {
  const parsed = logInput.safeParse(input);
  if (!parsed.success) return refuse("Check the amounts and try again.");
  const { requestId, date, time: clock, endFast, food } = parsed.data;
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  if (date > begun.today) return refuse("Choose today or an earlier day.");
  try {
    const entry = await buildEntry(begun, food);
    if (!entry) return refuse("That food is no longer available. Search for it again.");
    const saved = await save(begun, entry, getZonedInstantIso(date, clock, begun.timeZone), requestId, endFast);
    if (saved === "fasting") return FASTING;
    refresh();
    return { ok: true, message: `${entry.food_name} logged.`, created: [saved] };
  } catch (error) {
    return refuse(saveFailure("food.log", error));
  }
}

/** Logs every entry of one day again on another, at the same times. */
export async function copyFoodDayAction(input: unknown): Promise<FoodActionResult> {
  const parsed = copyInput.safeParse(input);
  if (!parsed.success || parsed.data.from === parsed.data.to) return refuse("Choose another day to copy from.");
  const { requestId, from, to, endFast } = parsed.data;
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  if (to > begun.today) return refuse("Choose today or an earlier day.");
  const created: number[] = [];
  let total = 0;
  try {
    const entries = await readDayEntries(begun.client, begun.userId, from, begun.timeZone);
    total = entries.length;
    if (!total) return refuse("Nothing is logged on that day.");
    if (total > 100) return refuse("That day has more than 100 entries, too many to copy at once.");
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: begun.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    for (const entry of entries) {
      const at = getZonedInstantIso(to, clock.format(new Date(entry.logged_at)), begun.timeZone);
      // One id per copied entry, so repeating a copy that stopped halfway adds only the rest.
      const saved = await save(begun, entryFromEntry(entry), at, entryRequestId(requestId, entry.id), endFast);
      if (saved === "fasting") {
        if (created.length) refresh();
        return { ...FASTING, message: "You are fasting. Copying this day ends your fast." };
      }
      created.push(saved);
    }
    refresh();
    return { ok: true, message: `${total} ${total === 1 ? "entry" : "entries"} copied.`, created };
  } catch (error) {
    const reason = saveFailure("food.copy", error);
    if (created.length) refresh();
    return { ok: false, message: created.length ? `${created.length} of ${total} entries were copied. ${reason}` : reason, created };
  }
}

/** A stable UUID for one entry of a copy: the copy's id with its last 12 digits replaced by the entry's. */
function entryRequestId(requestId: string, entryId: number): string {
  return requestId.slice(0, 24) + entryId.toString(16).padStart(12, "0").slice(-12);
}

export async function updateFoodAmountAction(input: unknown): Promise<FoodActionResult> {
  const parsed = z.object({ id, quantity }).safeParse(input);
  if (!parsed.success) return refuse(`Enter an amount above 0, up to ${MAX_QUANTITY.toLocaleString("en-US")}.`);
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  const response = await begun.client.from("food_logs").update({ quantity: parsed.data.quantity })
    .eq("user_id", begun.userId).eq("id", parsed.data.id).not("log_source", "in", "(health_connect,apple_health)").select("id");
  if (response.error) return refuse(saveFailure("food.update", response.error));
  refresh();
  return response.data?.length ? { ok: true, message: "Amount changed." } : refuse("That entry is no longer in your log.");
}

export async function deleteFoodAction(input: unknown): Promise<FoodActionResult> {
  const parsed = z.array(id).min(1).max(100).safeParse(input);
  if (!parsed.success) return refuse("That entry could not be found.");
  const begun = await begin();
  if (typeof begun === "string") return refuse(begun);
  const response = await begun.client.from("food_logs").delete()
    .eq("user_id", begun.userId).in("id", parsed.data).not("log_source", "in", "(health_connect,apple_health)").select("id");
  if (response.error) return refuse(saveFailure("food.delete", response.error));
  refresh();
  const removed = response.data?.length ?? 0;
  return { ok: true, message: removed === 1 ? "Entry removed." : `${removed} entries removed.` };
}

export async function searchFoodsAction(input: unknown): Promise<FoodSearchResult> {
  const none = (message: string): FoodSearchResult => ({ ok: false, message, options: [], catalogMissing: false });
  const parsed = z.string().trim().min(2).max(100).safeParse(input);
  const user = await getSessionUser();
  if (!user) return none("Sign in again to search foods.");
  const words = parsed.success ? queryWords(parsed.data) : [];
  if (!words.length) return none("Type at least two letters.");
  const limit = await checkRateLimit(RATE_LIMITS.search, user.id);
  if (!limit.allowed) return none(`Too many searches. Wait ${limit.retryAfterSeconds} seconds and try again.`);
  const client = (await createSupabaseServerClient()) as unknown as Client;

  let customQuery = client.from("custom_foods").select(CUSTOM_COLUMNS).eq("user_id", user.id);
  for (const word of words) customQuery = customQuery.ilike("food_name", `%${word}%`);
  const [logged, custom, catalog] = await Promise.allSettled([
    readLoggedFoods(client, user.id, words, 6),
    customQuery.order("food_name", { ascending: true }).order("id", { ascending: true }).limit(6),
    searchCatalog(client, words.join(" ")),
  ]);
  for (const result of [logged, catalog]) if (result.status === "rejected") reportDiagnostic("food.search", "failed", result.reason);
  const customRows = custom.status === "fulfilled" && !custom.value.error ? ((custom.value.data ?? []) as CustomFood[]) : [];
  return {
    ok: true,
    message: "",
    options: [
      ...(logged.status === "fulfilled" ? logged.value : []),
      ...customRows.map(customOption),
      ...(catalog.status === "fulfilled" ? catalog.value.map(catalogOption) : []),
    ],
    catalogMissing: catalog.status === "rejected",
  };
}
